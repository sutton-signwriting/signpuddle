import { findCollection } from '../dist/collections.js';
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { before, beforeEach, test } from 'node:test';
import express from 'express';
import { Client, Pool } from 'pg';
import { createApp } from '../dist/app.js';
import { startDatabase } from '../support/service.js';
import { httpsFixture, login, grantWebAccess } from '../support/login.js';

let origin, provider, owner, db, withdraw;
let visitor = 0;
const headers = cookie => ({ cookie, 'x-forwarded-for': '192.0.2.' + visitor });
const collection = '/en/collections/00000000-0000-4000-8000-000000000001';
const entry = collection + '/entries/10000000-0000-4000-8000-000000000001';
const get = (path, cookie = '') => fetch(origin + path, { headers: headers(cookie), redirect: 'manual' });
const location = response => response.headers.get('location');
const post = (path, cookie, data, source = origin) => fetch(origin + path, {
  method: 'POST', redirect: 'manual', headers: { ...headers(cookie), origin: source }, body: new URLSearchParams(data),
});
const globalAdmin = { role: 'admin', site: 'synthetic.test', scope: 'global' };

before(async t => {
  t.after(() => owner?.end());
  t.after(() => db?.end());
  const { ownerUrl, webUrl } = await startDatabase(t);
  execFileSync(process.execPath, ['dist/migrate.js'], { env: { DATABASE_URL: ownerUrl } });
  owner = new Client({ connectionString: ownerUrl });
  await owner.connect();
  await grantWebAccess(owner);
  db = new Pool({ connectionString: webUrl });
  const listen = await httpsFixture(t);
  provider = await login(listen, '127.0.0.2');
  const app = express();
  origin = await listen('127.0.0.1', app);
  app.use(createApp(db, {
    SIGNPUDDLE_ORIGIN: origin, OIDC_ISSUER: provider.issuer, OIDC_SITE: 'synthetic.test',
    OIDC_CLIENT_ID: 'synthetic', OIDC_CLIENT_SECRET: 'synthetic-secret',
  }, id => withdraw(id)));
});

beforeEach(async () => {
  visitor++;
  for (const key of Object.keys(provider.response)) delete provider.response[key];
  provider.response.profile = { site_grants: [] };
  withdraw = async () => {};
  await owner.query('TRUNCATE collections, principals CASCADE');
  await owner.query(await readFile('db/demo.sql', 'utf8'));
});

async function finish(response, previous = '') {
  assert.equal(response.status, 303);
  const redirect = await fetch(location(response), { redirect: 'manual' });
  const cookie = response.headers.get('set-cookie').split(';')[0] + '; ' + previous;
  return fetch(location(redirect), { headers: { cookie }, redirect: 'manual' });
}

async function signIn(sub = randomUUID()) {
  provider.response.claims = { sub };
  provider.response.profile.sub = sub;
  const done = await finish(await get('/auth/sign-in'));
  assert.equal(done.status, 303);
  const cookie = done.headers.getSetCookie().find(item => item.startsWith('__Host-signpuddle=')).split(';')[0];
  const html = await (await get('/auth/session', cookie)).text();
  const csrf = /name="csrf" value="([\w-]+)"/.exec(html)[1];
  const id = /<bdi>([a-f0-9-]{36})<\/bdi>/.exec(html)[1];
  return { cookie, id, csrf, sub };
}

