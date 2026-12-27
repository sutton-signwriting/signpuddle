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
import { clickAndNavigate, enterAndNavigate, navigate, tapAndNavigate } from '../support/navigation.js';
import { startDatabase } from '../support/service.js';
import { httpsFixture, login, confirmSettings, grantWebAccess, grantConfirmation } from '../support/login.js';

let origin, defaultOrigin, lookupOrigin, provider, owner, db, withdraw;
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
  async function serve(lookup) {
    const app = express();
    const url = await listen('127.0.0.1', app);
    app.use(createApp(db, {
      SIGNPUDDLE_ORIGIN: url, OIDC_ISSUER: provider.issuer, OIDC_SITE: 'synthetic.test',
      OIDC_CLIENT_ID: 'synthetic', OIDC_CLIENT_SECRET: 'synthetic-secret', OIDC_PARTNER_LOOKUP: lookup,
    }, id => withdraw(id)));
    return url;
  }
  defaultOrigin = await serve();
  lookupOrigin = await serve('true');
});

beforeEach(async () => {
  origin = defaultOrigin;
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
  const review = grantConfirmation(await (await get(create, cookie)).text());
  assert.match(await (await get(create, cookie)).text(), /name="country"/);
  assert.equal((await post(create, cookie, { csrf, review, ...creation, region: 'BR-SP' })).status, 422);
  assert.equal((await post(create, cookie, { csrf, review, ...creation, registered_level: '1' })).status, 422);
  assert.equal((await post(create, cookie, { ...creation, csrf: 'invalid' })).status, 403);
  assert.equal((await post(create, cookie, { csrf, review, ...creation }, 'https://other.test')).status, 403);
  const response = await post(create, cookie, { csrf, review, ...creation });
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

async function confirmed(sub) {
  const actor = await signIn(sub);
  const { cookie, csrf } = actor;
  const step = await post('/auth/step-up', cookie, { csrf });
  assert.equal((await finish(step, cookie)).status, 303);
  return actor;
}

test('creation keeps safe corrections and rejects invalid details, geography and access before any grant', async () => {
  provider.response.profile.site_grants = [globalAdmin];
  const { cookie, csrf } = await confirmed();
  const review = grantConfirmation(await (await get(create, cookie)).text());
  for (const change of [
    { country: 'ZZ' }, { region: 'BR-SP' }, { region: 'US-XX' }, { kind: 'unknown' }, { icon: 'other' },
    { name: '  ' }, { name: 'New\nsigns' }, { language: '' }, { description: 'x'.repeat(4001) },
    { public_level: '2' }, { registered_level: '1' }, { public_level: '1', registered_level: '4' },
    { action: 'recover' },
  ]) {
    const rejected = await post(create, cookie, { ...creation, csrf, review, ...change });
    assert.equal(rejected.status, 422);
    const html = await rejected.text();
    assert.match(html, /Check the Collection fields/);
    if (!change.name) assert.ok(html.includes(creation.name));
    if (!change.description) assert.ok(html.includes(creation.description));
  }
  assert.equal((await owner.query('SELECT FROM collections WHERE legacy_sgn IS NULL')).rowCount, 0);
  assert.equal((await owner.query('SELECT FROM collection_grants')).rowCount, 0);
  assert.equal((await owner.query('SELECT FROM audit_events')).rowCount, 0);
});

test('a late creation returns to private form values and needs a new confirmation', async () => {
  provider.response.profile.site_grants = [globalAdmin];
  const { cookie, csrf } = await confirmed();
  const review = grantConfirmation(await (await get(create, cookie)).text());
  const fields = { csrf, review, ...creation, kind: 'encyclopedia', icon: '🌐' };
  await owner.query('UPDATE partner_sessions SET recent_auth_time=NULL');
  const step = await post(create, cookie, fields);
  assert.equal(new URL(location(step)).searchParams.get('max_age'), '900');
  assert.ok(!decodeURIComponent(location(step)).includes(creation.description));
  assert.equal(location(await finish(step, cookie)), create);
  const html = await (await get(create, cookie)).text();
  assert.match(html, /New signs.*My dictionary.*US-CA/s);
  assert.equal((await post(create, cookie, fields)).status, 409);
  assert.equal((await owner.query('SELECT FROM audit_events')).rowCount, 0);
  assert.equal((await owner.query('SELECT FROM collection_grants')).rowCount, 0);
  const saved = await post(create, cookie, { ...fields, review: grantConfirmation(html) });
  assert.equal(saved.status, 303);
  assert.doesNotMatch(await (await get(create, cookie)).text(), /New signs/);
  assert.match(await (await get(location(saved), cookie)).text(), /New signs/);
});

test('the creation retry keeps fields private until fresh authority returns, even across a second challenge', async () => {
  provider.response.profile.site_grants = [globalAdmin];
  const { cookie, csrf } = await confirmed();
  const review = grantConfirmation(await (await get(create, cookie)).text());
  provider.response.userInfoUnavailable = true;
  const outage = await post(create, cookie, { csrf, review, ...creation });
  assert.equal(outage.status, 503);
  assert.doesNotMatch(await outage.text(), /New signs|My dictionary/);
  provider.response.userInfoUnavailable = false;
  provider.response.profile.site_grants = [];
  const denied = await get(create, cookie);
  assert.equal(denied.status, 403);
  assert.doesNotMatch(await denied.text(), /New signs|My dictionary/);
  provider.response.profile.site_grants = [globalAdmin];
  const retry = await (await get(create, cookie)).text();
  assert.match(retry, /New signs.*My dictionary/s);
  await owner.query('UPDATE partner_sessions SET recent_auth_time=NULL');
  provider.response.invalidToken = true;
  const step = await post(create, cookie, { csrf, review: grantConfirmation(retry), ...creation, name: 'Revised name' });
  provider.response.invalidToken = false;
  const resumed = location(await finish(step, cookie));
  assert.equal(resumed, create);
  assert.match(await (await get(create, cookie)).text(), /Revised name/);
  assert.equal((await owner.query('SELECT FROM audit_events')).rowCount, 0);
});

test('fresh UserInfo overrides warm navigation, defers on outage and reauthorizes only an invalid token', async () => {
  const response = provider.response;
  response.profile.site_grants = [globalAdmin];
  const { cookie, csrf, sub } = await confirmed();
  const review = grantConfirmation(await (await get(create, cookie)).text());
  const submit = () => post(create, cookie, { csrf, review, ...creation });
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

async function deniedRecovery(response, status) {
  assert.equal(response.status, status);
  assert.doesNotMatch(await response.text(), /Private garden|Libras|Jardim|BR-SP/);
}

test('recovery confirmation belongs to one Collection and one recent authorization', async () => {
  provider.response.profile.site_grants = [globalAdmin];
  const { cookie, csrf } = await confirmed();
  const path = hidden + '/recover';
  const form = await (await get(path, cookie)).text();
  const fields = { csrf, action: 'recover', review: grantConfirmation(form) };
  await deniedRecovery(await post(collection + '/recover', cookie, fields), 409);
  await owner.query('UPDATE partner_sessions SET recent_auth_time=NULL');
  const challenge = await post(path, cookie, fields);
  assert.equal(new URL(location(challenge)).searchParams.get('max_age'), '900');
  assert.equal(location(await finish(challenge, cookie)), path);
  await deniedRecovery(await post(path, cookie, fields), 409);
  assert.equal((await get(hidden, cookie)).status, 404);
  assert.equal((await owner.query('SELECT FROM collection_grants')).rowCount, 0);
  assert.equal((await owner.query('SELECT FROM audit_events')).rowCount, 0);
});

test('ID selection allows correction and never grants access to absent, archived or unpublished Collections', async () => {
  provider.response.profile.site_grants = [globalAdmin];
  const { cookie, csrf } = await confirmed();
  const cid = hidden.split('/').at(-1);
  for (const query of ['recover=abc-123', 'recover=' + cid + '&recover=' + cid, 'recover=' + cid + '&page=2']) {
    const rejected = await get(create + '?' + query, cookie);
    assert.equal(rejected.status, 422);
    const html = await rejected.text();
    assert.match(html, /Enter one complete Collection ID/);
    assert.doesNotMatch(html, /Private garden|Libras/);
  }
  const review = grantConfirmation(await (await get(hidden + '/recover', cookie)).text());
  for (const suffix of ['4', '5', '6']) {
    const target = hidden.slice(0, -1) + suffix;
    const selected = await get(create + '?recover=' + target.split('/').at(-1), cookie);
    assert.equal(location(selected), target + '/recover');
    for (const response of [await get(location(selected), cookie),
      await post(location(selected), cookie, { csrf, review, action: 'recover' })]) {
      assert.equal(response.status, 404);
      const html = await response.text();
      assert.doesNotMatch(html, /garden|Libras/);
      assert.ok(html.includes(create + '#recover'));
    }
    assert.equal((await get(target, cookie)).status, 404);
  }
  assert.equal((await owner.query('SELECT FROM collections WHERE legacy_sgn=45 AND archived_at IS NOT NULL')).rowCount, 1);
  assert.equal((await owner.query('SELECT FROM collection_grants')).rowCount, 0);
  assert.equal((await owner.query('SELECT FROM audit_events')).rowCount, 0);
});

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
  assert.equal(revisionOf(prompt), undefined);
  const review = grantConfirmation(prompt);
  // A confirmation form left open in another tab is never consent to self-grant.
  await deniedRecovery(await post(path, cookie, { csrf, review }), 422);
  assert.equal((await get(hidden, cookie)).status, 404);
  grants.site_grants = [];
  await deniedRecovery(await post(path, cookie, { csrf, review, action: 'recover' }), 404);
  grants.site_grants = [globalAdmin];
  assert.equal((await post(path, cookie, { csrf, review, action: 'recover' })).status, 303);
  assert.match(await (await get(hidden, cookie)).text(), /Private garden/);
  await deniedRecovery(await post(path, cookie, { csrf, review, action: 'recover' }), 409);
  assert.deepEqual((await owner.query('SELECT actor_id,action,revision,new_policy FROM audit_events')).rows, [{
    actor_id: id, action: 'recover', revision: 2, new_policy: { grant: { principal_id: id, level: 5 } },
  }]);
  assert.deepEqual((await owner.query('SELECT policy_revision FROM collections WHERE legacy_sgn=44')).rows, [
    { policy_revision: 2 },
  ]);
});

async function createPrivate() {
  provider.response.profile.site_grants = [globalAdmin];
  const actor = await confirmed();
  const review = grantConfirmation(await (await get(create, actor.cookie)).text());
  const result = await post(create, actor.cookie, { csrf: actor.csrf, review, ...creation });
  assert.equal(result.status, 303);
  provider.response.profile.site_grants = [];
  const path = location(result);
  const admin = path + '/admin';
  const send = (url, fields) => post(url, actor.cookie, { csrf: actor.csrf, ...fields });
  const submit = async (data, revision) => {
    provider.response.profile.sub = actor.sub;
    revision ??= revisionOf(await (await get(admin, actor.cookie)).text());
    return confirmSettings(await send(admin, { revision, ...data }), url => get(url, actor.cookie), send);
  };
  return { actor, path, admin, submit, send, cid: path.split('/').at(-1) };
}

async function waitForCollectionLock() {
  for (let wait = 0; ; wait++) {
    const blocked = await owner.query(`SELECT 1 FROM pg_stat_activity
      WHERE pg_backend_pid()=ANY(pg_blocking_pids(pid))`);
    if (blocked.rowCount) break;
    assert.ok(wait < 150, 'The request should wait on the Collection');
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

test('recovery rechecks policy and the previous grant after waiting and audits only the confirmed change', async () => {
  provider.response.profile.site_grants = [globalAdmin];
  const { cookie, csrf, id } = await confirmed();
  const cid = hidden.split('/').at(-1);
  const path = hidden + '/recover';
  const reviewRecovery = async () => grantConfirmation(await (await get(path, cookie)).text());
  const confirm = review => post(path, cookie, { csrf, action: 'recover', review });
  const original = await reviewRecovery();
  await owner.query("UPDATE collections SET region='BR-SP' WHERE id=$1", [cid]);
  await deniedRecovery(await confirm(original), 409);
  const first = await reviewRecovery();
  provider.response.onUserInfo = () => owner.query('UPDATE collections SET policy_revision=2 WHERE id=$1', [cid]);
  const stale = await confirm(first);
  assert.equal(stale.status, 409);
  assert.doesNotMatch(await stale.text(), /Private garden|Libras/);
  assert.equal((await get(hidden, cookie)).status, 404);
  delete provider.response.onUserInfo;
  await owner.query(`INSERT INTO collection_grants(collection_id,principal_id,level,grantor_id,origin)
    VALUES ($1,$2,1,$2,'manual')`, [cid, id]);
  const review = await reviewRecovery();
  let changing;
  await owner.query('BEGIN');
  try {
    await owner.query('UPDATE collection_grants SET level=2 WHERE collection_id=$1', [cid]);
    changing = confirm(review);
    await waitForCollectionLock();
    await owner.query('COMMIT');
  } finally {
    await owner.query('ROLLBACK');
  }
  await deniedRecovery(await changing, 409);
  assert.equal((await get(hidden + '/admin', cookie)).status, 403);
  assert.equal((await owner.query('SELECT FROM audit_events')).rowCount, 0);
  assert.equal(location(await confirm(await reviewRecovery())), hidden);
  assert.deepEqual((await owner.query('SELECT actor_id,revision,old_policy,new_policy FROM audit_events')).rows, [{
    actor_id: id, revision: 3, old_policy: { grant: { principal_id: id, level: 2 } },
    new_policy: { grant: { principal_id: id, level: 5 } },
  }]);
});

test('direct grant posts cannot bypass review', async () => {
  const { actor, admin, submit, path } = await createPrivate();
  const person = await signIn();
  for (const fields of [{ account: person.id }, { subject: person.sub }]) {
    const denied = await submit({ action: 'grant', ...fields, level: 5 });
    assert.equal(denied.status, 422);
    assert.ok(!(await denied.text()).includes(person.sub));
    assert.equal((await get(path, person.cookie)).status, 404);
    assert.equal(revisionOf(await (await get(admin, actor.cookie)).text()), '1');
  }
  assert.deepEqual((await owner.query('SELECT action FROM audit_events')).rows, [{ action: 'create' }]);
});

async function propose(admin, actor, member, level, revision = '1') {
  provider.response.profile.sub = actor.sub;
  return post(admin + '/members', actor.cookie, { csrf: actor.csrf, action: 'review', member, level, revision });
}

async function reviewGrant(admin, actor, member, level, revision) {
  revision ??= revisionOf(await (await get(admin, actor.cookie)).text());
  const proposed = await propose(admin, actor, member, level, revision);
  assert.equal(proposed.status, 303);
  const url = location(proposed);
  assert.ok(url.startsWith(admin + '/reviews/') && !url.includes(member));
  const response = await get(url, actor.cookie);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  const html = await response.text();
  const review = grantConfirmation(html);
  const send = (fields = {}, who = actor, path = url) => {
    provider.response.profile.sub = who.sub;
    return post(path, who.cookie, { csrf: who.csrf, action: 'confirm', review, ...fields });
  };
  return { url, html, review, send };
}

test('review one known person and cancel without granting private access', async () => {
  const { actor, admin, path } = await createPrivate();
  const person = await signIn();
  const detail = admin + '/members?member=' + person.sub;
  assert.match(await (await get(detail, actor.cookie)).text(), /Add person.*Review grant/s);
  const { html, url, send } = await reviewGrant(admin, actor, person.sub, 4);
  assert.ok(html.includes(person.sub) && !html.includes(person.id));
  assert.match(html, /New signs.*Explicit grant.*None.*Manage.*Collection access.*None.*Manage/s);
  assert.match(html, /Site Grants.*unchanged/s);
  assert.equal((await get(path, person.cookie)).status, 404);
  assert.equal(location(await send({ action: 'cancel' })), detail);
  assert.equal((await send({ action: 'cancel' })).status, 404);
  assert.equal((await get(url, actor.cookie)).status, 404);
  assert.equal((await get(path, person.cookie)).status, 404);
  assert.equal(revisionOf(await (await get(detail, actor.cookie)).text()), '1');
  assert.deepEqual((await owner.query('SELECT action FROM audit_events')).rows, [{ action: 'create' }]);
});

test('only one confirmation can apply the reviewed grant to the named person and Collection', async () => {
  const { actor, admin, path, cid } = await createPrivate();
  const other = await createPrivate();
  const person = await signIn();
  await owner.query(`INSERT INTO collection_grants(collection_id,principal_id,level,grantor_id,origin)
    VALUES ($1,$2,5,$2,'manual'), ($3,$4,5,$4,'manual')`, [cid, other.actor.id, other.cid, actor.id]);
  const { url, send } = await reviewGrant(admin, actor, person.sub, 2);
  const alternate = await reviewGrant(admin, actor, other.actor.sub, 1);
  for (const [status, attempt] of [
    [422, () => send({ level: 5 })], [422, () => send({ member: other.actor.sub })],
    [422, () => send({ revision: '2' })], [422, () => send({ review: undefined, action: 'grant' })],
    [403, () => send({ csrf: 'bad' })], [409, () => send({ review: alternate.review })],
    [404, () => send({}, other.actor)], [404, () => send({}, actor, url.replace(cid, other.cid))],
  ]) {
    const rejected = await attempt();
    assert.equal(rejected.status, status);
    assert.equal((await get(path, person.cookie)).status, 404);
    assert.equal((await get(other.path, person.cookie)).status, 404);
    if (status !== 409) assert.ok(!(await rejected.text()).includes(person.sub));
  }
  provider.response.profile.sub = other.actor.sub;
  assert.equal((await get(url, other.actor.cookie)).status, 404);
  const results = await Promise.all([send(), send()]);
  assert.deepEqual(results.map(r => r.status).sort(), [303, 404]);
  const detail = location(results.find(r => r.status === 303));
  assert.equal(detail, admin + '/members?member=' + person.sub);
  assert.match(await (await get(detail, actor.cookie)).text(), /Explicit grant.*Add.*Collection access.*Add/s);
  assert.equal((await get(path, person.cookie)).status, 200);
  assert.equal((await get(other.path, person.cookie)).status, 404);
  assert.equal((await send()).status, 404);
  assert.deepEqual((await owner.query(`SELECT actor_id, collection_id, revision, old_policy, new_policy
    FROM audit_events WHERE action='grant'`)).rows, [{
    actor_id: actor.id, collection_id: cid, revision: 2, old_policy: { grant: null },
    new_policy: { grant: { principal_id: person.id, level: 2 } },
  }]);
});

test('waiting behind a grant change shows current access and requires a new review', async () => {
  const { actor, admin, cid, path } = await createPrivate();
  const person = await signIn();
  const pending = await reviewGrant(admin, actor, person.sub, 4);
  let confirming;
  await owner.query('BEGIN');
  try {
    await owner.query('SELECT id FROM collections WHERE id=$1 FOR UPDATE', [cid]);
    confirming = pending.send();
    await waitForCollectionLock();
    await owner.query(`INSERT INTO collection_grants(collection_id,principal_id,level,grantor_id,origin)
      VALUES ($1,$2,2,$3,'manual')`, [cid, person.id, actor.id]);
    await owner.query('UPDATE collections SET policy_revision=2 WHERE id=$1', [cid]);
    await owner.query('COMMIT');
  } catch (error) {
    await owner.query('ROLLBACK');
    throw error;
  }
  for (const stale of [await confirming, await get(pending.url, actor.cookie), await propose(admin, actor, person.sub, 4)]) {
    assert.equal(stale.status, 409);
    const html = await stale.text();
    assert.match(html, /Review the current access.*Explicit grant.*Add.*Collection access.*Add/s);
    assert.doesNotMatch(html, /Confirm grant change/);
    assert.equal(revisionOf(html), '2');
  }
  assert.equal((await get(admin, person.cookie)).status, 403);
  assert.equal((await get(path, person.cookie)).status, 200);
  assert.equal((await owner.query("SELECT FROM audit_events WHERE action='grant'")).rowCount, 0);
  const current = await reviewGrant(admin, actor, person.sub, 4);
  assert.equal((await current.send()).status, 303);
  assert.equal((await get(admin, person.cookie)).status, 200);
});

async function applyGrant(admin, actor, person, level) {
  const { send } = await reviewGrant(admin, actor, person.sub, level);
  const result = await send();
  assert.equal(result.status, 303);
}

test('confirmation expiring behind a lock returns only the same administrator to private review', async t => {
  const now = Math.floor(Date.now() / 1000) + 60;
  t.mock.timers.enable({ apis: ['Date'], now: now * 1000 });
  const { actor, admin, cid, path } = await createPrivate();
  const person = await signIn();
  const pending = await reviewGrant(admin, actor, person.sub, 5);
  await owner.query('UPDATE partner_sessions SET recent_auth_time=to_timestamp($1) WHERE principal_id=$2', [now - 900, actor.id]);
  let confirming;
  await owner.query('BEGIN');
  try {
    await owner.query('SELECT id FROM collections WHERE id=$1 FOR UPDATE', [cid]);
    confirming = pending.send();
    await waitForCollectionLock();
    t.mock.timers.tick(1000);
  } finally {
    await owner.query('ROLLBACK');
  }
  const challenge = await confirming;
  assert.equal(new URL(location(challenge)).searchParams.get('max_age'), '900');
  assert.doesNotMatch(decodeURIComponent(location(challenge)), new RegExp([person.sub, cid, pending.review, pending.url, 'level'].join('|')));
  provider.response.claims = { sub: person.sub };
  provider.response.profile.sub = person.sub;
  assert.equal((await finish(challenge, actor.cookie)).status, 403);
  assert.equal((await get(path, person.cookie)).status, 404);
  provider.response.claims = { sub: actor.sub };
  const resumed = await finish(await pending.send(), actor.cookie);
  assert.equal(location(resumed), pending.url);
  const html = await (await get(location(resumed), actor.cookie)).text();
  assert.ok(html.includes(person.sub) && !html.includes(pending.review));
  assert.match(html, /Explicit grant.*None.*Admin.*Confirm grant change/s);
  assert.equal((await pending.send()).status, 409);
  assert.equal((await get(path, person.cookie)).status, 404);
  assert.equal((await owner.query("SELECT FROM audit_events WHERE action='grant'")).rowCount, 0);
  const review = grantConfirmation(html);
  assert.equal((await pending.send({ review })).status, 303);
  assert.equal((await get(admin, person.cookie)).status, 200);
});

test('a newly appointed Admin can demote the original Admin and hide all pending membership details', async () => {
  const { actor, admin, path, cid } = await createPrivate();
  const deputy = await confirmed();
  const person = await signIn();
  await applyGrant(admin, actor, deputy, 5);
  const pending = await reviewGrant(admin, actor, person.sub, 3);
  const demote = await reviewGrant(admin, deputy, actor.sub, 4);
  assert.equal((await demote.send()).status, 303);
  provider.response.profile.sub = actor.sub;
  for (const denied of [await pending.send(), await get(pending.url, actor.cookie),
    await get(admin + '/members', actor.cookie), await propose(admin, actor, person.sub, 5, '3')]) {
    assert.equal(denied.status, 403);
    assert.doesNotMatch(await denied.text(), new RegExp([person.sub, deputy.sub, actor.sub, 'New signs', pending.review].join('|')));
  }
  assert.equal((await get(path, person.cookie)).status, 404);
  assert.equal((await propose(admin, deputy, deputy.sub, 0, '3')).status, 409);
  const html = await (await get(admin + '/members?member=' + actor.sub, deputy.cookie)).text();
  assert.match(html, /Members \(2\).*Explicit grant.*Manage/s);
  assert.deepEqual((await owner.query(`SELECT actor_id,revision,new_policy->'grant'->>'level' AS level
    FROM audit_events WHERE collection_id=$1 AND action='grant' ORDER BY revision`, [cid])).rows,
  [{ actor_id: actor.id, revision: 2, level: '5' }, { actor_id: deputy.id, revision: 3, level: '4' }]);
});

test('confirmation checks the fresh Admin Site Grant and hides private membership on authority loss', async () => {
  const { actor, admin, cid, path } = await createPrivate();
  const person = await signIn();
  await owner.query('UPDATE collections SET require_site_grant=true WHERE id=$1', [cid]);
  provider.response.profile.site_grants = [globalAdmin];
  const pending = await reviewGrant(admin, actor, person.sub, 5);
  provider.response.userInfoUnavailable = true;
  const unavailable = await pending.send();
  assert.equal(unavailable.status, 503);
  const message = await unavailable.text();
  assert.ok(message.includes('href="' + pending.url + '"'));
  assert.ok(!message.includes(person.sub));
  provider.response.userInfoUnavailable = false;
  assert.equal((await get(pending.url, actor.cookie)).status, 200);
  assert.equal((await get(path, person.cookie)).status, 404);
  provider.response.profile.site_grants = [{ ...globalAdmin, scope: 'country', country: 'BR' }];
  for (const denied of [await pending.send(), await get(pending.url, actor.cookie),
    await get(admin + '/members?member=' + person.sub, actor.cookie),
    await propose(admin, actor, person.sub, 4, '2'), await propose(admin, actor, person.sub, 0)]) {
    assert.equal(denied.status, 403);
    assert.ok(!(await denied.text()).includes(person.sub));
  }
  provider.response.profile.site_grants = [globalAdmin];
  provider.response.onUserInfo = () => owner.query('DELETE FROM collection_grants WHERE collection_id=$1', [cid]);
  const revoked = await pending.send();
  assert.equal(revoked.status, 404);
  assert.doesNotMatch(await revoked.text(), new RegExp([person.sub, actor.sub, 'New signs'].join('|')));
  assert.equal((await get(path, person.cookie)).status, 404);
  assert.deepEqual((await owner.query('SELECT action FROM audit_events')).rows, [{ action: 'create' }]);
});

test('revoking an explicit Edit leaves public View and the Entry Owner’s editing rights intact', async () => {
  const { actor, admin, submit, cid, path } = await createPrivate();
  const person = await signIn();
  const sign = 'M520x520S10000490x490';
  const { rows: [owned] } = await owner.query(`INSERT INTO entries(collection_id,sign,owner_id)
    VALUES ($1,$2,$3) RETURNING id`, [cid, sign, person.id]);
  await applyGrant(admin, actor, person, 3);
  assert.equal((await submit({ action: 'policy', ...creation, public_level: 1 })).status, 303);
  const revoke = await reviewGrant(admin, actor, person.sub, 0);
  assert.match(revoke.html, /Explicit grant.*Edit.*None.*Collection access.*Edit.*View.*Public access.*View.*this Entry Owner can edit/s);
  assert.doesNotMatch(revoke.html, /lose access/);
  assert.equal((await revoke.send()).status, 303);
  const target = path + '/entries/' + owned.id;
  assert.equal((await get(path + '/entries/new', person.cookie)).status, 403);
  const editor = await get(target + '/edit', person.cookie);
  assert.equal(editor.status, 200);
  const binding = /name="binding" value="([^"]+)"/.exec(await editor.text())[1];
  provider.response.profile.sub = person.sub;
  const published = await post(target + '/edit', person.cookie, {
    csrf: person.csrf, binding, action: 'publish', terms: 'Retained', sign,
  });
  assert.equal(published.status, 303);
  assert.match(await (await get(target)).text(), /Retained/);
  assert.deepEqual((await owner.query('SELECT owner_id FROM entries WHERE id=$1', [owned.id])).rows, [{ owner_id: person.id }]);
});

test('the target grant is reloaded after a row lock before revocation', async () => {
  const { actor, admin, cid } = await createPrivate();
  const person = await signIn();
  await applyGrant(admin, actor, person, 1);
  const pending = await reviewGrant(admin, actor, person.sub, 0);
  await owner.query('BEGIN');
  let confirming;
  try {
    await owner.query('UPDATE collection_grants SET level=3 WHERE collection_id=$1 AND principal_id=$2', [cid, person.id]);
    confirming = pending.send();
    await waitForCollectionLock();
    await owner.query('COMMIT');
  } catch (error) {
    await owner.query('ROLLBACK');
    throw error;
  }
  const stale = await confirming;
  assert.equal(stale.status, 409);
  assert.match(await stale.text(), /Review the current access.*Explicit grant.*Edit.*None/s);
  const current = await (await get(admin + '/members?member=' + person.sub, actor.cookie)).text();
  assert.match(current, /Explicit grant.*Edit.*Collection access.*Edit/s);
  assert.equal(revisionOf(current), '2');
  assert.equal((await owner.query("SELECT FROM audit_events WHERE action='grant'")).rowCount, 1);
});

test('a proposal submitted after sign-in freshness expires survives step-up without revealing the person', async () => {
  const { actor, admin, path } = await createPrivate();
  const person = await signIn();
  const detail = admin + '/members?member=' + person.sub;
  const revision = revisionOf(await (await get(detail, actor.cookie)).text());
  await owner.query('UPDATE partner_sessions SET recent_auth_time=NULL WHERE principal_id=$1', [actor.id]);
  provider.response.claims = { sub: actor.sub };
  const challenge = await propose(admin, actor, person.sub, 3, revision);
  assert.equal(new URL(location(challenge)).searchParams.get('max_age'), '900');
  assert.ok(!decodeURIComponent(location(challenge)).includes(person.sub));
  const url = location(await finish(challenge, actor.cookie));
  assert.ok(url.startsWith(admin + '/reviews/') && !url.includes(person.sub));
  const html = await (await get(url, actor.cookie)).text();
  assert.ok(html.includes(person.sub));
  assert.match(html, /Explicit grant.*None.*Edit.*Confirm grant change/s);
  assert.equal((await get(path, person.cookie)).status, 404);
  assert.equal(revisionOf(await (await get(detail, actor.cookie)).text()), revision);
  await applyGrant(admin, actor, person, 3);
  await owner.query('UPDATE partner_sessions SET recent_auth_time=NULL WHERE principal_id=$1', [actor.id]);
  const stale = await finish(await propose(admin, actor, person.sub, 3, revision), actor.cookie);
  const current = await get(location(stale), actor.cookie);
  assert.equal(current.status, 409);
  assert.match(await current.text(), /Review the current access.*Explicit grant.*Edit.*Edit/s);
});

test('a hidden grant review is indistinguishable from an absent Collection before step-up and during an outage', async () => {
  const { actor, admin, cid } = await createPrivate();
  const outsider = await signIn();
  const review = admin + '/reviews/' + randomUUID();
  const absent = review.replace(cid, randomUUID());
  for (const who of [outsider, await confirmed()]) {
    provider.response.profile.sub = who.sub;
    provider.response.userInfoUnavailable = true;
    for (const path of [review, absent]) {
      const response = await get(path, who.cookie);
      assert.equal(response.status, 404);
      assert.doesNotMatch(await response.text(), new RegExp(actor.sub + '|New signs'));
    }
  }
});

test('silent continuation preserves a proposal and its member page without applying the grant', async () => {
  const { actor, admin, path } = await createPrivate();
  const person = await signIn();
  provider.response.claims = { sub: actor.sub };
  provider.response.profile.sub = actor.sub;
  await owner.query("UPDATE partner_sessions SET access_expires_at=now()-interval '1 minute' WHERE principal_id=$1", [actor.id]);
  const challenge = await post(admin + '/members', actor.cookie, {
    csrf: actor.csrf, action: 'review', member: person.sub, level: 2, page: 2, revision: 1,
  });
  assert.equal(new URL(location(challenge)).searchParams.get('prompt'), 'none');
  assert.ok(!decodeURIComponent(location(challenge)).includes(person.sub));
  const url = location(await finish(challenge, actor.cookie));
  assert.ok(url.startsWith(admin + '/reviews/') && url.endsWith('?continued=1'));
  const response = await get(url, actor.cookie);
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.ok(html.includes(person.sub));
  assert.match(html, /Explicit grant.*None.*Add.*Confirm grant change/s);
  assert.equal((await get(path, person.cookie)).status, 404);
  const saved = await post(url.split('?')[0], actor.cookie, {
    action: 'confirm', csrf: actor.csrf, review: grantConfirmation(html),
  });
  assert.equal(location(saved), admin + '/members?page=2&member=' + person.sub);
  assert.equal((await get(path, person.cookie)).status, 200);
});

test('a UserInfo outage before review offers a private retry with the proposed grant intact', async () => {
  const { actor, admin, cid, path } = await createPrivate();
  const person = await signIn();
  await owner.query('UPDATE collections SET require_site_grant=true WHERE id=$1', [cid]);
  provider.response.userInfoUnavailable = true;
  const unavailable = await propose(admin, actor, person.sub, 4);
  assert.equal(unavailable.status, 503);
  const error = await unavailable.text();
  assert.doesNotMatch(error, new RegExp([person.sub, actor.sub, 'New signs'].join('|')));
  const retry = /href="([^"]+\/admin\/reviews\/[a-f0-9-]+)"/.exec(error)?.[1];
  assert.ok(retry);
  provider.response.userInfoUnavailable = false;
  assert.equal((await get(retry, actor.cookie)).status, 403);
  provider.response.profile.site_grants = [globalAdmin];
  const review = await (await get(retry, actor.cookie)).text();
  assert.ok(review.includes(person.sub));
  assert.match(review, /Explicit grant.*None.*Manage.*Confirm grant change/s);
  assert.equal((await get(path, person.cookie)).status, 404);
  assert.deepEqual((await owner.query('SELECT action FROM audit_events')).rows, [{ action: 'create' }]);
});