test('Collection Grants scope private counts, filters, Entries, previews and images to the exact principal', async () => {
  const { cookie, id } = await signIn();
  await owner.query('UPDATE collections SET public_level=0 WHERE legacy_sgn=42');
  await owner.query(`INSERT INTO collection_grants (collection_id, principal_id, level, grantor_id, origin)
    SELECT id, $1, 1, $1, 'manual' FROM collections WHERE legacy_sgn=42`, [id]);
  const other = await signIn();
  const frequency = collection + '/search?q=Flor&frequency=base';
  const drill = collection + '/search?type=query&q=QS100uu&frequency=symbol&focus=sequence.S10011';
  for (const visitor of ['', other.cookie]) {
    assert.doesNotMatch(await (await get('/en/', visitor)).text(), /Libras|Jardim/);
    for (const path of [collection, frequency, drill, collection + '/search?q=Flor', collection + '/search?type=query&q=QS100uu', entry, entry + '/sign.svg']) assert.equal((await get(path, visitor)).status, 404);
    assert.equal((await post(entry + '/preview', visitor, {})).status, 404);
  }
  assert.match(await (await get('/en/?language=Libras', cookie)).text(), /Collections \(1\)[\s\S]+Entries \(1\)/);
  assert.match(await (await get(collection, cookie)).text(), /Flor/);
  await owner.query('REVOKE SELECT ON terms FROM health_probe');
  try {
    assert.match(await (await get(frequency, cookie)).text(), />S100<\/a><\/td><td>3<\/td><td>1</);
    const focused = await (await get(drill, cookie)).text();
    assert.match(focused, /#sign-1/);
    assert.doesNotMatch(focused, /#signtext-/);
    assert.match(await (await get(collection + '/search?q=Flor', cookie)).text(), />Flor</);
    assert.match(await (await get(collection + '/search?type=query&q=QS100uu', cookie)).text(), /#signtext-2/);
  } finally {
    await owner.query('GRANT SELECT ON terms TO health_probe');
  }
  assert.match(await (await get(entry, cookie)).text(), /A sample passage/);
  assert.equal((await get(entry + '/sign.svg', cookie)).status, 200);
  assert.equal((await post(entry + '/preview', cookie, {})).status, 422);
  assert.equal((await get(entry.replace('000001/', '000003/'), cookie)).status, 404);
  await owner.query('DELETE FROM collection_grants');
  for (const path of [frequency, drill, entry + '/sign.svg']) {
    const denied = await get(path, cookie);
    assert.equal(denied.status, 404);
    assert.doesNotMatch(await denied.text(), /Jardim|Flower|#sign-1/);
  }
});

const create = '/en/collections/new';
test('the global creation link caches applicable Site Grants per session for at most 45 seconds', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 60000 });
  provider.response.profile.site_grants = [globalAdmin];
  const { cookie, sub } = await signIn();
  const link = /href="\/en\/collections\/new"/;
  const directory = await (await get('/en/', cookie)).text();
  assert.match(directory, link);
  assert.ok(directory.includes('href="/en/drafts"'));
  assert.ok(directory.includes('href="/auth/session?locale=en"'));
  const visitorPage = await (await get('/en/')).text();
  assert.doesNotMatch(visitorPage, link);
  assert.ok(!visitorPage.includes('href="/en/drafts"'));
  provider.response.profile.site_grants = [];
  const second = await signIn(sub);
  assert.doesNotMatch(await (await get('/en/', second.cookie)).text(), link);
  t.mock.timers.tick(44000);
  assert.match(await (await get('/en/', cookie)).text(), link);
  t.mock.timers.tick(1000);
  assert.doesNotMatch(await (await get('/en/', cookie)).text(), link);
});

const metadata = { name: 'New signs', description: 'My dictionary', language: 'ASL', kind: 'dictionary', icon: '📘' };
const creation = { ...metadata, country: 'US', region: 'US-CA', public_level: '0', registered_level: '0' };

test('a global admin confirms recent authentication and creates a private Collection with an audited grant', async () => {
  provider.response.profile.site_grants = [globalAdmin];
  const { cookie, csrf, id } = await signIn();
  const page = await (await get(create, cookie)).text();
  assert.match(page, /Confirm recent sign-in/);
  const step = await post(create, cookie, { csrf, ...creation });
  assert.equal(new URL(location(step)).searchParams.get('max_age'), '900');
  assert.equal(location(await finish(step, cookie)), create);
  assert.match(await (await get(create, cookie)).text(), /name="country"/);
  assert.equal((await post(create, cookie, { csrf, ...creation, region: 'BR-SP' })).status, 422);
  assert.equal((await post(create, cookie, { csrf, ...creation, registered_level: '1' })).status, 422);
  assert.equal((await post(create, cookie, { ...creation, csrf: 'invalid' })).status, 403);
  assert.equal((await post(create, cookie, { csrf, ...creation }, 'https://other.test')).status, 403);
  const response = await post(create, cookie, { csrf, ...creation });
  assert.equal(response.status, 303);
  const path = location(response);
  assert.match(path, /^\/en\/collections\/[0-9a-f-]{36}$/);
  assert.match(await (await get(path, cookie)).text(), /New signs/);
  assert.equal((await get(path)).status, 404);
  const { rows } = await owner.query('SELECT actor_id, action, revision, new_policy FROM audit_events');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].actor_id, id);
  assert.equal(rows[0].revision, 1);
  assert.equal(rows[0].new_policy.grant.level, 5);
});

async function confirmed() {
  const actor = await signIn();
  const { cookie, csrf } = actor;
  const step = await post('/auth/step-up', cookie, { csrf });
  assert.equal((await finish(step, cookie)).status, 303);
  return actor;
}

test('fresh UserInfo overrides warm navigation, defers on outage and reauthorizes only an invalid token', async () => {
  const response = provider.response;
  response.profile.site_grants = [globalAdmin];
  const { cookie, csrf, sub } = await confirmed();
  const submit = () => post(create, cookie, { csrf, ...creation });
  assert.equal((await get(create, cookie)).status, 200);
  for (const grants of [[], [{ ...globalAdmin, site: 'other.test' }], [{ ...globalAdmin, role: 'manage' }],
    [{ ...globalAdmin, scope: 'country', country: 'US' }]]) {
    response.profile.site_grants = grants;
    assert.equal((await submit()).status, 403);
  }
  response.profile.site_grants = [globalAdmin, null];
  assert.equal((await submit()).status, 503);
  response.profile = { sub: randomUUID(), site_grants: [globalAdmin] };
  assert.equal((await submit()).status, 503);
  response.profile.sub = sub;
  response.userInfoUnavailable = true;
  assert.equal((await submit()).status, 503);
  assert.equal((await get(collection, cookie)).status, 200);
  response.userInfoUnavailable = false;
  response.invalidToken = true;
  const challenge = await submit();
  assert.equal(challenge.status, 303);
  assert.equal(new URL(location(challenge)).searchParams.get('prompt'), 'none');
  response.invalidToken = false;
  assert.equal(location(await finish(challenge, cookie)), create + '?continued=1');
  assert.doesNotMatch(await (await get('/en/', cookie)).text(), /New signs/);
  response.profile.site_grants = [];
  assert.equal((await submit()).status, 403);
});

const hidden = collection.slice(0, -1) + '3';
const revisionOf = html => /name="revision" value="(\d+)"/.exec(html)?.[1];
test('global recovery requires an explicit fresh self-grant before any private content is disclosed', async () => {
  const grants = provider.response.profile;
  grants.site_grants = [{ ...globalAdmin, country: 'BR', scope: 'country' }];
  const { cookie, csrf, id } = await confirmed();
  const path = hidden + '/recover';
  assert.equal((await get(path, cookie)).status, 404);
  grants.site_grants = [{ ...globalAdmin, site: '*' }];
  const step = await post('/auth/step-up', cookie, { csrf });
  await finish(step, cookie);
  assert.equal((await get(hidden, cookie)).status, 404);
  assert.equal((await get(hidden + '/admin', cookie)).status, 404);
  const prompt = await (await get(path, cookie)).text();
  assert.doesNotMatch(prompt, /Private garden/);
  const revision = revisionOf(prompt);
  assert.equal(revision, '1');
  // A confirmation form left open in another tab is never consent to self-grant.
  assert.equal((await post(path, cookie, { csrf, revision })).status, 422);
  assert.equal((await get(hidden, cookie)).status, 404);
  grants.site_grants = [];
  assert.equal((await post(path, cookie, { csrf, revision, action: 'recover' })).status, 404);
  grants.site_grants = [globalAdmin];
  assert.equal((await post(path, cookie, { csrf, revision, action: 'recover' })).status, 303);
  assert.match(await (await get(hidden, cookie)).text(), /Private garden/);
  assert.equal((await post(path, cookie, { csrf, revision, action: 'recover' })).status, 409);
  const { rows: [event] } = await owner.query('SELECT * FROM audit_events');
  assert.equal(event.action, 'recover');
  assert.equal(event.new_policy.grant.principal_id, id);
});