test('only a current Admin can inspect same-issuer members by Global Account UUID', async () => {
  const { actor, admin, cid } = await createPrivate();
  const person = await signIn();
  await applyGrant(admin, actor, person, 4);
  const foreign = randomUUID();
  await owner.query(`WITH others AS (
    INSERT INTO principals (issuer, subject) VALUES ('https://other.test',$1),('https://other.test',$2)
    RETURNING id)
    INSERT INTO collection_grants (collection_id,principal_id,level,grantor_id,origin)
    SELECT $3,id,5,id,'manual' FROM others`, [foreign, person.sub, cid]);
  const members = admin + '/members';
  const settings = await (await get(admin, actor.cookie)).text();
  assert.ok(settings.includes('href="' + members + '"'));
  assert.ok(!settings.includes(person.id) && !settings.includes(foreign));
  const roster = await get(members, actor.cookie);
  assert.equal(roster.status, 200);
  assert.equal(roster.headers.get('cache-control'), 'private, no-store');
  const html = await roster.text();
  assert.match(html, /Members \(2\)/);
  assert.ok(html.includes(actor.sub) && html.includes(person.sub));
  assert.ok(!html.includes(person.id) && !html.includes(actor.id) && !html.includes(foreign));
  const detail = members + '?member=' + person.sub;
  const selected = await (await get(detail, actor.cookie)).text();
  assert.match(selected, /New signs/);
  assert.match(selected, /Explicit grant.*Manage/s);
  assert.match(selected, /Site Grants.*unavailable/s);
  assert.doesNotMatch(selected, /\/admin\/grants/);
  const own = await (await get(members + '?member=' + actor.sub, actor.cookie)).text();
  assert.match(own, /Your access is read-only/);
  assert.doesNotMatch(own, /Review grant/);
  const missing = async id => {
    const response = await get(members + '?member=' + id, actor.cookie);
    assert.equal(response.status, 200);
    const body = await response.text();
    assert.ok(body.includes('value="' + id + '"'));
    return body.replace('value="' + id + '"', 'value=""');
  };
  const empty = await missing(randomUUID());
  assert.match(empty, /No matching account/);
  assert.equal(await missing(foreign), empty);
  assert.equal(await missing(person.id), empty);
  assert.equal((await get(detail)).status, 401);
  assert.equal((await get(detail, person.cookie)).status, 403);
  await owner.query('BEGIN');
  let pending;
  try {
    await owner.query('SELECT id FROM collections WHERE id=$1 FOR UPDATE', [cid]);
    pending = get(detail, actor.cookie);
    await waitForCollectionLock();
    await owner.query('UPDATE collection_grants SET level=4 WHERE principal_id=$1', [actor.id]);
    await owner.query('COMMIT');
  } catch (error) {
    await owner.query('ROLLBACK');
    throw error;
  }
  const blocked = await pending;
  assert.equal(blocked.status, 403);
  assert.ok(!(await blocked.text()).includes(person.sub));
  for (const path of [members, detail, members + '?member=bad', members + '?page=2']) {
    const denied = await get(path, actor.cookie);
    assert.equal(denied.status, 403);
    assert.doesNotMatch(await denied.text(), new RegExp(person.sub + '|' + actor.sub + '|New signs'));
  }
});