async function createPrivate() {
  provider.response.profile.site_grants = [globalAdmin];
  const actor = await confirmed();
  const result = await post(create, actor.cookie, { csrf: actor.csrf, ...creation });
  assert.equal(result.status, 303);
  provider.response.profile.site_grants = [];
  const path = location(result);
  const admin = path + '/admin';
  const submit = async (data, revision) => {
    provider.response.profile.sub = actor.sub;
    revision ??= revisionOf(await (await get(admin, actor.cookie)).text());
    return post(admin, actor.cookie, { csrf: actor.csrf, revision, ...data });
  };
  return { actor, path, admin, submit };
}

test('delegation is cumulative, local, revisioned and protects the last admin', async () => {
  const { actor, path, admin, submit } = await createPrivate();
  const other = await confirmed();
  const grant = (account, level, revision) => submit({ action: 'grant', account, level }, revision);
  assert.equal((await grant(actor.id, 4)).status, 409);
  assert.equal((await grant(actor.id, 0)).status, 409);
  assert.equal((await grant(other.id, 6)).status, 422);
  assert.equal((await grant(other.id, 1, 'bad')).status, 422);
  assert.equal((await grant(other.id, 1, '1')).status, 303);
  assert.equal((await grant(other.id, 0, '1')).status, 409);
  for (let level = 1; level <= 5; level++) {
    if (level > 1) assert.equal((await grant(other.id, level)).status, 303);
    assert.equal((await get(hidden, other.cookie)).status, 404);
    const page = await get(path, other.cookie);
    assert.equal(page.status, 200);
    assert.equal((await page.text()).includes(admin), level >= 4);
    const settings = await get(admin, other.cookie);
    assert.equal(settings.status, level >= 4 ? 200 : 403);
    const html = await settings.text();
    assert.equal(html.includes('name="account"'), level === 5);
    if (level < 4) {
      assert.match(html, /Access denied/);
      assert.match(html, /href="\/en\/">Browse Collections/);
      assert.match(html, /href="\/pt-BR\/" hreflang="pt-BR"/);
      assert.doesNotMatch(html, /\/auth\/sign-in|Private garden/);
    }
    if (level === 4) {
      provider.response.profile.sub = other.sub;
      const fields = { csrf: other.csrf, revision: revisionOf(html) };
      assert.equal((await post(admin, other.cookie, { ...fields, action: 'grant', account: other.id, level: 5 })).status, 403);
      assert.equal((await post(admin, other.cookie, { ...fields, action: 'metadata', ...metadata, name: 'Revised', public_level: 1 })).status, 303);
      assert.equal((await get(path)).status, 404);
      assert.match(await (await get(path, actor.cookie)).text(), /Revised/);
    }
  }
  assert.equal((await grant(other.id, 0)).status, 303);
  assert.equal((await get(path, other.cookie)).status, 404);
  const { rows: [event] } = await owner.query('SELECT * FROM audit_events ORDER BY revision DESC LIMIT 1');
  assert.equal(event.old_policy.grant.level, 5);
  assert.equal(event.new_policy.grant.level, 0);
});

test('changing geography and defaults withdraws public files before restriction or archive and fails closed', async () => {
  const { path, submit, actor } = await createPrivate();
  const publish = { action: 'policy', country: 'BR', region: 'BR-SP', public_level: 1, registered_level: 3 };
  const restrict = { ...publish, public_level: 0, registered_level: 0 };
  assert.equal((await submit(publish)).status, 303);
  assert.match(await (await get(path)).text(), /São Paulo/);
  const calls = [];
  withdraw = async id => {
    calls.push([id, (await get(path)).status]);
    throw Error('storage unavailable');
  };
  assert.equal((await submit(restrict)).status, 503);
  assert.equal((await get(path)).status, 200);
  withdraw = async id => { calls.push([id, (await get(path)).status]); };
  assert.equal((await submit(restrict)).status, 303);
  assert.equal((await get(path)).status, 404);
  assert.equal((await submit(publish)).status, 303);
  assert.equal((await submit({ action: 'archive' })).status, 303);
  assert.equal((await get(path, actor.cookie)).status, 404);
  assert.deepEqual(calls, Array(3).fill([path.split('/').at(-1), 200]));
});

test('administration requires fresh Site Grants for the action and stored geography', async () => {
  const { submit, path } = await createPrivate();
  const cid = path.split('/').at(-1);
  await owner.query('UPDATE collections SET require_site_grant=true WHERE id=$1', [cid]);
  const grants = provider.response.profile;
  const edit = { ...metadata, action: 'metadata', name: 'Updated' };
  grants.site_grants = [globalAdmin];
  assert.equal((await submit(edit)).status, 403);
  grants.site_grants = [{ ...globalAdmin, role: 'manage', scope: 'country', country: 'US' }];
  assert.equal((await submit(edit)).status, 303);
  const publish = { ...creation, action: 'policy', country: 'BR', region: 'BR-SP', public_level: 1 };
  for (const action of ['policy', 'grant', 'alphabet', 'archive']) {
    assert.equal((await submit({ ...publish, action })).status, 403);
  }
  grants.site_grants = [{ ...globalAdmin, scope: 'country', country: 'BR' }];
  assert.equal((await submit(publish)).status, 403);
  assert.equal((await get(path)).status, 404);
  grants.site_grants = [{ ...globalAdmin, scope: 'region', country: 'US', region: 'US-CA' }];
  assert.equal((await submit(publish)).status, 303);
  assert.match(await (await get(path)).text(), /Updated/);
  let withdrawals = 0;
  withdraw = async () => { withdrawals++; };
  assert.equal((await submit({ action: 'archive' })).status, 403);
  assert.equal(withdrawals, 0);
  assert.deepEqual((await owner.query('SELECT action FROM audit_events ORDER BY revision')).rows,
    [{ action: 'create' }, { action: 'metadata' }, { action: 'policy' }]);
});

test('geography, grant removal and logout during UserInfo prevent a stale write', async () => {
  const { actor, submit, path } = await createPrivate();
  const edit = { ...metadata, name: 'Stale edit', action: 'metadata' };
  const cid = path.split('/').at(-1);
  provider.response.onUserInfo = () => owner.query("UPDATE collections SET region='US-NY' WHERE id=$1", [cid]);
  assert.equal((await submit(edit)).status, 409);
  provider.response.onUserInfo = () => owner.query('UPDATE collection_grants SET level=1 WHERE collection_id=$1', [cid]);
  assert.equal((await submit(edit)).status, 403);
  await owner.query('UPDATE collection_grants SET level=5 WHERE collection_id=$1', [cid]);
  provider.response.onUserInfo = () => post('/auth/sign-out', actor.cookie, { csrf: actor.csrf });
  assert.equal((await submit(edit)).status, 401);
  assert.equal((await get(path, actor.cookie)).status, 404);
  delete provider.response.onUserInfo;
  const again = await signIn(actor.sub);
  assert.match(await (await get(path, again.cookie)).text(), /New signs/);
});

test('a confirmed session cannot commit after recent authentication or its token expires', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 60000 });
  const { submit, path } = await createPrivate();
  const publish = { ...creation, action: 'policy', public_level: 1 };
  withdraw = async () => t.mock.timers.tick(601000);
  assert.equal((await submit(publish)).status, 303);
  const challenge = await submit({ action: 'archive' });
  assert.equal(challenge.status, 303);
  assert.equal(new URL(location(challenge)).searchParams.get('prompt'), 'none');
  assert.equal((await get(path)).status, 200);
});