test('member details require recent sign-in even after waiting behind a Collection lock', async t => {
  const now = Math.floor(Date.now() / 1000) + 60;
  t.mock.timers.enable({ apis: ['Date'], now: now * 1000 });
  const { actor, admin, cid } = await createPrivate();
  const detail = admin + '/members?member=' + actor.sub;
  provider.response.userInfoUnavailable = true;
  await owner.query('UPDATE partner_sessions SET recent_auth_time=to_timestamp($1)', [now - 900]);
  assert.match(await (await get(detail, actor.cookie)).text(), /Your access is read-only/);
  await owner.query('BEGIN');
  let pending;
  try {
    await owner.query('SELECT id FROM collections WHERE id=$1 FOR UPDATE', [cid]);
    pending = get(detail, actor.cookie);
    await waitForCollectionLock();
    t.mock.timers.tick(1000);
  } finally {
    await owner.query('ROLLBACK');
  }
  const response = await pending;
  assert.equal(location(response), admin);
  assert.ok(!(await response.text()).includes(actor.sub));
  assert.match(await (await get(admin, actor.cookie)).text(), /Confirm recent sign-in/);
});

async function populateMembers(cid, actor) {
  await owner.query(`WITH accounts AS (
    INSERT INTO principals (issuer,subject)
    SELECT $1, lpad(n::text,8,'0') || '-0000-4000-8000-000000000000' FROM generate_series(1,12) n
    UNION ALL SELECT $1,'hidden@example.invalid' RETURNING id)
    INSERT INTO collection_grants(collection_id,principal_id,level,grantor_id,origin)
    SELECT $2,id,1,$3,'manual' FROM accounts`, [provider.issuer, cid, actor.id]);
}

test('paging counts only same-issuer UUIDs and handles empty pages and invalid selections', async () => {
  const { admin, actor, cid } = await createPrivate();
  await populateMembers(cid, actor);
  const path = admin + '/members';
  const read = async query => (await get(path + query, actor.cookie)).text();
  const first = await read('');
  assert.match(first, /Members \(13\)/);
  assert.ok(first.includes(path + '?page=2'));
  assert.doesNotMatch(first, /@example/);
  const second = await read('?page=2');
  assert.match(second, /Previous/);
  assert.doesNotMatch(second, /Next|@example/);
  assert.match(await read('?page=3'), /This page is empty.*First page/s);
  for (const query of ['?page=-1', '?page=2&page=1', '?member=hidden@example.invalid',
    '?member=' + actor.sub + '&member=' + actor.sub, '?member=' + actor.sub + '&issuer=other']) {
    const response = await get(path + query, actor.cookie);
    assert.equal(response.status, 422);
    assert.doesNotMatch(await response.text(), /@example|Your access is read-only/);
  }
});