test('a browser without JavaScript can create, publish and archive a Collection in Portuguese', async t => {
  provider.response.profile.site_grants = [globalAdmin];
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ ignoreHTTPSErrors: true, javaScriptEnabled: false, locale: 'pt-BR' });
  page.setDefaultTimeout(3000);
  await page.goto(origin + '/pt-BR/');
  const click = (role, name) => page.getByRole(role, { name, exact: true }).click();
  await click('link', 'Entrar');
  await click('link', 'Criar coleção');
  await click('button', 'Confirmar início de sessão recente');
  await page.getByLabel('Nome').fill('Minha coleção');
  await page.getByLabel('Língua de sinais').fill('Libras');
  await page.getByLabel('País').fill('BR');
  await page.getByLabel('Região').fill('BR-SP');
  await click('button', 'Criar coleção');
  const url = new URL(page.url()).pathname;
  assert.equal((await get(url)).status, 404);
  await click('link', 'Configurações da coleção');
  await page.getByLabel('Acesso público').selectOption('1');
  await click('button', 'Salvar acesso');
  assert.match(await (await get(url)).text(), /Minha coleção/);
  await click('link', 'Configurações da coleção');
  await click('button', 'Arquivar coleção');
  assert.equal((await get(url)).status, 404);
});

test('an outage during recovery does not distinguish hidden from absent, and logout ends a private listing', async () => {
  const { actor, path } = await createPrivate();
  const { cookie, csrf } = actor;
  provider.response.userInfoUnavailable = true;
  const recover = url => post(url + '/recover', cookie, { csrf, revision: 1, action: 'recover' });
  const missing = await recover('/en/collections/' + randomUUID());
  const secret = await recover(hidden);
  assert.equal(secret.status, missing.status);
  assert.equal(await secret.text(), await missing.text());
  provider.response.userInfoUnavailable = false;
  provider.response.onUserInfo = () => post('/auth/sign-out', cookie, { csrf });
  const listing = await get('/en/', cookie);
  assert.ok(!(await listing.text()).includes(path));
});

test('local access takes the highest applicable level and never crosses issuers or Collections', async () => {
  const { actor, submit, path } = await createPrivate();
  const cid = path.split('/').at(-1);
  const other = await signIn();
  const { rows: [foreign] } = await owner.query(`
    INSERT INTO principals (issuer, subject) VALUES ('https://other.test',$1) RETURNING id
  `, [actor.sub]);
  const level = async (id, collectionId = cid) =>
    (await findCollection(db, collectionId, { page: 1, sort: 'featured' }, 'en', id)).items[0]?.level;
  assert.equal(await level(foreign.id), undefined);
  assert.equal((await submit({ action: 'grant', account: foreign.id, level: 5 })).status, 422);
  assert.equal((await submit({ action: 'policy', ...creation, public_level: 1, registered_level: 2 })).status, 303);
  assert.equal(await level(), 1);
  assert.equal(await level(other.id), 2);
  assert.equal(await level(actor.id), 5);
  for (let n = 1; n <= 5; n++) {
    assert.equal((await submit({ action: 'grant', account: other.id, level: n })).status, 303);
    assert.equal(await level(other.id), [2, 2, 3, 4, 5][n - 1]);
    assert.equal(await level(other.id, hidden.split('/').at(-1)), undefined);
  }
});

test('a confirmation expiring behind a Collection lock prevents even the withdrawal step', async t => {
  const now = Math.floor(Date.now() / 1000) + 60;
  t.mock.timers.enable({ apis: ['Date'], now: now * 1000 });
  const { submit, path } = await createPrivate();
  assert.equal((await submit({ ...creation, action: 'policy', public_level: 1 })).status, 303);
  await owner.query('UPDATE partner_sessions SET recent_auth_time=to_timestamp($1)', [now - 900]);
  let withdrawn = false;
  withdraw = async () => { withdrawn = true; };
  await owner.query('BEGIN');
  let request;
  try {
    await owner.query('SELECT id FROM collections FOR UPDATE');
    request = submit({ action: 'archive' });
    for (let wait = 0; ; wait++) {
      const blocked = await owner.query(`SELECT 1 FROM pg_stat_activity
        WHERE pg_backend_pid()=ANY(pg_blocking_pids(pid))`);
      if (blocked.rowCount) break;
      assert.ok(wait < 150, 'The write should wait on the Collection');
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    t.mock.timers.tick(1000);
  } finally {
    await owner.query('ROLLBACK');
  }
  const challenge = await request;
  assert.equal(new URL(location(challenge)).searchParams.get('max_age'), '900');
  assert.equal(withdrawn, false);
  assert.equal((await get(path)).status, 200);
});

test('oversized administration responses retain the selected locale and no-store', async () => {
  const response = await post('/pt-BR/collections/new', '', { description: 'X'.repeat(34000) });
  assert.equal(response.status, 413);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.match(await response.text(), /lang="pt-BR"/);
});

test('invalid navigation tokens get bound reauthorization without extending the idle clock on return', async t => {
  const now = Math.floor(Date.now() / 1000) + 60;
  t.mock.timers.enable({ apis: ['Date'], now: now * 1000 });
  provider.response.profile.site_grants = [globalAdmin];
  const { cookie } = await signIn();
  provider.response.invalidToken = true;
  const start = await get('/en/?country=BR&language=Libras&token=private', cookie);
  assert.equal(start.status, 303);
  assert.equal(new URL(location(start)).searchParams.get('prompt'), 'none');
  provider.response.invalidToken = false;
  t.mock.timers.tick(60000);
  const callback = await finish(start, cookie);
  assert.equal(location(callback), '/en/?country=BR&language=Libras&continued=1');
  const page = await get(location(callback), cookie);
  const html = await page.text();
  assert.match(html, /Create a Collection/);
  assert.doesNotMatch(html, /Ocean stories/);
  const { rows: [session] } = await owner.query('SELECT last_activity FROM partner_sessions');
  assert.equal(session.last_activity.getTime(), now * 1000);
});

test('administrative confirmation shares the sign-in rate limit', async () => {
  provider.response.profile.site_grants = [globalAdmin];
  const { cookie, csrf } = await signIn();
  for (let i = 0; i < 29; i++) {
    const start = await post(create, cookie, { csrf });
    assert.equal(start.status, 303);
    await start.body.cancel();
  }
  assert.equal((await post(create, cookie, { csrf })).status, 429);
});

test('recovery and administration resume at the selected form without replaying the write', async () => {
  provider.response.profile.site_grants = [globalAdmin];
  const { cookie, csrf } = await signIn();
  const recovery = hidden + '/recover';
  const admin = hidden + '/admin';
  const redirect = await get(create + '?recover=' + hidden.split('/').at(-1), cookie);
  assert.equal(location(redirect), recovery);
  const fields = { csrf, revision: '1', action: 'recover', returnTo: admin };
  const challenge = await post(recovery, cookie, fields);
  const resumed = await finish(challenge, cookie);
  assert.equal(location(resumed), recovery);
  assert.ok((await (await get(recovery, cookie)).text()).includes('action="' + recovery + '"'));
  assert.equal((await get(hidden, cookie)).status, 404);
  assert.equal(location(await post(recovery, cookie, fields)), hidden);
  const revision = revisionOf(await (await get(admin, cookie)).text());
  await owner.query('UPDATE partner_sessions SET recent_auth_time=NULL');
  const change = await post(admin, cookie, { ...metadata, csrf, revision, action: 'metadata', returnTo: recovery });
  assert.equal(location(await finish(change, cookie)), admin);
  const page = await (await get(admin, cookie)).text();
  assert.ok(page.includes('action="' + admin + '"'));
  assert.match(page, /Private garden/);
  assert.doesNotMatch(page, /New signs/);
});

test('silent authorization preserves the selected Collection for recovery and rechecks the grant', async () => {
  provider.response.profile.site_grants = [globalAdmin];
  const { cookie } = await signIn();
  provider.response.invalidToken = true;
  const start = await get(create + '?recover=' + hidden.split('/').at(-1) + '&token=private', cookie);
  assert.equal(new URL(location(start)).searchParams.get('prompt'), 'none');
  provider.response.invalidToken = false;
  const resumed = await finish(start, cookie);
  assert.equal(location(resumed), hidden + '/recover?continued=1');
  provider.response.profile.site_grants = [];
  assert.equal((await get(location(resumed), cookie)).status, 404);
  assert.equal((await get(hidden, cookie)).status, 404);
});

test('a forbidden Collection action offers localized browse recovery in Chromium', async t => {
  const { cookie } = await signIn();
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const javaScriptEnabled of [false, true]) {
    for (const [width, height] of [[390, 844], [768, 1024], [1440, 900]]) {
      const page = await browser.newPage({ javaScriptEnabled, viewport: { width, height }, ignoreHTTPSErrors: true });
      try {
        page.setDefaultTimeout(3000);
        await page.context().addCookies([{ name: '__Host-signpuddle', value: cookie.split('=')[1], url: origin }]);
        for (const [locale, message, browse] of [
          ['pt-BR', 'Acesso negado.', 'Explorar coleções'],
          ['ar', 'الوصول مرفوض.', 'تصفح المجموعات'],
        ]) {
          const settings = origin + '/' + locale + collection.slice(3) + '/admin';
          assert.equal((await page.goto(settings)).status(), 403);
          assert.equal(await page.locator(':focus').innerText(), message);
          assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
          await page.keyboard.press('Tab');
          assert.equal(await page.locator(':focus').innerText(), browse);
          await Promise.all([page.waitForURL(origin + '/' + locale + '/'), page.keyboard.press('Enter')]);
          assert.match(await page.getByRole('heading', { level: 1 }).innerText(), /Coleções|المجموعات/);
        }
      } finally {
        await page.close();
      }
    }
  }
});