test('inspection separates explicit grants, public defaults and private denial for a regional Admin', async () => {
  const { actor, admin, path, submit, cid } = await createPrivate();
  provider.response.profile.site_grants = [{ ...globalAdmin, scope: 'region', country: 'US', region: 'US-CA' }];
  const regional = await confirmed();
  const detail = admin + '/members?member=' + regional.sub;
  const inspect = async () => (await get(detail, actor.cookie)).text();
  const privateView = await inspect();
  assert.match(privateView, /Explicit grant.*None.*Collection access.*None/s);
  assert.match(privateView, /Site Grants alone cannot open a private Collection/);
  assert.doesNotMatch(privateView, /US-CA|synthetic.test/);
  for (const url of [path, admin, admin + '/members', detail]) {
    const denied = await get(url, regional.cookie);
    assert.equal(denied.status, 404);
    assert.doesNotMatch(await denied.text(), new RegExp(actor.sub + '|' + regional.sub + '|New signs'));
  }
  await owner.query(`INSERT INTO entries(collection_id,sign,owner_id)
    VALUES ($1,'M520x520S10000490x490',$2)`, [cid, regional.id]);
  assert.doesNotMatch(await inspect(), /this Entry Owner/);
  assert.equal((await submit({ action: 'policy', ...creation, public_level: 1 })).status, 303);
  assert.match(await inspect(), /Collection access.*View.*this Entry Owner can edit their own Entries/s);
  assert.equal((await submit({ action: 'policy', ...creation, public_level: 1, registered_level: 3 })).status, 303);
  assert.match(await inspect(), /Explicit grant.*None.*Public access.*View.*Signed-in access.*Edit.*Collection access.*Edit/s);
  await applyGrant(admin, actor, regional, 2);
  assert.match(await inspect(), /Explicit grant.*Add.*Collection access.*Edit/s);
  const revoke = await reviewGrant(admin, actor, regional.sub, 0);
  assert.match(revoke.html, /Explicit grant.*Add.*None.*Collection access.*Edit.*Edit.*Signed-in access.*Edit/s);
  assert.equal((await revoke.send({ action: 'cancel' })).status, 303);
  const before = revisionOf(await inspect());
  for (const member of [regional.id, randomUUID()]) {
    const denied = await propose(admin, actor, member, 4, before);
    assert.equal(denied.status, 422);
    assert.ok(!(await denied.text()).includes(member));
  }
  const unchangedGrant = await propose(admin, actor, regional.sub, 2, before);
  assert.equal(unchangedGrant.status, 422);
  const correction = await unchangedGrant.text();
  assert.match(correction, /Choose a different grant level/);
  assert.ok(correction.includes(regional.sub));
  assert.equal(revisionOf(correction), before);
  for (const [status, fields] of [
    [422, { subject: actor.sub, level: 1 }],
    [422, { subject: regional.id, level: 1 }],
    [422, { subject: actor.sub, account: regional.id, level: 4 }],
  ]) {
    const denial = await submit({ action: 'grant', ...fields });
    assert.equal(denial.status, status);
    assert.doesNotMatch(await denial.text(), new RegExp([actor.sub, actor.id, regional.sub, regional.id].join('|')));
    const unchanged = await inspect();
    assert.equal(revisionOf(unchanged), before);
    assert.match(unchanged, /Explicit grant.*Add.*Collection access.*Edit/s);
    assert.match(await (await get(admin + '/members?member=' + actor.sub, actor.cookie)).text(), /Explicit grant.*Admin/s);
  }
  assert.deepEqual((await owner.query("SELECT new_policy->'grant'->>'principal_id' AS target FROM audit_events WHERE action='grant'")).rows,
    [{ target: regional.id }]);
});

test('an Admin cannot change their own grant even with another Admin', async () => {
  const { actor, admin, submit } = await createPrivate();
  const deputy = await confirmed();
  await applyGrant(admin, actor, deputy, 5);
  for (const level of [0, 4, 5]) {
    const denied = await propose(admin, actor, actor.sub, level, '2');
    assert.equal((await submit({ action: 'grant', account: actor.id.toUpperCase(), level }, '2')).status, 422);
    assert.equal(denied.status, 409);
    assert.doesNotMatch(await denied.text(), new RegExp(deputy.id + '|' + deputy.sub));
  }
  assert.equal(revisionOf(await (await get(admin, actor.cookie)).text()), '2');
  assert.deepEqual((await owner.query('SELECT action FROM audit_events ORDER BY revision')).rows,
    [{ action: 'create' }, { action: 'grant' }]);
});

test('delegation is cumulative, local, revisioned and protects the last admin', async () => {
  const { actor, path, admin } = await createPrivate();
  const other = await confirmed();
  assert.equal((await propose(admin, actor, actor.sub, 4)).status, 409);
  assert.equal((await propose(admin, actor, actor.sub, 0)).status, 409);
  for (const denied of [await propose(admin, actor, other.sub, 6), await propose(admin, actor, other.sub, 1, 'bad')]) {
    assert.equal(denied.status, 422);
    assert.doesNotMatch(await denied.text(), new RegExp([actor.sub, other.sub, 'New signs'].join('|')));
    assert.equal((await get(path, other.cookie)).status, 404);
    assert.equal(revisionOf(await (await get(admin, actor.cookie)).text()), '1');
    assert.deepEqual((await owner.query('SELECT action FROM audit_events')).rows, [{ action: 'create' }]);
  }
  await applyGrant(admin, actor, other, 1);
  assert.equal((await propose(admin, actor, other.sub, 0, '1')).status, 409);
  for (let level = 1; level <= 5; level++) {
    if (level > 1) await applyGrant(admin, actor, other, level);
    assert.equal((await get(hidden, other.cookie)).status, 404);
    const page = await get(path, other.cookie);
    assert.equal(page.status, 200);
    assert.equal((await page.text()).includes(admin), level >= 4);
    const settings = await get(admin, other.cookie);
    assert.equal(settings.status, level >= 4 ? 200 : 403);
    const html = await settings.text();
    assert.equal(html.includes(admin + '/members'), level === 5);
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
  const revoke = await reviewGrant(admin, actor, other.sub, 0);
  assert.match(revoke.html, /Explicit grant.*Admin.*None.*Collection access.*Admin.*None.*lose access to this private Collection/s);
  assert.equal((await revoke.send()).status, 303);
  assert.equal((await get(path, other.cookie)).status, 404);
  const { rows: [event] } = await owner.query('SELECT * FROM audit_events ORDER BY revision DESC LIMIT 1');
  assert.equal(event.old_policy.grant.level, 5);
  assert.equal(event.new_policy.grant.level, 0);
});

test('Managers correct details and change the directory without gaining Admin actions', async () => {
  const { actor, admin, path, cid, submit } = await createPrivate();
  assert.equal((await submit({ ...creation, action: 'policy', public_level: '1' })).status, 303);
  await owner.query('UPDATE collection_grants SET level=4 WHERE collection_id=$1', [cid]);
  const page = await (await get(admin, actor.cookie)).text();
  assert.match(page, /Save details/);
  assert.doesNotMatch(page, /Review access|archive|members|imports|name="country"/i);
  for (const action of ['policy', 'archive']) {
    const denied = await submit({ ...creation, action });
    assert.equal(denied.status, 403);
    assert.doesNotMatch(await denied.text(), /New signs|US-CA|name="review"/);
    assert.equal((await get(path)).status, 200);
  }
  const change = { action: 'metadata', name: 'Meadow', description: 'Spring flowers', kind: 'encyclopedia', language: 'Libras', icon: '🌐' };
  const invalid = await submit({ ...change, language: ' ' });
  assert.equal(invalid.status, 422);
  const html = await invalid.text();
  assert.match(html, /Check the Collection fields.*Meadow.*Spring flowers/s);
  assert.doesNotMatch(html, /Review access|name="country"/);
  assert.match(await (await get(path)).text(), /New signs/);
  assert.equal((await submit({ ...change, country: 'BR', public_level: '0' })).status, 303);
  const directory = await (await get('/en/?kind=encyclopedia&language=Libras')).text();
  for (const value of ['🌐', 'Meadow', 'Spring flowers', 'Encyclopedia', 'Libras', 'California']) assert.ok(directory.includes(value), value);
  assert.deepEqual((await owner.query("SELECT new_policy FROM audit_events WHERE action='metadata'")).rows,
    [{ new_policy: { name: 'Meadow', description: 'Spring flowers', kind: 'encyclopedia', language: 'Libras', icon: '🌐' } }]);
});

test('invalid access retains safe corrections without a review or policy write', async () => {
  const { actor, path, submit } = await createPrivate();
  for (const change of [{ region: 'US-CA' }, { registered_level: 2 }, { public_level: 2 }, { public_level: 1, registered_level: 4 }]) {
    const rejected = await submit({ action: 'policy', country: 'BR', region: 'BR-SP', public_level: 0, registered_level: 0, ...change });
    assert.equal(rejected.status, 422);
    const html = await rejected.text();
    assert.match(html, /Check the Collection fields.*BR.*Review access/s);
    assert.doesNotMatch(html, /name="review"/);
    assert.equal(revisionOf(html), '1');
    assert.equal((await get(path)).status, 404);
    assert.match(await (await get(path, actor.cookie)).text(), /California/);
  }
});

test('interrupted settings keep safe input private through renewal and issuer failure', async () => {
  const { actor, admin, path, submit } = await createPrivate();
  const fields = { action: 'metadata', ...metadata, name: 'Renewed details' };
  await owner.query('UPDATE partner_sessions SET recent_auth_time=NULL');
  const challenge = await submit(fields, '1');
  assert.equal(new URL(location(challenge)).searchParams.get('max_age'), '900');
  const resumed = location(await finish(challenge, actor.cookie));
  assert.ok(resumed.startsWith(admin + '/settings/'));
  assert.doesNotMatch(resumed, /Renewed|details/);
  const html = await (await get(resumed, actor.cookie)).text();
  assert.match(html, /Renewed details.*Save details/s);
  assert.doesNotMatch(await (await get(path, actor.cookie)).text(), /Renewed details/);
  const other = await signIn(actor.sub);
  await finish(await post('/auth/step-up', other.cookie, { csrf: other.csrf }), other.cookie);
  assert.equal((await get(admin, other.cookie)).status, 200);
  const denied = await get(resumed, other.cookie);
  assert.equal(denied.status, 404);
  assert.doesNotMatch(await denied.text(), /Renewed details|New signs/);
  provider.response.userInfoUnavailable = true;
  const failed = await submit({ action: 'policy', country: 'BR', region: 'BR-SP', public_level: 1, registered_level: 3 }, '1');
  assert.equal(failed.status, 503);
  const retry = await failed.text();
  assert.doesNotMatch(retry, /New signs|BR-SP/);
  provider.response.userInfoUnavailable = false;
  const url = /href="([^"]+\/admin\/settings\/[\w-]+)"/.exec(retry)[1];
  const proposed = await (await get(url, actor.cookie)).text();
  assert.match(proposed, /BR-SP.*Review access/s);
  assert.equal((await get(path)).status, 404);
  assert.equal((await submit(fields, revisionOf(html))).status, 303);
  assert.match(await (await get(path, actor.cookie)).text(), /Renewed details/);
});

test('renewal requires a new archive confirmation and a fresh Admin Site Grant', async () => {
  const { actor, admin, path, cid } = await createPrivate();
  await owner.query('UPDATE collections SET require_site_grant=true WHERE id=$1', [cid]);
  provider.response.profile.site_grants = [globalAdmin];
  const url = location(await post(admin, actor.cookie, { action: 'archive', revision: '1', csrf: actor.csrf }));
  const review = async () => grantConfirmation(await (await get(url, actor.cookie)).text());
  const confirm = token => post(url, actor.cookie, { action: 'confirm', review: token, csrf: actor.csrf });
  const prior = await review();
  await owner.query('UPDATE partner_sessions SET recent_auth_time=NULL');
  const challenge = await confirm(prior);
  assert.equal(location(await finish(challenge, actor.cookie)), url);
  assert.equal((await confirm(prior)).status, 409);
  const current = await review();
  assert.notEqual(prior, current);
  provider.response.profile.site_grants = [];
  for (const denied of [await confirm(current), await get(url, actor.cookie)]) {
    assert.equal(denied.status, 403);
    assert.doesNotMatch(await denied.text(), /New signs|Confirm archive/);
  }
  assert.equal((await get(path, actor.cookie)).status, 200);
  assert.equal((await owner.query("SELECT FROM audit_events WHERE action='archive'")).rowCount, 0);
  provider.response.profile.site_grants = [globalAdmin];
  assert.equal((await confirm(current)).status, 303);
  assert.equal((await get(path, actor.cookie)).status, 404);
});