test('Cards switch among readable Collections and offer actions at Add and Manage', async () => {
  const { cookie, id } = await signIn();
  await owner.query(`UPDATE collections SET kind='encyclopedia' WHERE legacy_sgn=44`);
  await owner.query(`INSERT INTO collection_grants (collection_id,principal_id,level,grantor_id,origin)
    SELECT id,$1,2,$1,'manual' FROM collections WHERE legacy_sgn IN (42,44)`, [id]);
  const path = collection + '?spoken=pt';
  const visitor = await (await get(path)).text();
  assert.match(visitor, /Ocean stories/);
  assert.doesNotMatch(visitor, /Private garden|Archived garden|Unpublished garden|entries\/new|\/admin/);
  assert.ok(visitor.includes(encodeURIComponent(path)));
  const add = await (await get(path, cookie)).text();
  assert.match(add, /Encyclopedia.*Private garden/s);
  assert.ok(add.includes(hidden + '?spoken=pt'));
  assert.match(add, /entries\/new/);
  assert.doesNotMatch(add, /\/admin/);
  assert.match(add, /Flor.*Flower/s);
  for (const tool of ['signmaker','signtext','customize','columnmaker','translate','fingerspell']) {
    assert.ok(add.includes(collection + '/tools/' + tool));
  }
  for (const suffix of ['', '?type=sign&amp;spoken=pt', '?type=symbol&amp;spoken=pt', '?type=query&amp;spoken=pt']) {
    assert.ok(add.includes(collection + '/search' + suffix + '"'));
  }
  await owner.query(`INSERT INTO entries(collection_id,sign)
    SELECT $1,'M520x520S10000490x490' FROM generate_series(1,12)`, [collection.split('/').at(-1)]);
  const selected = path + '&selected=' + entry.split('/').at(-1) + '&page=2';
  const resumed = await (await get(selected.replace('/en/', '/ar/'), cookie)).text();
  assert.match(resumed, /Flor.*Flower/s);
  assert.ok(resumed.includes('/pt-BR' + selected.slice(3).replaceAll('&', '&amp;')));
  assert.ok(resumed.includes(path.replace('/en/', '/ar/')));
  await owner.query('UPDATE collection_grants SET level=4');
  const empty = await (await get(hidden + '?spoken=pt', cookie)).text();
  assert.match(empty, /No Entries yet/);
  assert.ok(empty.includes(hidden + '/admin'));
  assert.ok(empty.includes(hidden + '/entries/new'));
  await owner.query('DELETE FROM collection_grants');
  assert.doesNotMatch(await (await get(path, cookie)).text(), /Private garden|entries\/new/);
  assert.equal((await get(hidden + '?spoken=pt', cookie)).status, 404);
});