test('an issuer outage while correcting a stale submission keeps safe values for a fresh review', async () => {
  const { actor, path, submit } = await createPrivate();
  let checks = 0;
  provider.response.onUserInfo = () => { provider.response.userInfoUnavailable = ++checks === 2; };
  const failed = await submit({ ...metadata, action: 'metadata', name: 'Retained example' }, '2');
  assert.equal(failed.status, 503);
  const html = await failed.text();
  assert.doesNotMatch(html, /Retained example|New signs/);
  delete provider.response.onUserInfo;
  provider.response.userInfoUnavailable = false;
  const retry = /href="([^"]+\/admin\/settings\/[\w-]+)"/.exec(html)[1];
  const stale = await get(retry, actor.cookie);
  assert.equal(stale.status, 409);
  assert.match(await stale.text(), /New signs.*Retained example/s);
  assert.doesNotMatch(await (await get(path, actor.cookie)).text(), /Retained example/);
});

test('an Admin can return from review to the proposed access without browser history', async () => {
  const { actor, admin, path, send } = await createPrivate();
  const url = location(await send(admin, {
    action: 'policy', revision: '1', country: 'BR', region: 'BR-SP', public_level: '1', registered_level: '2',
  }));
  const review = grantConfirmation(await (await get(url, actor.cookie)).text());
  const editing = await send(url, { action: 'edit', review });
  assert.equal(editing.status, 303);
  const html = await (await get(location(editing), actor.cookie)).text();
  assert.match(html, /BR-SP.*Review access/s);
  assert.equal((await get(path)).status, 404);
  assert.equal((await send(url, { action: 'confirm', review })).status, 404);
  assert.equal((await get(path)).status, 404);
});

test('a policy change during final authorization restores the proposal beside the current settings', async () => {
  const { actor, admin, cid, path, send } = await createPrivate();
  const url = location(await send(admin, {
    action: 'policy', revision: '1', country: 'BR', region: 'BR-SP', public_level: '1', registered_level: '2',
  }));
  const review = grantConfirmation(await (await get(url, actor.cookie)).text());
  provider.response.onUserInfo = async () => {
    delete provider.response.onUserInfo;
    await owner.query("UPDATE collections SET region='US-NY', policy_revision=2 WHERE id=$1", [cid]);
  };
  const stale = await send(url, { action: 'confirm', review });
  assert.equal(stale.status, 409);
  const html = await stale.text();
  assert.match(html, /US-NY.*BR-SP.*Review access/s);
  assert.doesNotMatch(html, /name="review"/);
  assert.equal(revisionOf(html), '2');
  assert.equal((await get(path)).status, 404);
  assert.equal((await owner.query("SELECT FROM audit_events WHERE action='policy'")).rowCount, 0);
});

test('access and archive require review of the same Collection and unchanged policy', async () => {
  const { actor, admin, path, send } = await createPrivate();
  const proposed = await send(admin, {
    action: 'policy', revision: '1', country: 'BR', region: 'BR-SP', public_level: '1', registered_level: '2',
  });
  assert.equal(proposed.status, 303);
  assert.equal((await get(path)).status, 404);
  const review = location(proposed);
  assert.ok(review.startsWith(admin + '/settings/'));
  for (const url of [review, admin]) for (const suffix of ['?action=confirm', '?continued=1&continued=1']) {
    const invalid = await get(url + suffix, actor.cookie);
    assert.equal(invalid.status, 422);
    assert.doesNotMatch(await invalid.text(), /BR-SP|New signs|name="review"/);
  }
  const other = await signIn(actor.sub);
  await finish(await post('/auth/step-up', other.cookie, { csrf: other.csrf }), other.cookie);
  assert.equal((await get(admin, other.cookie)).status, 200);
  const hidden = await get(review, other.cookie);
  assert.equal(hidden.status, 404);
  assert.doesNotMatch(await hidden.text(), /BR-SP|New signs|name="review"/);
  const html = await (await get(review, actor.cookie)).text();
  assert.match(html, /New signs.*US-CA.*BR-SP.*None.*View.*None.*Add/s);
  const confirmation = { action: 'confirm', review: grantConfirmation(html) };
  assert.equal((await send(review, { ...confirmation, registered_level: 3 })).status, 422);
  const archive = location(await send(admin, { action: 'archive', revision: '1' }));
  assert.equal((await get(path, actor.cookie)).status, 200);
  const archiveHtml = await (await get(archive, actor.cookie)).text();
  assert.match(archiveHtml, /Archiving removes/);
  assert.equal((await send(archive, confirmation)).status, 409);
  assert.equal((await send(review, confirmation)).status, 303);
  assert.equal((await get(path)).status, 200);
  const stale = await send(archive, { action: 'confirm', review: grantConfirmation(archiveHtml) });
  assert.equal(stale.status, 409);
  assert.doesNotMatch(await stale.text(), /name="review"/);
  assert.equal((await get(path)).status, 200);
  assert.deepEqual((await owner.query('SELECT action FROM audit_events ORDER BY revision')).rows,
    [{ action: 'create' }, { action: 'policy' }]);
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
  const click = (role, name) => clickAndNavigate(page.getByRole(role, { name, exact: true }));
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
  await click('button', 'Revisar acesso');
  await click('button', 'Salvar acesso');
  assert.match(await (await get(url)).text(), /Minha coleção/);
  await click('link', 'Configurações da coleção');
  await click('button', 'Revisar arquivamento');
  await click('button', 'Confirmar arquivamento');
  assert.equal((await get(url)).status, 404);
});

test('an outage during recovery does not distinguish hidden from absent, and logout ends a private listing', async () => {
  const { actor, path } = await createPrivate();
  const { cookie, csrf } = actor;
  provider.response.userInfoUnavailable = true;
  const recover = url => post(url + '/recover', cookie, { csrf, review: 'unverified', action: 'recover' });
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
  const { actor, submit, admin, path } = await createPrivate();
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
    await applyGrant(admin, actor, other, n);
    assert.equal(await level(other.id), [2, 2, 3, 4, 5][n - 1]);
    assert.equal(await level(other.id, hidden.split('/').at(-1)), undefined);
  }
});

test('a confirmation expiring behind a Collection lock prevents even the withdrawal step', async t => {
  const now = Math.floor(Date.now() / 1000) + 60;
  t.mock.timers.enable({ apis: ['Date'], now: now * 1000 });
  const { submit, path, admin, actor } = await createPrivate();
  assert.equal((await submit({ ...creation, action: 'policy', public_level: 1 })).status, 303);
  const url = location(await post(admin, actor.cookie, { csrf: actor.csrf, action: 'archive', revision: '2' }));
  const review = grantConfirmation(await (await get(url, actor.cookie)).text());
  await owner.query('UPDATE partner_sessions SET recent_auth_time=to_timestamp($1)', [now - 900]);
  let withdrawn = false;
  withdraw = async () => { withdrawn = true; };
  await owner.query('BEGIN');
  let request;
  try {
    await owner.query('SELECT id FROM collections FOR UPDATE');
    request = post(url, actor.cookie, { action: 'confirm', review, csrf: actor.csrf });
    await waitForCollectionLock();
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
  const review = grantConfirmation(await (await get(recovery, cookie)).text());
  assert.equal((await get(hidden, cookie)).status, 404);
  await deniedRecovery(await post(recovery, cookie, fields), 422);
  assert.equal(location(await post(recovery, cookie, { csrf, review, action: 'recover' })), hidden);
  const revision = revisionOf(await (await get(admin, cookie)).text());
  await owner.query('UPDATE partner_sessions SET recent_auth_time=NULL');
  const change = await post(admin, cookie, { ...metadata, csrf, revision, action: 'metadata', returnTo: recovery });
  const selected = location(await finish(change, cookie));
  assert.ok(selected.startsWith(admin + '/settings/'));
  const pending = await (await get(selected, cookie)).text();
  assert.ok(pending.includes('action="' + admin + '"'));
  assert.match(pending, /New signs/);
  assert.doesNotMatch(pending, /returnTo|\/recover/);
  const page = await (await get(admin, cookie)).text();
  assert.ok(page.includes('action="' + admin + '"'));
  assert.match(page, /Private garden/);
  assert.doesNotMatch(page, /New signs/);
});

test('an issuer outage during ID selection retries the same recovery privately', async () => {
  provider.response.profile.site_grants = [globalAdmin];
  const { cookie } = await confirmed();
  provider.response.userInfoUnavailable = true;
  const selection = await get(create + '?recover=' + hidden.split('/').at(-1), cookie);
  assert.equal(selection.status, 503);
  const html = await selection.text();
  assert.doesNotMatch(html, /Private garden|Libras/);
  const retry = /href="([^"]+)">Try again/.exec(html)[1];
  assert.equal(retry, hidden + '/recover');
  provider.response.userInfoUnavailable = false;
  const resumed = await (await get(retry, cookie)).text();
  assert.doesNotMatch(resumed, /Private garden|Libras/);
  grantConfirmation(resumed);
  assert.equal((await get(hidden, cookie)).status, 404);
  assert.equal((await owner.query('SELECT FROM audit_events')).rowCount, 0);
});

test('an expired token at ID selection resumes only the selected recovery and requires fresh confirmation', async () => {
  provider.response.profile.site_grants = [globalAdmin];
  const { cookie, csrf } = await confirmed();
  const path = hidden + '/recover';
  const old = grantConfirmation(await (await get(path, cookie)).text());
  await owner.query("UPDATE partner_sessions SET access_expires_at=now()-interval '1 minute'");
  const challenge = await get(create + '?recover=' + hidden.split('/').at(-1), cookie);
  assert.equal(challenge.status, 303);
  assert.equal(new URL(location(challenge)).searchParams.get('prompt'), 'none');
  const resumed = location(await finish(challenge, cookie));
  assert.equal(resumed, path + '?continued=1');
  const html = await (await get(resumed, cookie)).text();
  assert.doesNotMatch(html, /Private garden|Libras/);
  const confirm = review => post(path, cookie, { csrf, review, action: 'recover' });
  await deniedRecovery(await confirm(old), 409);
  assert.equal((await get(hidden, cookie)).status, 404);
  assert.equal((await owner.query('SELECT FROM audit_events')).rowCount, 0);
  assert.equal(location(await confirm(grantConfirmation(html))), hidden);
});

test('silent authorization preserves the selected Collection for recovery and rechecks the grant', async () => {
  provider.response.profile.site_grants = [globalAdmin];
  const { cookie } = await signIn();
  provider.response.invalidToken = true;
  const select = create + '?recover=' + hidden.split('/').at(-1);
  for (const invalid of [select + '&token=private', select + '&recover=other', create + '?page=2',
    hidden + '/recover?continued=1&continued=1']) {
    const response = await get(invalid, cookie);
    assert.equal(response.status, 422);
    assert.equal(location(response), null);
    assert.doesNotMatch(await response.text(), /Private garden|Libras|token=private/);
  }
  const start = await get(select, cookie);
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

test('disabled downloads stay hidden from readers and cannot be refreshed by managers', async () => {
  const { cookie, id, csrf } = await signIn();
  await owner.query(`INSERT INTO collection_grants (collection_id, principal_id, level, grantor_id, origin)
    SELECT id,$1,4,$1,'manual' FROM collections WHERE legacy_sgn=42`, [id]);
  const admin = collection + '/admin';
  for (const path of [collection, admin]) {
    const page = await get(path, cookie);
    assert.equal(page.status, 200);
    assert.doesNotMatch(await page.text(), /Downloads|\/exports\/|Files written|Refresh downloads/);
  }
  const before = await owner.query('SELECT * FROM exports ORDER BY id');
  const denied = await post(admin, cookie, { csrf, revision: 1, action: 'refresh' });
  assert.equal(denied.status, 404);
  assert.doesNotMatch(await denied.text(), /Refresh downloads|Files written|Queued|Jardim/);
  assert.deepEqual((await owner.query('SELECT * FROM exports ORDER BY id')).rows, before.rows);
  assert.equal((await owner.query('SELECT FROM audit_events')).rowCount, 0);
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

test('Split A keeps the member page, selection and localized focus with or without scripts', async t => {
  const { admin, actor, submit, cid } = await createPrivate();
  const person = await signIn('ffffffff-aaaa-4000-8888-000000000001');
  const known = await signIn();
  await populateMembers(cid, actor);
  assert.equal((await submit({ ...metadata, name: 'Jardim'.repeat(30), action: 'metadata' })).status, 303);
  await applyGrant(admin, actor, person, 1);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  let adding = true;
  for (const javaScriptEnabled of [false, true]) {
    const page = await browser.newPage({ javaScriptEnabled, hasTouch: true, ignoreHTTPSErrors: true });
    t.after(() => page.close());
    page.setDefaultTimeout(4000);
    await page.context().addCookies([{ name: '__Host-signpuddle', value: actor.cookie.split('=')[1], url: origin }]);
    const checkWidth = async () => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    for (const [locale, members, next, label, back, unavailable, invalid] of [
      ['en', 'Members', 'Next', 'Global Account UUID', 'Back to members', 'Details are unavailable', 'Check the page'],
      ['pt-BR', 'Membros', 'Próxima', 'UUID da conta global', 'Voltar aos membros', 'Os detalhes não estão disponíveis', 'Verifique o número'],
      ['ar', 'الأعضاء', 'التالي', 'معرّف الحساب العالمي', 'العودة إلى الأعضاء', 'تفاصيل الصلاحيات غير متاحة', 'تحقق من رقم'],
    ]) {
      const settings = origin + '/' + locale + admin.slice(3);
      const roster = settings + '/members';
      const detail = roster + '?page=2&member=' + person.sub;
      for (const [width, height] of [[390, 844], [768, 1024], [1440, 900]]) {
        await page.setViewportSize({ width, height });
        await page.goto(settings);
        await Promise.all([page.waitForURL(roster), page.getByRole('link', { name: members, exact: true }).tap()]);
        assert.equal(await page.locator('html').getAttribute('dir'), locale === 'ar' ? 'rtl' : 'ltr');
        await checkWidth();
        await Promise.all([page.waitForURL(roster + '?page=2'), page.getByRole('link', { name: next, exact: true }).tap()]);
        const row = page.getByRole('link', { name: new RegExp(person.sub) });
        await row.focus();
        await Promise.all([page.waitForURL(detail), page.keyboard.press('Enter')]);
        assert.equal(await page.locator(':focus').innerText(), person.sub);
        assert.ok(await page.getByText(unavailable).isVisible());
        assert.equal(await row.isVisible(), width > 390);
        if (width > 390) {
          const list = await row.boundingBox();
          const heading = await page.getByRole('heading', { name: person.sub }).boundingBox();
          assert.ok(list.x + list.width <= heading.x || heading.x + heading.width <= list.x);
          assert.equal(list.x > heading.x, locale === 'ar');
        }
        await checkWidth();
        await Promise.all([page.waitForURL(roster + '?page=2#member-' + person.sub), page.getByRole('link', { name: back }).tap()]);
        assert.ok(page.url().startsWith(roster + '?page=2'));
        assert.ok(await row.evaluate(link => link === document.activeElement));
        const input = page.getByLabel(label);
        const partial = person.sub.slice(0, -1) + (javaScriptEnabled ? '' : 'g');
        await input.fill(partial);
        await Promise.all([page.waitForURL(roster + '?page=2&member=' + partial), input.press('Enter')]);
        assert.ok((await page.locator(':focus').innerText()).includes(invalid));
        assert.equal(await input.inputValue(), partial);
        if (width === 390) {
          for (const subject of [known.sub, '00000001-0000-4000-8000-000000000000']) {
            await input.fill(subject);
            await Promise.all([page.waitForURL(roster + '?page=2&member=' + subject), input.press('Enter')]);
            assert.equal(await page.locator(':focus').innerText(), subject);
            await Promise.all([page.waitForURL(roster + '?page=2#member-search'), page.getByRole('link', { name: back }).tap()]);
            assert.ok(await input.evaluate(field => field === document.activeElement));
          }
        }
        await checkWidth();
        await input.fill(person.sub);
        await Promise.all([page.waitForURL(detail), input.press('Enter')]);
        assert.equal(await page.locator(':focus').innerText(), person.sub);
        const target = locale === 'pt-BR' ? 'ar' : 'pt-BR';
        const language = target === 'ar' ? 'العربية' : 'Português (Brasil)';
        await page.locator('header summary').click();
        await Promise.all([page.waitForURL(detail.replace('/' + locale + '/', '/' + target + '/')),
          page.getByRole('link', { name: language, exact: true }).tap()]);
        await page.goBack();
        assert.equal(page.url(), detail);
        const [review, confirm, cancel, view, add, revoke, warning, stale, cancelled, changed] = {
          en: ['Review grant', 'Confirm grant change', 'Cancel', 'View', 'Add', 'Revoke', 'lose access', 'Review the current access', 'Grant change cancelled.', 'Collection Grant updated.'],
          'pt-BR': ['Revisar permissão', 'Confirmar alteração de permissão', 'Cancelar', 'Ver', 'Adicionar', 'Revogar', 'perderá o acesso', 'Revise o acesso atual', 'Alteração cancelada.', 'Permissão da coleção atualizada.'],
          ar: ['مراجعة الصلاحية', 'تأكيد تغيير الصلاحية', 'إلغاء', 'عرض', 'إضافة', 'إلغاء الصلاحية', 'سيفقد هذا الشخص', 'راجع الوصول الحالي', 'تم إلغاء التغيير.', 'تم تحديث صلاحية المجموعة.'],
        }[locale];
        const button = name => page.getByRole('button', { name, exact: true });
        const choose = async label => {
          await page.getByRole('combobox').selectOption({ label });
          await button(review).focus();
          await Promise.all([page.waitForURL(settings + '/reviews/*'), page.keyboard.press('Enter')]);
          assert.equal(await page.locator(':focus').innerText(), review);
          assert.ok((await page.getByRole('main').innerText()).includes(person.sub));
          assert.equal(await page.locator('html').getAttribute('dir'), locale === 'ar' ? 'rtl' : 'ltr');
          assert.ok((await button(confirm).boundingBox()).height >= 44);
          await checkWidth();
        };
        await choose(revoke);
        assert.ok(await page.getByText(warning).isVisible());
        await Promise.all([page.waitForURL(detail), button(cancel).tap()]);
        assert.equal(await page.locator(':focus').innerText(), person.sub);
        assert.equal(await page.getByRole('status').innerText(), cancelled);
        const before = adding ? view : add;
        const after = adding ? add : view;
        await choose(after);
        assert.deepEqual(await page.getByRole('cell').allTextContents(), [before, after, before, after]);
        if (width === 390) {
          await owner.query('UPDATE collections SET policy_revision=policy_revision+1 WHERE id=$1', [cid]);
          await clickAndNavigate(button(confirm));
          assert.ok((await page.locator(':focus').innerText()).includes(stale));
          assert.equal(await button(confirm).count(), 0);
          await checkWidth();
          await choose(after);
        }
        await Promise.all([page.waitForURL(detail), button(confirm).tap()]);
        assert.equal(await page.locator(':focus').innerText(), person.sub);
        assert.equal(await page.getByRole('status').innerText(), changed);
        await page.reload();
        assert.equal(await page.getByRole('status').count(), 0);
        assert.equal(await page.getByRole('definition').first().innerText(), after);
        adding = !adding;
      }
    }
  }
});

test('localized creation and ID recovery work by keyboard and touch with scripts off and on', async t => {
  provider.response.profile.site_grants = [globalAdmin];
  const creator = await confirmed();
  const operator = await confirmed();
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const javaScriptEnabled of [false, true]) {
    const page = await browser.newPage({ javaScriptEnabled, hasTouch: true, ignoreHTTPSErrors: true });
    page.setDefaultTimeout(5000);
    const use = async actor => {
      provider.response.profile.sub = actor.sub;
      await page.context().addCookies([{ name: '__Host-signpuddle', value: actor.cookie.split('=')[1], url: origin }]);
    };
    const checkWidth = async () => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    const focus = () => page.locator(':focus').innerText();
    const button = name => page.getByRole('button', { name, exact: true });
    for (const [locale, createLabel, name, language, kind, icon, country, region, invalid, recoverLabel, idLabel, invalidId, confirm] of [
      ['en', 'Create a Collection', 'Name', 'Sign language', 'Type', 'Icon', 'Country', 'Region', 'Check the Collection fields',
        'Recover administration by ID', 'Collection ID', 'Enter one complete', 'Grant myself admin access'],
      ['pt-BR', 'Criar coleção', 'Nome', 'Língua de sinais', 'Tipo', 'Ícone', 'País', 'Região', 'Verifique os campos',
        'Recuperar administração por ID', 'ID da coleção', 'Digite um único', 'Conceder acesso administrativo à minha conta'],
      ['ar', 'إنشاء مجموعة', 'الاسم', 'لغة الإشارة', 'النوع', 'الأيقونة', 'البلد', 'المنطقة', 'تحقّق من الحقول',
        'استعادة الإدارة بالمعرّف', 'معرّف المجموعة', 'أدخل معرّف', 'منح حسابي صلاحية المسؤول'],
    ]) {
      const directory = origin + '/' + locale + '/';
      const setup = directory + 'collections/new';
      for (const [width, height] of [[390, 844], [768, 1024], [1440, 900]]) {
        await page.setViewportSize({ width, height });
        await use(creator);
        await page.goto(directory);
        await Promise.all([page.waitForURL(setup), page.getByRole('link', { name: createLabel }).tap()]);
        assert.equal(await focus(), createLabel);
        assert.equal(await page.locator('html').getAttribute('dir'), locale === 'ar' ? 'rtl' : 'ltr');
        const privateName = 'Private-' + randomUUID() + 'Jardim'.repeat(20);
        await page.getByLabel(name, { exact: true }).fill(privateName);
        await page.getByLabel(language).fill('Libras');
        await page.getByLabel(kind).selectOption('encyclopedia');
        await page.getByLabel(icon).selectOption('🌐');
        await page.getByLabel(country).fill('BR');
        await page.getByLabel(region).fill('US-CA');
        await button(createLabel).focus();
        await Promise.all([
          page.waitForResponse(r => r.url() === setup && r.status() === 422),
          navigate(page, () => page.keyboard.press('Enter')),
        ]);
        await page.getByRole('alert').waitFor();
        assert.ok((await focus()).includes(invalid));
        assert.equal(await page.getByLabel(name, { exact: true }).inputValue(), privateName);
        assert.equal(await page.getByLabel(kind).inputValue(), 'encyclopedia');
        assert.equal(await page.getByLabel(icon).inputValue(), '🌐');
        await checkWidth();
        await page.getByLabel(region).fill('BR-SP');
        await Promise.all([page.waitForURL(url => url.href !== setup), button(createLabel).tap()]);
        const target = page.url();
        const cid = target.split('/').at(-1);
        assert.ok((await page.getByRole('main').innerText()).includes(privateName));
        assert.equal((await get(new URL(target).pathname, operator.cookie)).status, 404);
        await use(operator);
        await page.goto(directory);
        await Promise.all([page.waitForURL(setup + '#recover'), page.getByRole('link', { name: recoverLabel }).tap()]);
        const input = page.getByLabel(idLabel);
        assert.ok(await input.evaluate(el => el === document.activeElement));
        await input.fill('abc-123');
        await Promise.all([page.waitForURL(setup + '?recover=abc-123'), input.press('Enter')]);
        assert.ok((await focus()).includes(invalidId));
        assert.equal(await input.inputValue(), 'abc-123');
        await checkWidth();
        await input.fill(cid);
        await Promise.all([page.waitForURL(target + '/recover'), input.press('Enter')]);
        assert.equal(await focus(), recoverLabel);
        const prompt = await page.getByRole('main').innerText();
        assert.ok(prompt.includes(cid) && !prompt.includes(privateName));
        assert.doesNotMatch(prompt, /Libras|BR-SP/);
        assert.ok((await button(confirm).boundingBox()).height >= 44);
        await checkWidth();
        const otherLocale = locale === 'ar' ? 'en' : 'ar';
        await page.locator('header summary').click();
        await Promise.all([page.waitForURL(target.replace('/' + locale + '/', '/' + otherLocale + '/') + '/recover'),
          page.getByRole('link', { name: otherLocale === 'ar' ? 'العربية' : 'English' }).tap()]);
        await page.goBack();
        assert.equal(page.url(), target + '/recover');
        assert.equal((await get(new URL(target).pathname, operator.cookie)).status, 404);
        await button(confirm).focus();
        await Promise.all([page.waitForURL(target), page.keyboard.press('Enter')]);
        assert.ok((await page.getByRole('main').innerText()).includes(privateName));
      }
    }
    await page.close();
  }
});

test('regional authority, issuer failure and logout during the final check prevent creation and recovery', async () => {
  const regional = { ...globalAdmin, scope: 'region', country: 'US', region: 'US-CA' };
  await owner.query("UPDATE collections SET country='US', region='US-CA' WHERE legacy_sgn=44");
  for (const path of [create, hidden + '/recover']) {
    provider.response.profile.site_grants = [globalAdmin];
    const { cookie, csrf } = await confirmed();
    const review = grantConfirmation(await (await get(path, cookie)).text());
    const submit = () => post(path, cookie, { csrf, review, ...(path === create ? creation : { action: 'recover' }) });
    provider.response.profile.site_grants = [regional];
    for (const rejected of [await get(path, cookie), await submit()]) {
      assert.equal(rejected.status, path === create ? 403 : 404);
      assert.doesNotMatch(await rejected.text(), /Private garden|Libras|US-CA|New signs/);
    }
    provider.response.profile.site_grants = [globalAdmin];
    provider.response.userInfoUnavailable = true;
    const outage = await submit();
    assert.equal(outage.status, 503);
    assert.doesNotMatch(await outage.text(), /Private garden|Libras|US-CA|New signs/);
    provider.response.userInfoUnavailable = false;
    provider.response.onUserInfo = () => post('/auth/sign-out', cookie, { csrf });
    const ended = await submit();
    delete provider.response.onUserInfo;
    assert.equal(ended.status, 401);
    assert.doesNotMatch(await ended.text(), /Private garden|Libras|US-CA|New signs/);
    assert.equal((await get(hidden, cookie)).status, 404);
    assert.equal((await owner.query('SELECT FROM collections WHERE legacy_sgn IS NULL')).rowCount, 0);
    assert.equal((await owner.query('SELECT FROM collection_grants')).rowCount, 0);
    assert.equal((await owner.query('SELECT FROM audit_events')).rowCount, 0);
  }
});

test('localized settings keep focus, input and review across sizes with and without scripts', async t => {
  const { actor, admin, path, submit } = await createPrivate();
  const longName = 'Jardim'.repeat(30);
  assert.equal((await submit({ ...metadata, name: longName, action: 'metadata' })).status, 303);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const javaScriptEnabled of [false, true]) {
    const page = await browser.newPage({ javaScriptEnabled, hasTouch: true, ignoreHTTPSErrors: true });
    t.after(() => page.close());
    page.setDefaultTimeout(4000);
    await page.context().addCookies([{ name: '__Host-signpuddle', value: actor.cookie.split('=')[1], url: origin }]);
    const fit = async () => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    const button = name => page.getByRole('button', { name, exact: true });
    for (const [locale, country, region, review, error, cancel, archive, confirm, edit] of [
      ['en', 'Country', 'Region', 'Review access', 'Check the Collection fields', 'Cancel', 'Review archive', 'Confirm archive', 'Edit access'],
      ['pt-BR', 'País', 'Região', 'Revisar acesso', 'Verifique os campos', 'Cancelar', 'Revisar arquivamento', 'Confirmar arquivamento', 'Editar acesso'],
      ['ar', 'البلد', 'المنطقة', 'مراجعة الوصول', 'تحقّق من الحقول', 'إلغاء', 'مراجعة الأرشفة', 'تأكيد الأرشفة', 'تعديل الوصول'],
    ]) {
      const settings = origin + '/' + locale + admin.slice(3);
      for (const [width, height] of [[390, 844], [768, 1024], [1440, 900]]) {
        await page.setViewportSize({ width, height });
        await page.goto(settings);
        assert.equal(await page.locator('html').getAttribute('dir'), locale === 'ar' ? 'rtl' : 'ltr');
        await fit();
        await page.getByLabel(country).fill('BR');
        await Promise.all([
          page.waitForResponse(response => response.url() === settings && response.status() === 422),
          tapAndNavigate(button(review)),
        ]);
        await page.getByRole('alert').waitFor();
        assert.ok((await page.locator(':focus').innerText()).includes(error));
        assert.equal(await page.getByLabel(country).inputValue(), 'BR');
        await page.keyboard.press('Tab');
        assert.ok(await page.getByLabel(country).evaluate(input => document.activeElement === input));
        await fit();
        await page.getByLabel(region).fill('BR-SP');
        await Promise.all([page.waitForURL(settings + '/settings/*'), button(review).press('Enter')]);
        assert.equal(await page.locator(':focus').innerText(), review);
        const url = page.url();
        assert.ok((await page.getByRole('main').innerText()).includes(longName));
        assert.ok((await page.getByRole('table').innerText()).includes('BR-SP'));
        await fit();
        await Promise.all([page.waitForURL(target => target.href !== url), button(edit).tap()]);
        assert.equal(await page.getByLabel(region).inputValue(), 'BR-SP');
        await Promise.all([page.waitForURL(settings), page.getByRole('link', { name: cancel, exact: true }).tap()]);
        assert.equal(await page.getByLabel(country).inputValue(), 'US');
        assert.equal((await get(new URL(url).pathname, actor.cookie)).status, 404);
        await Promise.all([page.waitForURL(settings + '/settings/*'), button(archive).tap()]);
        assert.equal(await page.locator(':focus').innerText(), archive);
        assert.ok(await button(confirm).isVisible());
        await fit();
        const archiveUrl = page.url();
        await page.goBack();
        assert.equal(page.url(), settings);
        await page.goto(archiveUrl);
        await Promise.all([page.waitForURL(settings), button(cancel).press('Enter')]);
        assert.equal((await get(path, actor.cookie)).status, 200);
      }
    }
  }
  assert.equal((await owner.query("SELECT FROM audit_events WHERE action IN ('policy','archive')")).rowCount, 0);
});

function writers() {
  return [
    { iss: provider.issuer, sub: '11111111-1111-4111-8111-111111111111', display_name: 'New Writer', username: null },
    { iss: provider.issuer, sub: '302c98cb-d61f-45dd-9e8e-3b071acba39a', display_name: 'New Writer', username: 'new_writer' },
  ];
}

test('Partner Lookup searches exact names and handles without replicating accounts', async () => {
  origin = lookupOrigin;
  const { actor, admin, send } = await createPrivate();
  const matches = writers();
  const requests = [];
  provider.response.lookup = (req, res) => {
    requests.push([req.originalUrl, req.body]);
    res.json({ matches: req.body.query.startsWith('@') ? matches.slice(1) : matches, refine: false });
  };
  const path = admin + '/members';
  const search = query => send(path, { action: 'search', query });
  const result = await search('  new Writer  ');
  assert.equal(result.status, 200);
  assert.equal(result.headers.get('cache-control'), 'private, no-store');
  const html = await result.text();
  const { rows: [{ access_token }] } = await owner.query('SELECT access_token FROM partner_sessions WHERE principal_id=$1', [actor.id]);
  assert.deepEqual(requests, [['/api/v1/partner/accounts/search', { actor_access_token: access_token, query: 'new Writer' }]]);
  assert.ok(!html.includes(access_token) && !html.includes('synthetic-secret'));
  assert.match(html, /New Writer.*@new_writer/s);
  for (const { sub } of matches) assert.ok(html.includes(sub));
  const handle = await (await search('@NEW_writer')).text();
  assert.ok(handle.includes(matches[1].sub) && !handle.includes(matches[0].sub));
  assert.equal((await owner.query('SELECT FROM principals WHERE issuer=$1', [provider.issuer])).rowCount, 1);
});

async function searchChoices(send, admin) {
  provider.response.lookup = (_req, res) => res.json({ matches: writers(), refine: false });
  const html = await (await send(admin + '/members', { action: 'search', query: 'New Writer' })).text();
  const choices = [...html.matchAll(/name="choice" value="([a-f0-9-]{36})"/g)].map(match => match[1]);
  assert.equal(choices.length, 2);
  return choices;
}

async function privateDenial(response, status, ...subjects) {
  assert.equal(response.status, status);
  const html = await response.text();
  assert.doesNotMatch(html, /New Writer|New signs|new_writer|Site Grants|synthetic\.test|name="choice"/);
  for (const sub of subjects) assert.ok(!html.includes(sub));
}

test('Partner Lookup binds a single-use five-minute choice to one session, Collection and verified new subject', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  origin = lookupOrigin;
  const { admin, path, actor, send, cid } = await createPrivate();
  const members = admin + '/members';
  const [first, second] = writers();
  const [expired, choice] = await searchChoices(send, admin);
  const form = { action: 'select', choice, member: second.sub };
  const other = await createPrivate();
  const samePerson = await confirmed(actor.sub);
  await owner.query(`INSERT INTO collection_grants(collection_id, principal_id, level, grantor_id, origin)
    VALUES ($1,$2,5,$3,'manual'), ($4,$3,5,$2,'manual')`, [cid, other.actor.id, actor.id, other.cid]);
  for (const attempt of [
    () => send(members, { ...form, member: first.sub }),
    () => send(members, { ...form, iss: 'https://other.test' }),
    () => send(members, { ...form, csrf: 'invalid' }),
    () => send(other.admin + '/members', form),
    () => other.send(members, form),
    () => post(members, samePerson.cookie, { ...form, csrf: samePerson.csrf }),
  ]) {
    const response = await attempt();
    assert.ok([403, 422].includes(response.status));
    await privateDenial(response, response.status, first.sub, second.sub, actor.sub);
  }
  const references = () => owner.query('SELECT subject FROM principals WHERE issuer=$1 AND subject=ANY($2)', [provider.issuer, [first.sub, second.sub]]);
  assert.equal((await references()).rowCount, 0);
  await privateDenial(await propose(admin, actor, second.sub, 1), 422, second.sub);
  t.mock.timers.tick(299999);
  const selected = await send(members, form);
  assert.equal(selected.status, 303);
  assert.equal(location(selected), members + '?member=' + second.sub);
  await privateDenial(await send(members, form), 403, second.sub);
  t.mock.timers.tick(1);
  await privateDenial(await send(members, { ...form, choice: expired, member: first.sub }), 403, first.sub);
  assert.deepEqual((await references()).rows, [{ subject: second.sub }]);
  const person = await signIn(second.sub);
  const review = await reviewGrant(admin, actor, second.sub, 1);
  assert.ok(review.html.includes(second.sub) && !review.html.includes(first.sub));
  await privateDenial(await get(path, person.cookie), 404, actor.sub, person.sub);
  assert.equal((await review.send()).status, 303);
  assert.equal((await get(path, person.cookie)).status, 200);
  assert.deepEqual((await owner.query('SELECT action FROM audit_events WHERE collection_id=$1 ORDER BY revision', [cid])).rows,
    [{ action: 'create' }, { action: 'grant' }]);
});

test('Partner Lookup inspects only a selected known account using stored geography and separates read-only Site Grants', async () => {
  origin = lookupOrigin;
  const person = await signIn();
  const { actor, admin, cid, path } = await createPrivate();
  const members = admin + '/members';
  const detail = members + '?member=' + person.sub;
  const requests = [];
  const target = { iss: provider.issuer, sub: person.sub };
  const region = { site: 'synthetic.test', scope: 'region', country: 'US', region: 'US-CA', role: 'admin' };
  const grants = [{ site: '*', scope: 'global', role: 'add' },
    { site: 'synthetic.test', scope: 'country', country: 'US', role: 'edit' }, region];
  provider.response.lookup = (req, res) => {
    requests.push([req.originalUrl, req.body]);
    res.json({ ...target, site_grants: grants });
  };
  for (const url of [members, members + '?member=' + randomUUID(), detail + '&country=CA']) {
    await get(url, actor.cookie);
  }
  assert.deepEqual(requests, []);
  const html = await (await get(detail, actor.cookie)).text();
  const { rows: [{ access_token }] } = await owner.query('SELECT access_token FROM partner_sessions WHERE principal_id=$1', [actor.id]);
  assert.deepEqual(requests, [['/api/v1/partner/accounts/site-grants', { actor_access_token: access_token, ...target, country: 'US', region: 'US-CA' }]]);
  const section = html.split('>Site Grants</h3>')[1].split('</section>')[0];
  assert.match(section, /Add.*\*.*Global.*Edit.*synthetic\.test.*US.*Admin.*synthetic\.test.*US-CA/s);
  assert.ok(section.includes('href="' + provider.issuer + '/en/admin/grants"'));
  assert.doesNotMatch(section, /<form|<input|<button|unavailable/);
  assert.match(html, /Collection access.*None/s);
  provider.response.profile.site_grants = [region];
  await privateDenial(await get(path, person.cookie), 404, actor.sub, person.sub);
  grants.length = 0;
  await owner.query('UPDATE collections SET region=NULL WHERE id=$1', [cid]);
  const empty = await (await get(detail, actor.cookie)).text();
  assert.deepEqual(requests[1][1], { actor_access_token: access_token, ...target, country: 'US' });
  assert.match(empty, /No applicable Site Grants/);
  assert.doesNotMatch(empty, /US-CA|unavailable/);
  assert.equal((await owner.query('SELECT FROM collection_grants WHERE collection_id=$1', [cid])).rowCount, 1);
});

test('Partner Lookup distinguishes misses and errors while preserving the known-account fallback', async () => {
  origin = lookupOrigin;
  const known = await signIn();
  const { admin, actor, send, path: collectionPath } = await createPrivate();
  const path = admin + '/members';
  const search = query => send(path, { action: 'search', query });
  const detail = () => get(path + '?member=' + known.sub, actor.cookie);
  let calls = 0;
  provider.response.lookup = (_req, res) => {
    calls++;
    res.json({ matches: [], refine: false });
  };
  for (const query of [' ', 'x'.repeat(81), 'hidden@example.invalid', '@bad handle']) {
    const response = await search(query);
    assert.equal(response.status, 422);
    const html = await response.text();
    assert.match(html, /Check the name or Community Handle/);
    if (query === '@bad handle') assert.ok(html.includes('value="@bad handle"'));
    assert.doesNotMatch(html, /hidden@example|name="choice"/);
  }
  assert.equal(calls, 0);
  assert.match(await (await search('Unknown')).text(), /No matching Global Account/);
  for (const [status, error, message] of [
    [401, 'invalid_credentials', /Sign in again/], [403, 'forbidden', /Login denied/],
    [404, 'account_not_found', /Account not found/], [422, 'invalid_request', /Check the name or Community Handle/],
    [429, 'rate_limited', /17 seconds/], [503, 'unavailable', /Lookup is unavailable/],
  ]) {
    provider.response.lookup = (_req, res) => res.status(status).set('Retry-After', '17').json({ error });
    const response = await search('New Writer');
    assert.equal(response.status, status);
    if (status === 429) assert.equal(response.headers.get('retry-after'), '17');
    const html = await response.text();
    assert.match(html, message);
    if (status === 422) assert.ok(html.includes('value="New Writer"'));
    if (status === 401) assert.ok(html.includes('href="/auth/sign-in?returnTo=' + encodeURIComponent(collectionPath) + '"'));
    assert.doesNotMatch(html, /name="choice"|No matching Global Account/);
    assert.match(html, /Global Account UUID/);
    const fallback = await (await detail()).text();
    assert.match(fallback, status === 422 ? /Check the Collection geography/ : message);
    assert.doesNotMatch(fallback, /No applicable Site Grants/);
    assert.match(fallback, /Review grant/);
  }
  const review = await reviewGrant(admin, actor, known.sub, 2);
  assert.equal((await review.send()).status, 303);
});

test('Partner Lookup rejects malformed, foreign, excessive and unrelated results and prompts refinement at ten', async () => {
  origin = lookupOrigin;
  const known = await signIn();
  const { actor, send, admin } = await createPrivate();
  const path = admin + '/members';
  const search = () => send(path, { action: 'search', query: 'New Writer' });
  const [first, second] = writers();
  const ten = Array.from({ length: 10 }, () => ({ ...first, sub: randomUUID() })).sort((a, b) => a.sub.localeCompare(b.sub));
  for (const matches of [
    [{ ...first, iss: 'https://wrong.test' }], [{ ...first, sub: 'bad' }], [first, first],
    [second, { ...first, username: 'new_writer' }], [{ ...first, display_name: 'Private' }],
    [{ ...first, email: 'secret@example.invalid' }], [...ten, first],
  ]) {
    provider.response.lookup = (_req, res) => res.json({ matches, refine: false });
    const result = await search();
    assert.equal(result.status, 503);
    assert.doesNotMatch(await result.text(), /name="choice"|secret@example|@new_writer|No matching Global Account/);
  }
  const target = { iss: provider.issuer, sub: known.sub, site_grants: [globalAdmin] };
  for (const change of [
    { sub: first.sub }, { iss: 'https://wrong.test' }, { site_grants: null }, { email: 'secret@example.invalid' },
    ...[{ site: 'foreign.test' }, { role: 'operator' }, { id: 'secret' }, { scope: 'country', country: 'CA' },
      { scope: 'region', country: 'US', region: 'US-NY' }].map(fields => ({ site_grants: [{ ...globalAdmin, ...fields }] })),
  ]) {
    provider.response.lookup = (_req, res) => res.json({ ...target, ...change });
    const fallback = await (await get(path + '?member=' + known.sub, actor.cookie)).text();
    assert.match(fallback, /Lookup is unavailable.*Try again.*Review grant/s);
    assert.doesNotMatch(fallback, /No applicable Site Grants|synthetic\.test|secret@example|foreign\.test/);
  }
  assert.equal((await owner.query('SELECT FROM partner_choices')).rowCount, 0);
  provider.response.lookup = (_req, res) => res.json({ matches: ten, refine: true });
  const results = await (await search()).text();
  assert.equal(results.match(/name="choice"/g).length, 10);
  assert.match(results, /Search by Community Handle to narrow/);
});

test('Partner Lookup rechecks authority and unchanged policy after delayed successes and errors', async () => {
  origin = lookupOrigin;
  const person = await signIn();
  const { actor, send, admin, cid } = await createPrivate();
  const members = admin + '/members';
  const detail = members + '?member=' + person.sub;
  const search = () => send(members, { action: 'search', query: 'New Writer' });
  const [choice] = await searchChoices(send, admin);
  const select = () => send(members, { action: 'select', member: writers()[0].sub, choice });
  const delayed = async (start, change, status, error = false) => {
    const received = Promise.withResolvers();
    const release = Promise.withResolvers();
    provider.response.lookup = async (req, res) => {
      received.resolve();
      await release.promise;
      if (error) return res.status(404).json({ error: 'account_not_found' });
      return res.json(req.params.operation === 'search' ? { matches: writers(), refine: false }
        : { iss: provider.issuer, sub: person.sub, site_grants: [globalAdmin] });
    };
    const pending = start();
    try {
      await Promise.race([received.promise, pending.then(() => assert.fail('Expected a pending lookup'))]);
      await change();
    } finally {
      release.resolve();
    }
    const response = await pending;
    assert.equal(response.status, status);
    const html = await response.text();
    assert.doesNotMatch(html, /New Writer|new_writer|New signs|synthetic\.test|Account not found|name="choice"/);
    assert.ok(!html.includes(actor.sub) && !html.includes(person.sub));
  };
  const inspect = () => get(detail, actor.cookie);
  await delayed(inspect, () => owner.query("UPDATE collections SET region='US-NY' WHERE id=$1", [cid]), 409);
  await privateDenial(await select(), 403, actor.sub, person.sub);
  await delayed(search, () => owner.query('UPDATE collections SET policy_revision=2 WHERE id=$1', [cid]), 409);
  await owner.query('UPDATE collections SET require_site_grant=true WHERE id=$1', [cid]);
  provider.response.profile.site_grants = [globalAdmin];
  await delayed(inspect, () => { provider.response.profile.site_grants = []; }, 403, true);
  provider.response.lookup = () => assert.fail('Missing Site Admin must prevent lookup');
  await privateDenial(await search(), 403, actor.sub, person.sub);
  provider.response.profile.site_grants = [globalAdmin];
  await delayed(search, () => owner.query('DELETE FROM collection_grants WHERE collection_id=$1', [cid]), 404);
  await privateDenial(await select(), 404, actor.sub, person.sub);
  assert.equal((await owner.query('SELECT FROM principals WHERE subject=$1', [writers()[0].sub])).rowCount, 0);
  assert.equal((await owner.query('SELECT FROM partner_choices')).rowCount, 2);
});

test('Partner Lookup withholds results on authentication expiry and session closure', async () => {
  origin = lookupOrigin;
  const { actor, send, admin } = await createPrivate();
  const search = () => send(admin + '/members', { action: 'search', query: 'New Writer' });
  for (const [change, status] of [
    ["UPDATE partner_sessions SET recent_auth_time=now()-interval '901 seconds'", 303],
    ['UPDATE partner_session_status SET closing_at=now()', 401],
  ]) {
    provider.response.lookup = async (_req, res) => {
      await owner.query(change);
      res.json({ matches: writers(), refine: false });
    };
    const response = await search();
    assert.equal(response.status, status);
    if (status === 303) assert.equal(new URL(location(response)).searchParams.get('max_age'), '900');
    assert.doesNotMatch(await response.text(), /New Writer|new_writer|New signs|name="choice"/);
    await owner.query('UPDATE partner_sessions SET recent_auth_time=now() WHERE principal_id=$1', [actor.id]);
  }
  assert.equal((await owner.query('SELECT FROM partner_choices')).rowCount, 0);
});

test('Partner Lookup in Chromium keeps localized feedback, duplicate choices, focus and review with scripts off and on', async t => {
  origin = lookupOrigin;
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const longName = 'Writer'.repeat(13);
  const matches = writers().map(writer => ({ ...writer, display_name: longName }));
  const [first, second] = matches;
  const known = await signIn(first.sub);
  for (const javaScriptEnabled of [false, true]) {
    for (const [locale, label, invalid, empty, found, add, grants, back] of [
      ['en', 'Full name or Community Handle', 'Check the name', 'No matching Global Account', 'Matching accounts', 'Add person', 'No applicable Site Grants', 'Back to members'],
      ['pt-BR', 'Nome completo ou nome de usuário', 'Verifique o nome', 'Nenhuma conta global', 'Contas encontradas', 'Adicionar pessoa', 'Nenhuma permissão de site aplicável', 'Voltar aos membros'],
      ['ar', 'الاسم الكامل أو اسم المستخدم', 'تحقق من الاسم', 'لا يوجد حساب عالمي مطابق', 'الحسابات المطابقة', 'إضافة شخص', 'لا توجد صلاحيات موقع منطبقة', 'العودة إلى الأعضاء'],
    ]) {
      for (const [width, height] of [[390, 844], [768, 1024], [1440, 900]]) {
        visitor++;
        const { actor, admin } = await createPrivate();
        await applyGrant(admin, actor, known, 1);
        const members = origin + '/' + locale + admin.slice(3) + '/members';
        provider.response.lookup = (req, res) => {
          if (req.params.operation === 'search') return res.json({ matches: req.body.query === longName ? matches : [], refine: false });
          return res.json({ iss: provider.issuer, sub: req.body.sub, site_grants: [] });
        };
        const page = await browser.newPage({ javaScriptEnabled, hasTouch: true, ignoreHTTPSErrors: true, viewport: { width, height } });
        page.setDefaultTimeout(5000);
        await page.context().addCookies([{ name: '__Host-signpuddle', value: actor.cookie.split('=')[1], url: origin }]);
        await page.goto(members);
        assert.equal(await page.locator('html').getAttribute('dir'), locale === 'ar' ? 'rtl' : 'ltr');
        const fits = async () => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        const input = page.getByLabel(label, { exact: true });
        const search = async (query, feedback) => {
          await input.fill(query);
          await enterAndNavigate(input);
          await page.locator(':focus').filter({ hasText: feedback }).waitFor();
          assert.equal(page.url(), members);
          assert.equal(await input.inputValue(), query);
          await fits();
        };
        await search('@bad handle', invalid);
        await search('Missing', empty);
        await search(longName, found);
        await page.keyboard.press('Tab');
        const select = page.locator(':focus');
        assert.ok(await select.evaluate(button => button.form.innerText.includes('11111111-1111-4111-8111-111111111111')));
        await page.keyboard.press('Tab');
        assert.equal(await select.innerText(), add);
        assert.ok((await select.boundingBox()).height >= 44);
        await Promise.all([page.waitForURL(members + '?member=' + second.sub), page.keyboard.press('Enter')]);
        await page.getByRole('heading', { name: second.sub }).and(select).waitFor();
        assert.ok(await page.getByText(grants).isVisible());
        assert.equal(await page.locator('a[rel=noreferrer]').filter({ hasText: 'Login' }).getAttribute('href'), provider.issuer + '/' + locale + '/admin/grants');
        await fits();
        await page.locator('select[name=level]').selectOption('1');
        await Promise.all([page.waitForURL('**/admin/reviews/*'), page.locator('button[value=review]').tap()]);
        assert.ok((await page.locator('main').innerText()).includes(second.sub));
        await fits();
        await Promise.all([page.waitForURL(members + '?member=' + second.sub), page.locator('button[value=cancel]').tap()]);
        await page.getByRole('link', { name: back }).tap();
        await page.waitForURL(members + '#member-search');
        await fits();
        await page.close();
      }
    }
  }
});

test('Partner Lookup is off by default and never inspects an account on prefetch or a background request', async () => {
  let calls = 0;
  provider.response.lookup = (_req, res) => {
    calls++;
    res.status(503).json({ error: 'unavailable' });
  };
  const known = await signIn();
  const { actor, send, admin } = await createPrivate();
  const members = admin + '/members';
  const detail = members + '?member=' + known.sub;
  await privateDenial(await send(members, { action: 'search', query: 'New Writer' }), 422, actor.sub, known.sub);
  assert.equal((await owner.query('SELECT FROM partner_choices')).rowCount, 0);
  const fallback = await (await get(detail, actor.cookie)).text();
  assert.doesNotMatch(fallback, /Community Handle|name="choice"/);
  assert.match(fallback, /Details are unavailable.*Review grant/s);
  assert.equal(calls, 0);
  origin = lookupOrigin;
  for (const extra of [{ purpose: 'prefetch' }, { 'sec-fetch-dest': 'image' }, { 'sec-fetch-site': 'cross-site' }]) {
    await fetch(origin + detail, { headers: { ...headers(actor.cookie), ...extra } });
  }
  assert.equal(calls, 0);
  await get(detail, actor.cookie);
  assert.equal(calls, 1);
});

test('Partner Lookup rejects redirects, cacheable and malformed responses', async () => {
  origin = lookupOrigin;
  const { send, admin } = await createPrivate();
  const search = () => send(admin + '/members', { action: 'search', query: 'New Writer' });
  const body = { matches: writers(), refine: false };
  for (const reply of [
    res => res.status(307).set('location', provider.issuer + '/api/v1/partner/accounts/site-grants').json(body),
    res => res.set('cache-control', 'public').json(body),
    res => res.send(JSON.stringify(body)),
    res => res.json({ ...body, refine: true }),
    res => res.status(429).json({ error: 'rate_limited' }),
    res => res.status(403).json({ error: 'account_not_found' }),
  ]) {
    let calls = 0;
    provider.response.lookup = (_req, res) => {
      calls++;
      return calls > 1 ? res.json(body) : reply(res);
    };
    const result = await search();
    assert.equal(calls, 1);
    assert.equal(result.status, 503);
    assert.doesNotMatch(await result.text(), /new_writer|name="choice"|No matching Global Account/);
  }
});
