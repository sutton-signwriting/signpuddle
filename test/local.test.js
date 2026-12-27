import { clickAndNavigate, enterAndNavigate, tapAndNavigate } from '../support/navigation.js';
import { assignmentConfirmation } from '../support/reassignment.js';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { revisionForm, sample } from '../support/media.js';
import assert from 'node:assert/strict';
import { createApp } from '../dist/app.js';
import { promisify } from 'node:util';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { before, beforeEach, test } from 'node:test';
import { Client, Pool } from 'pg';
import { startDatabase } from '../support/service.js';
import express from 'express';
import { chromium } from 'playwright';
import { checkSessionLayout, grantCollectionAccess, grantWebAccess, grantConfirmation, httpsFixture, login, useAccount } from '../support/login.js';

let origin, listen;
let visitor = 0;
beforeEach(() => { visitor++; });
let owner, db, operatorUrl, webUrl;
const password = 'synthetic test passphrase';
const local = { AUTH_MODE: 'local', SIGNPUDDLE_ORIGIN: 'https://independent.test' };

before(async t => {
  t.after(() => owner?.end());
  t.after(() => db?.end());
  const database = await startDatabase(t);
  webUrl = database.webUrl;
  const ownerUrl = database.ownerUrl;
  execFileSync(process.execPath, ['dist/migrate.js'], { env: { DATABASE_URL: ownerUrl } });
  owner = new Client({ connectionString: ownerUrl });
  await owner.connect();
  db = new Pool({ connectionString: webUrl });
  listen = await httpsFixture(t);
  const app = express();
  origin = await listen('127.0.0.1', app);
  const root = await mkdtemp(join(tmpdir(), 'local-media-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  app.use(createApp(db, { ...local, SIGNPUDDLE_ORIGIN: origin, MEDIA_ROOT: root }));
  await grantCollectionAccess(owner);
  operatorUrl = ownerUrl.replace('postgres:synthetic-admin-password', 'accounts:synthetic-account-password');
  await owner.query(`
    CREATE ROLE accounts LOGIN PASSWORD 'synthetic-account-password';
    GRANT CONNECT ON DATABASE health_test TO accounts;
    GRANT SELECT ON local_installation TO accounts;
    GRANT SELECT (collection_id, principal_id, level) ON collection_grants TO accounts;
    GRANT INSERT (issuer, subject), SELECT (id) ON principals TO accounts;
    GRANT INSERT, SELECT (login, principal_id, revision, enabled), UPDATE (password_hash, enabled, revision) ON local_accounts TO accounts;
    GRANT DELETE, SELECT (principal_id) ON local_sessions TO accounts;
    GRANT INSERT (principal_id, revision, action) ON local_account_events TO accounts;
    GRANT SELECT ON local_accounts, local_installation, principals TO health_probe;
    GRANT SELECT, INSERT, DELETE, UPDATE (last_activity, recent_auth_time, authorization_revision) ON local_sessions TO health_probe;
  `);
});

test('local auth is explicit and unavailable on any Nexus host', () => {
  assert.doesNotThrow(() => createApp({}, local));
  for (const origin of ['https://signpuddle.org', 'https://test.signpuddle.org', 'https://www.signpuddle.org',
    'https://www.signpuddle.org.:444', 'http://offline.test', undefined]) {
    assert.throws(() => createApp({}, { ...local, SIGNPUDDLE_ORIGIN: origin }));
  }
  assert.throws(() => createApp({}, { AUTH_MODE: 'automatic' }));
  assert.throws(() => createApp({}, { SIGNPUDDLE_ORIGIN: local.SIGNPUDDLE_ORIGIN }));
});

function runAccount(args, input = '', url = operatorUrl) {
  const result = spawnSync(process.execPath, ['dist/account.js', ...args], {
    env: { ...local, DATABASE_URL: url }, input, encoding: 'utf8',
  });
  assert.ok(![password, input.trim()].some(secret => secret && (result.stdout + result.stderr).includes(secret)));
  return result;
}

const cli = (...args) => runAccount(...args).status;

test('only the operator can create accounts and normalized names are unique', () => {
  assert.equal(cli(['create', 'Straße'], password + '\n'), 0);
  assert.equal(cli(['create', ' ＳTRASSE '], password), 1);
  assert.equal(cli(['create', 'visitor', password]), 1);
  assert.equal(cli(['create', 'empty']), 1);
  assert.equal(cli(['create', 'visitor', '--operator'], password, webUrl), 1);
});

// Give each browser its own synthetic client address for the shared sign-in limit.
function localPage(browser, options = {}) {
  return browser.newPage({
    ignoreHTTPSErrors: true, javaScriptEnabled: false, locale: 'en', ...options,
    extraHTTPHeaders: { 'x-forwarded-for': '192.0.2.' + (++visitor) },
  });
}

const get = (path, cookie = '') => fetch(origin + path, { headers: { cookie }, redirect: 'manual' });
const post = (path, cookie, data, source = origin) => fetch(origin + path, {
  method: 'POST', redirect: 'manual', headers: { cookie, origin: source, 'x-forwarded-for': '192.0.2.' + visitor }, body: new URLSearchParams(data),
});
const token = html => /name="csrf" value="([\w-]+)"/.exec(html)[1];
const cookieFor = res => res.headers.getSetCookie().find(c => c.startsWith('__Host-signpuddle=')).split(';')[0];

async function signIn(name, secret = password) {
  const page = await get('/auth/sign-in?returnTo=/pt/');
  assert.equal(page.status, 200);
  const cookie = page.headers.get('set-cookie').split(';')[0];
  return post('/auth/sign-in', cookie, { csrf: token(await page.text()), username: name, password: secret, returnTo: '/pt/' });
}

test('local sign-in and logout use protected browser sessions without Login', async () => {
  assert.equal(cli(['create', 'Reader'], password), 0);
  const response = await signIn(' READER ');
  assert.equal(response.status, 303);
  assert.equal(response.headers.get('location'), '/pt/');
  const cookie = cookieFor(response);
  const header = response.headers.getSetCookie().find(c => c.startsWith(cookie));
  for (const attribute of ['Secure', 'HttpOnly', 'SameSite=Lax', 'Path=/']) assert.ok(header.includes(attribute));
  assert.doesNotMatch(header, /Max-Age|Expires|Domain/);
  const session = await get('/auth/session', cookie);
  assert.equal(session.status, 200);
  const html = await session.text();
  assert.doesNotMatch(html, /connect-signpuddle|\/account"/);
  const csrf = token(html);
  assert.equal((await post('/auth/sign-out', cookie, { csrf }, 'https://other.test')).status, 403);
  const logout = await post('/auth/sign-out', cookie, { csrf });
  assert.equal(logout.headers.get('location'), '/');
  assert.equal((await get('/auth/session', cookie)).status, 401);
  assert.equal((await get('/auth/callback')).status, 404);
  assert.equal((await post('/oidc/backchannel-logout', '', {})).status, 404);
});

async function session(cookie) {
  const page = await get('/auth/session', cookie);
  assert.equal(page.status, 200);
  const html = await page.text();
  return { csrf: token(html), id: /<bdi>([a-f0-9-]{36})<\/bdi>/.exec(html)[1] };
}

test('reset closes every session and preserves identity, disable prevents further use', async () => {
  assert.equal(cli(['create', 'Writer'], password), 0);
  const first = cookieFor(await signIn('Writer'));
  const second = cookieFor(await signIn('Writer'));
  const { id } = await session(first);
  const next = 'a different synthetic passphrase';
  assert.equal(cli(['reset', 'writer'], next, webUrl), 1);
  assert.equal(cli(['reset', 'writer'], next), 0);
  for (const cookie of [first, second]) assert.equal((await get('/auth/session', cookie)).status, 401);
  const wrong = await signIn('writer');
  assert.equal(wrong.status, 401);
  const rejection = html => html.replace(/name="(csrf|username)" value="[^"]*"/g, 'name="$1"');
  const message = rejection(await wrong.text());
  const cookie = cookieFor(await signIn('writer', next));
  assert.equal((await session(cookie)).id, id);
  assert.equal(cli(['disable', 'Writer'], '', webUrl), 1);
  assert.equal(cli(['disable', 'Writer']), 0);
  assert.equal((await get('/auth/session', cookie)).status, 401);
  for (const name of ['writer', 'absent']) {
    const denied = await signIn(name, next);
    assert.equal(denied.status, 401);
    assert.equal(rejection(await denied.text()), message);
  }
});

test('an offline operator confirms a password and administers a private Collection without JS', async t => {
  const outbound = t.mock.method(globalThis, 'fetch', async () => { throw Error('Offline'); });
  assert.equal(cli(['create', 'Guest'], password), 0);
  assert.equal(cli(['create', 'Admin', '--operator'], password), 0);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await localPage(browser);
  await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  page.setDefaultTimeout(3000);
  const click = (role, name) => clickAndNavigate(page.getByRole(role, { name, exact: true }));
  async function login(name) {
    await page.goto(origin + '/en/');
    await click('link', 'Sign in');
    await page.getByLabel('Username').fill(name);
    await page.getByLabel('Password').fill(password);
    await click('button', 'Sign in');
  }
  await login('Admin');
  await click('link', 'Create a Collection');
  await click('button', 'Confirm recent sign-in');
  await page.locator('header summary').click();
  await click('button', 'Português (Brasil)');
  await page.getByLabel('Senha').fill(password);
  await page.locator('header summary').click();
  const [change] = await Promise.all([
    page.waitForRequest(req => req.method() === 'POST'), click('button', 'English'),
  ]);
  const data = new URLSearchParams(change.postData());
  assert.equal(data.get('returnTo'), '/en/collections/new');
  assert.ok(!data.has('password') && !data.has('action'));
  assert.equal(await page.getByLabel('Password').inputValue(), '');
  await page.getByLabel('Password').fill(password);
  await click('button', 'Confirm recent sign-in');
  await page.getByLabel('Name').fill('Offline dictionary');
  await page.getByLabel('Sign language').fill('ASL');
  await page.getByLabel('Country').fill('US');
  await click('button', 'Create a Collection');
  const url = page.url();
  assert.match(url, /\/en\/collections\/[a-f0-9-]{36}$/);
  await click('link', 'Collection settings');
  await page.getByLabel('Name').fill('Private dictionary');
  await click('button', 'Save details');
  assert.match(await page.textContent('h1'), /Private dictionary/);
  await click('link', 'My session');
  await click('button', 'Sign out');
  await login('Guest');
  assert.equal((await page.goto(url)).status(), 404);
  assert.equal((await page.goto(url + '/admin')).status(), 404);
  assert.equal((await page.goto(origin + '/en/collections/new')).status(), 403);
  await page.goto(origin + '/auth/session?locale=en');
  await page.locator('main summary').click();
  await click('button', 'Confirm recent sign-in');
  await page.context().clearCookies();
  await page.locator('header summary').click();
  const [rejected] = await Promise.all([
    page.waitForResponse(response => response.request().method() === 'POST'), click('button', 'العربية'),
  ]);
  assert.equal(rejected.status(), 403);
  assert.equal(await page.locator('html').getAttribute('lang'), 'ar');
  assert.match(await page.getByRole('heading').innerText(), /تعذر إكمال الطلب/);
  assert.equal(outbound.mock.callCount(), 0);
});

test('sign-in validates browser binding, origin and local destinations, and shares throttling with confirmation', async () => {
  assert.equal((await get('/auth/sign-in?returnTo=//other.test')).status, 400);
  const start = await get('/auth/sign-in');
  assert.equal(start.headers.get('cache-control'), 'private, no-store');
  const cookie = start.headers.get('set-cookie').split(';')[0];
  const data = { username: 'unknown', password, csrf: token(await start.text()) };
  const path = '/auth/sign-in';
  assert.equal((await post(path, '', data)).status, 403);
  assert.equal((await post(path, cookie, data, 'https://other.test')).status, 403);
  assert.equal((await post(path, cookie, { ...data, csrf: 'bad' })).status, 403);
  assert.equal((await post(path, cookie, { ...data, returnTo: '//other.test' })).status, 400);
  for (let i = 0; i < 6; i++) assert.equal((await post(path, cookie, data)).status, 401);
  const limited = await post('/auth/step-up?locale=pt-BR', cookie, data);
  assert.equal(limited.status, 429);
  assert.match(await limited.text(), /Demasiados pedidos/);
});

test('password confirmation is session-bound, lasts 15 minutes and preserves both default deadlines', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 60000 });
  assert.equal(cli(['create', 'Clock', '--operator'], password), 0);
  const cookie = cookieFor(await signIn('clock'));
  const other = cookieFor(await signIn('clock'));
  const { csrf } = await session(cookie);
  const path = '/auth/step-up';
  const create = '/en/collections/new';
  const form = { csrf, password, returnTo: create };
  assert.equal((await post(path, other, form)).status, 403);
  assert.equal((await post(path, cookie, { ...form, returnTo: '//other.test' })).status, 400);
  assert.equal((await post(path, cookie, { ...form, password: 'wrong' })).status, 401);
  assert.doesNotMatch(await (await get(create, cookie)).text(), /name="country"/);
  assert.equal((await post(path, cookie, form)).headers.get('location'), create);
  t.mock.timers.tick(900000);
  assert.match(await (await get(create, cookie)).text(), /name="country"/);
  t.mock.timers.tick(1000);
  assert.doesNotMatch(await (await get(create, cookie)).text(), /name="country"/);
  assert.equal((await fetch(origin + '/auth/session', { headers: { cookie: other, purpose: 'prefetch' } })).status, 200);
  t.mock.timers.tick(7200000 - 901000);
  assert.equal((await get('/auth/session', other)).status, 401);
  for (let hour = 2; hour < 8; hour++) {
    assert.equal((await get('/auth/session', cookie)).status, 200);
    if (hour === 7) assert.equal((await post(path, cookie, form)).status, 303);
    t.mock.timers.tick(3600000);
  }
  assert.equal((await get('/auth/session', cookie)).status, 401);
  const expired = await post(path, cookie, form);
  assert.equal(expired.status, 401);
  assert.match(await expired.text(), /href="\/auth\/sign-in"/);
});

async function createCollection(cookie, fields) {
  const url = '/en/collections/new';
  const review = grantConfirmation(await (await get(url, cookie)).text());
  return post(url, cookie, { ...fields, review });
}

async function operator(name) {
  assert.equal(cli(['create', name, '--operator'], password), 0);
  const cookie = cookieFor(await signIn(name));
  const { csrf, id } = await session(cookie);
  assert.equal((await post('/auth/step-up', cookie, { password, csrf })).status, 303);
  return { cookie, csrf, id };
}

test('only explicit grants open private content, even for recovery and an identical OIDC subject', async () => {
  const creator = await operator('Creator');
  const recovery = await operator('Recovery');
  const created = await createCollection(creator.cookie, {
    csrf: creator.csrf, name: 'Private', language: 'ASL', country: 'US',
    kind: 'dictionary', icon: '📘', public_level: '0', registered_level: '0',
  });
  assert.equal(created.status, 303);
  const path = created.headers.get('location');
  assert.equal((await get(path, recovery.cookie)).status, 404);
  assert.equal((await post(path + '/recover', recovery.cookie, {
    csrf: recovery.csrf, review: grantConfirmation(await (await get(path + '/recover', recovery.cookie)).text()), action: 'recover',
  })).status, 303);
  assert.equal((await get(path, recovery.cookie)).status, 200);

  // Give a synthetic issuer the same subject as the local creator.
  const { rows: [localAccount] } = await owner.query('SELECT subject FROM principals WHERE id=$1', [creator.id]);
  const provider = await login(listen, '127.0.0.2');
  provider.response.claims = { sub: localAccount.subject };
  provider.response.profile = { sub: localAccount.subject };
  await grantWebAccess(owner);
  const app = express();
  const partner = await listen('127.0.0.3', app);
  app.use(createApp(db, {
    SIGNPUDDLE_ORIGIN: partner, OIDC_ISSUER: provider.issuer,
    OIDC_CLIENT_ID: 'synthetic', OIDC_CLIENT_SECRET: 'synthetic-secret',
  }));
  const manual = { redirect: 'manual' };
  provider.response.unavailable = true;
  assert.equal((await fetch(partner + '/auth/sign-in?mode=local', manual)).status, 503);
  assert.equal((await fetch(partner + '/auth/sign-in', { method: 'POST' })).status, 404);
  provider.response.unavailable = false;
  const start = await fetch(partner + '/auth/sign-in', manual);
  const authorize = await fetch(start.headers.get('location'), manual);
  const callback = await fetch(authorize.headers.get('location'), {
    ...manual, headers: { cookie: start.headers.get('set-cookie').split(';')[0] },
  });
  const cookie = cookieFor(callback);
  const headers = { cookie };
  const oidcSession = await fetch(partner + '/auth/session', { headers });
  assert.equal(oidcSession.status, 200);
  const account = /<bdi>([a-f0-9-]{36})<\/bdi>/.exec(await oidcSession.text())[1];
  assert.notEqual(account, creator.id);
  const members = path + '/admin/members?member=';
  const access = await (await get(members + recovery.id, creator.cookie)).text();
  assert.match(access, /Local account ID.*Explicit grant.*Admin/s);
  assert.ok(access.includes(creator.id) && access.includes(recovery.id));
  assert.doesNotMatch(access, /Global Account|Login|Site Grants|\/admin\/grants|Creator|Recovery/);
  assert.match(await (await get(members + account, creator.cookie)).text(), /No matching account/);
  for (const fields of [{ subject: localAccount.subject, level: '1' }, { account, level: '5' }]) {
    const denied = await post(path + '/admin', creator.cookie, {
      csrf: creator.csrf, action: 'grant', revision: '2', ...fields,
    });
    assert.equal(denied.status, 422);
    assert.doesNotMatch(await denied.text(), new RegExp([creator.id, recovery.id, localAccount.subject, account].join('|')));
    assert.match(await (await get(members + creator.id, creator.cookie)).text(), /Explicit grant.*Admin/s);
    assert.equal((await fetch(partner + path, { headers })).status, 404);
  }
  assert.equal((await get(path, cookie)).status, 404);
  assert.equal((await get(path, creator.cookie)).status, 200);
  assert.equal(cli(['reset', 'Creator'], 'synthetic replacement'), 0);
  assert.equal((await get(path, creator.cookie)).status, 404);
  assert.equal((await get(path, cookieFor(await signIn('Creator', 'synthetic replacement')))).status, 200);
});

test('a disabled admin cannot count as the last remaining Collection administrator', async () => {
  const creator = await operator('Maintainer');
  const backup = await operator('Deputy');
  const created = await createCollection(creator.cookie, {
    csrf: creator.csrf, name: 'Private', language: 'ASL', country: 'US',
    kind: 'dictionary', icon: '📘', public_level: '0', registered_level: '0',
  });
  const path = created.headers.get('location') + '/admin';
  const grant = async (member, level, revision) => {
    const proposed = await post(path + '/members', creator.cookie, {
      csrf: creator.csrf, action: 'review', member, level, revision,
    });
    if (proposed.status !== 303) return proposed;
    const url = proposed.headers.get('location');
    const html = await (await get(url, creator.cookie)).text();
    assert.ok(html.includes(member));
    if (level === '0') assert.doesNotMatch(html, /lose access/);
    assert.doesNotMatch(html, /Site Grants|Login/);
    const review = grantConfirmation(html);
    return post(url, creator.cookie, { csrf: creator.csrf, action: 'confirm', review });
  };
  await owner.query('UPDATE local_sessions SET recent_auth_time=NULL WHERE principal_id=$1', [creator.id]);
  const challenge = await post(path + '/members', creator.cookie, {
    csrf: creator.csrf, action: 'review', member: backup.id, level: 5, revision: 1,
  });
  assert.equal(challenge.status, 200);
  const prompt = await challenge.text();
  assert.ok(!prompt.includes(backup.id));
  const returnTo = /name="returnTo" value="([^"]+)"/.exec(prompt)[1];
  assert.ok(returnTo.startsWith(path + '/reviews/'));
  const resumed = await post('/auth/step-up', creator.cookie, { password, csrf: creator.csrf, returnTo });
  assert.equal(resumed.headers.get('location'), returnTo);
  const html = await (await get(returnTo, creator.cookie)).text();
  assert.match(html, /Explicit grant.*None.*Admin/s);
  assert.ok(html.includes(backup.id));
  assert.equal((await get(path, backup.cookie)).status, 404);
  assert.equal((await post(returnTo, creator.cookie, {
    csrf: creator.csrf, action: 'confirm', review: grantConfirmation(html),
  })).status, 303);
  assert.equal((await get(path, backup.cookie)).status, 200);
  assert.equal(cli(['disable', 'Deputy']), 0);
  const disabledAccess = await (await get(path + '/members?member=' + backup.id, creator.cookie)).text();
  assert.match(disabledAccess, /Disabled account.*Explicit grant.*Admin.*Collection access.*None/s);
  assert.doesNotMatch(disabledAccess, /Site Grants|Login/);
  assert.equal((await get(path + '/members', backup.cookie)).status, 401);
  assert.equal((await grant(creator.id, '0', '2')).status, 409);
  const replacement = await operator('Replacement');
  const collection = created.headers.get('location');
  const reviewRecovery = async () => grantConfirmation(await (await get(collection + '/recover', replacement.cookie)).text());
  const stale = await reviewRecovery();
  assert.equal((await grant(backup.id, '0', '2')).status, 303);
  const disabled = runAccount(['disable', 'Maintainer']);
  assert.equal(disabled.status, 0);
  assert.match(disabled.stderr, /recover/i);
  assert.equal((await get(path, creator.cookie)).status, 401);
  const recover = review => post(collection + '/recover', replacement.cookie, {
    csrf: replacement.csrf, action: 'recover', review,
  });
  assert.equal((await recover(stale)).status, 409);
  assert.equal((await get(collection, replacement.cookie)).status, 404);
  assert.equal((await recover(await reviewRecovery())).status, 303);
  assert.equal((await get(path, replacement.cookie)).status, 200);
  const { rows } = await owner.query(`SELECT g.principal_id, g.grantor_id, g.level, e.actor_id, e.revision
    FROM collection_grants g JOIN audit_events e USING (collection_id)
    WHERE g.collection_id=$1 AND g.origin='recover' AND e.action='recover'`, [collection.split('/').at(-1)]);
  assert.deepEqual(rows, [{ principal_id: replacement.id, grantor_id: replacement.id, level: 5,
    actor_id: replacement.id, revision: 4 }]);
});

test('the operator audit trail identifies sensitive changes without recording passwords or hashes', async () => {
  const { id } = await operator('Audited');
  assert.equal(cli(['reset', 'Audited'], 'replacement secret'), 0);
  assert.equal(cli(['disable', 'Audited']), 0);
  const { rows } = await owner.query(
    'SELECT * FROM local_account_events WHERE principal_id=$1 ORDER BY revision', [id]);
  assert.deepEqual(rows.map(row => [row.revision, row.action]), [
    [1, 'create-operator'], [2, 'reset'], [3, 'disable'],
  ]);
  for (const row of rows) {
    assert.equal(row.operator_name, 'accounts');
    assert.equal(row.result, 'applied');
    assert.ok(row.occurred_at && row.correlation_id);
    assert.doesNotMatch(JSON.stringify(row), /argon2|synthetic test passphrase|replacement secret/);
  }
});

test('waiting on a database lock cannot refresh a stale password confirmation', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 60000 });
  assert.equal(cli(['create', 'Delayed', '--operator'], password), 0);
  const cookie = cookieFor(await signIn('Delayed'));
  const { csrf } = await session(cookie);
  await owner.query('BEGIN');
  let pending;
  try {
    await owner.query('LOCK TABLE local_installation IN ACCESS EXCLUSIVE MODE');
    pending = post('/auth/step-up', cookie, { csrf, password });
    for (let attempt = 0; ; attempt++) {
      const blocked = await owner.query(`
        SELECT 1 FROM pg_locks WHERE relation='local_installation'::regclass AND NOT granted
      `);
      if (blocked.rowCount) break;
      assert.ok(attempt < 300, 'Expected a waiting confirmation');
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    t.mock.timers.tick(901000);
  } finally {
    await owner.query('ROLLBACK');
  }
  assert.equal((await pending).status, 401);
  assert.doesNotMatch(await (await get('/en/collections/new', cookie)).text(), /name="country"/);
});

test('a local writer can resume a private draft after logout and confirm deletion with a password', async () => {
  const creator = await operator('Draft owner');
  const created = await createCollection(creator.cookie, {
    csrf: creator.csrf, name: 'Writing', language: 'ASL', country: 'US',
    kind: 'dictionary', icon: '📘', public_level: '0', registered_level: '0',
  });
  const collection = created.headers.get('location');
  const path = collection + '/entries/new';
  const form = async cookie => {
    const html = await (await get(path, cookie)).text();
    return { csrf: token(html), binding: /name="binding" value="([\w-]+)"/.exec(html)[1] };
  };
  const fields = { sign: 'L520x520S10000490x490', terms: 'Local draft' };
  assert.equal((await post(path, creator.cookie, { ...await form(creator.cookie), action: 'save', ...fields })).status, 303);
  await post('/auth/sign-out', creator.cookie, { csrf: creator.csrf });
  const cookie = cookieFor(await signIn('Draft owner'));
  assert.match(await (await get(path, cookie)).text(), /Local draft/);
  const { binding, csrf } = await form(cookie);
  const published = await post(path, cookie, { binding, csrf, action: 'publish', ...fields });
  const entry = published.headers.get('location');
  assert.equal((await get(entry)).status, 404);
  assert.match(await (await get(entry, cookie)).text(), /Local draft/);
  const returnTo = entry + '/delete';
  const challenge = await post(returnTo, cookie, { csrf, action: 'confirm' });
  assert.match(await challenge.text(), /name="password"/);
  assert.equal((await post('/auth/step-up', cookie, { csrf, password, returnTo })).headers.get('location'), returnTo);
  const review = await get(returnTo, cookie);
  assert.equal(review.status, 200);
  assert.match(await (await get(entry, cookie)).text(), /Local draft/);
  const removed = await post(returnTo, cookie, { ...revisionForm(await review.text()), action: 'delete', confirm: 'yes' });
  assert.equal(removed.headers.get('location'), collection);
  assert.equal((await get(entry, cookie)).status, 404);
});

test('local attachment removal returns to the Entry after a password challenge', async () => {
  const creator = await operator('Photo editor');
  const created = await createCollection(creator.cookie, {
    csrf: creator.csrf, name: 'Photos', language: 'ASL', country: 'US',
    kind: 'dictionary', icon: '📘', public_level: '0', registered_level: '0',
  });
  const collection = created.headers.get('location');
  const { rows: [row] } = await owner.query(`INSERT INTO entries(collection_id, sign)
    VALUES($1, 'L520x520S10000490x490') RETURNING id`, [collection.split('/').at(-1)]);
  const entry = collection + '/entries/' + row.id;
  const cookie = cookieFor(await signIn('Photo editor'));
  const { csrf } = revisionForm(await (await get(entry, cookie)).text());
  const body = new FormData();
  body.set('csrf', csrf);
  body.set('revision', '1');
  body.set('file', new Blob([sample('png')], { type: 'image/png' }), 'photo.png');
  const saved = await fetch(origin + entry + '/media', { method: 'POST', redirect: 'manual', headers: { cookie, origin }, body });
  assert.equal(saved.status, 303);
  const html = await (await get(entry, cookie)).text();
  const remove = /action="([^"]+\/media\/[^"]+\/delete)"/.exec(html)[1];
  const fields = { csrf, revision: 2, confirm: 'yes' };
  const challenge = await post(remove, cookie, fields);
  assert.match(await challenge.text(), /name="password"/);
  const confirmed = await post('/auth/step-up', cookie, { csrf, password, returnTo: entry });
  assert.equal(confirmed.headers.get('location'), entry);
  assert.equal((await post(remove, cookie, fields)).headers.get('location'), entry);
  assert.doesNotMatch(await (await get(entry, cookie)).text(), /photo.png/);
});

test('a local admin can review, confirm and approve a private import without JS', async t => {
  const admin = await operator('Importer');
  const created = await createCollection(admin.cookie, {
    csrf: admin.csrf, name: 'Import example', language: 'ASL', country: 'US',
    kind: 'dictionary', icon: '📘', public_level: '0', registered_level: '0',
  });
  const path = created.headers.get('location');
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await localPage(browser);
  page.setDefaultTimeout(5000);
  await page.context().addCookies([{ name: '__Host-signpuddle', value: admin.cookie.split('=')[1], url: origin, secure: true }]);
  await page.goto(origin + path + '/admin');
  await clickAndNavigate(page.getByRole('link', { name: 'Import Entries' }));
  await page.getByLabel('File format').selectOption('json');
  await page.getByLabel('UTF-8').setInputFiles({
    name: 'batch.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ version: 1, encoding: 'FSW', collection: 'synthetic',
      entries: [{ sign: 'L520x520S10000490x490', terms: ['Orchid'] }] })),
  });
  await clickAndNavigate(page.getByRole('button', { name: 'Preview' }));
  const { importWorker } = await import('../dist/import-worker.js');
  const work = importWorker(db, local);
  await work();
  await clickAndNavigate(page.getByRole('link', { name: 'Check import status' }));
  await owner.query('UPDATE local_sessions SET recent_auth_time=NULL WHERE principal_id=$1', [admin.id]);
  const approve = () => clickAndNavigate(page.getByRole('button', { name: 'Approve import' }));
  await approve();
  await page.getByLabel('Password').fill(password);
  await clickAndNavigate(page.getByRole('button', { name: 'Confirm recent sign-in' }));
  await approve();
  await work();
  await clickAndNavigate(page.getByRole('link', { name: 'Check import status' }));
  assert.match(await page.textContent('main'), /Import complete/);
});

test('local sign-in carries a filtered page through the ordinary form without JavaScript', async t => {
  assert.equal(cli(['create', 'Browser'], password), 0);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await localPage(browser);
  page.setDefaultTimeout(3000);
  const path = '/ar/?country=BR&language=A+%26+B&page=2';
  await page.goto(origin + path + '&token=private');
  await clickAndNavigate(page.locator('a[href^="/auth/sign-in"]'));
  assert.equal(await page.locator('[name=returnTo]').inputValue(), path);
  await page.fill('[name=username]', 'Browser');
  await page.fill('[name=password]', password);
  await clickAndNavigate(page.locator('form button'));
  assert.equal(page.url(), origin + path);
  assert.equal(await page.locator('html').getAttribute('dir'), 'rtl');
  assert.ok(await page.locator('a[href="/auth/session?locale=ar"]').isVisible());
});

test('local sign-in checks route-specific keys both before and after form submission', async () => {
  const path = '/auth/sign-in';
  const returnTo = '/en/collections/00000000-0000-4000-8000-000000000001?country=BR';
  const start = await get(path);
  const cookie = start.headers.get('set-cookie').split(';')[0];
  for (const response of [
    await get(path + '?returnTo=' + encodeURIComponent(returnTo)),
    await post(path, cookie, { csrf: token(await start.text()), returnTo }),
  ]) {
    assert.equal(response.status, 400);
    assert.equal(response.headers.get('location'), null);
  }
});

test('an unprefixed local return uses the browser language at sign-in', async () => {
  assert.equal(cli(['create', 'LocaleReader'], password), 0);
  const page = await get('/auth/sign-in');
  const cookie = page.headers.get('set-cookie').split(';')[0];
  const html = await page.text();
  assert.match(html, /name="returnTo" value="\/"/);
  const result = await fetch(origin + '/auth/sign-in', {
    method: 'POST', redirect: 'manual', headers: { cookie, origin, 'accept-language': 'pt-BR' },
    body: new URLSearchParams({ csrf: token(html), username: 'LocaleReader', password, returnTo: '/?country=BR' }),
  });
  assert.equal(result.status, 303);
  assert.equal(result.headers.get('location'), '/pt-BR/?country=BR');
});

test('local sign-in restores a full Unicode search and its frequency focus without JavaScript', async t => {
  assert.equal(cli(['create', 'SearchReader'], password), 0);
  const { rows: [{ id }] } = await owner.query(`INSERT INTO collections
    (name,kind,icon,language,country,public_level,published)
    VALUES ('Search','dictionary','📘','Libras','BR',1,true) RETURNING id`);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await localPage(browser);
  page.setDefaultTimeout(3000);
  const results = '/en/collections/' + id + '/search?q=' + '%E6%9C%A8'.repeat(256) + '&mode=contains&page=2';
  const path = results.replace('page=2', 'page=3&frequency=group&returnPage=2&focus=sequence.S10011');
  await page.goto(origin + path + '&token=private');
  await clickAndNavigate(page.locator('a[href^="/auth/sign-in"]'));
  assert.equal(await page.locator('[name=returnTo]').inputValue(), path);
  await page.fill('[name=username]', 'SearchReader');
  await page.fill('[name=password]', password);
  const [signin] = await Promise.all([
    page.waitForResponse(response => response.request().method() === 'POST'), clickAndNavigate(page.locator('form button')),
  ]);
  assert.equal(signin.status(), 303);
  assert.equal(page.url(), origin + path);
  assert.equal(await page.getByRole('textbox', { name: 'Word', exact: true }).inputValue(), '木'.repeat(256));
  assert.equal(await page.getByLabel('Match').inputValue(), 'contains');
  await clickAndNavigate(page.getByRole('link', { name: 'Back to search results' }));
  assert.equal(page.url(), origin + results);
});

test('local sign-in restores a localized tool and rejects an Entry on Translate', async () => {
  assert.equal(cli(['create', 'ToolReader'], password), 0);
  const tools = '/pt-BR/collections/00000000-0000-4000-8000-000000000001/tools/';
  const source = '?entry=10000000-0000-4000-8000-000000000001';
  const returnTo = tools + 'columnmaker' + source;
  const path = '/auth/sign-in';
  const page = await get(path + '?returnTo=' + encodeURIComponent(returnTo));
  const cookie = page.headers.get('set-cookie').split(';')[0];
  const html = await page.text();
  assert.ok(html.includes('name="returnTo" value="' + returnTo + '"'));
  const form = { csrf: token(html), username: 'ToolReader', password, returnTo };
  const rejected = await post(path, cookie, { ...form, returnTo: tools + 'translate' + source });
  assert.equal(rejected.status, 400);
  assert.equal(rejected.headers.get('location'), null);
  const result = await post(path, cookie, form);
  assert.equal(result.status, 303);
  assert.equal(result.headers.get('location'), returnTo);
});

test('local confirmation checks the destination at the prompt and on password submission', async () => {
  assert.equal(cli(['create', 'Reviewer'], password), 0);
  const cookie = cookieFor(await signIn('Reviewer'));
  const { csrf } = await session(cookie);
  const path = '/auth/step-up';
  const root = '/pt-BR/collections/00000000-0000-4000-8000-000000000001';
  const job = root + '/imports/00000000-0000-4000-8000-000000000002';
  const prompt = await post(path, cookie, { csrf, returnTo: job.replace('pt-BR', 'pt-br') });
  assert.equal(prompt.status, 200);
  assert.ok((await prompt.text()).includes('name="returnTo" value="' + job + '"'));
  for (const returnTo of [root + '/imports', job + '?next=//example.org', job + '#fragment']) {
    for (const fields of [{ csrf, returnTo }, { csrf, returnTo, password }]) {
      const rejected = await post(path, cookie, fields);
      assert.equal(rejected.status, 400);
      assert.equal(rejected.headers.get('location'), null);
    }
  }
  const fallback = await post(path, cookie, { csrf });
  assert.match(await fallback.text(), /name="returnTo" value="\/auth\/session"/);
  assert.equal((await post(path, cookie, { csrf, password })).headers.get('location'), '/auth/session');
});

test('ordinary local sign-in restores drafts and refuses administration pages on GET and POST', async () => {
  const username = 'Draft reviewer';
  assert.equal(cli(['create', username], password), 0);
  const path = '/auth/sign-in';
  const drafts = '/ar/drafts';
  const link = /href="(\/auth\/sign-in\?returnTo=[^"]+)"/.exec(await (await get(drafts)).text())[1];
  const start = await get(link);
  const cookie = start.headers.get('set-cookie').split(';')[0];
  const html = await start.text();
  assert.ok(html.includes('name="returnTo" value="' + drafts + '"'));
  const form = { csrf: token(html), username, password };
  const root = '/ar/collections/00000000-0000-4000-8000-000000000001';
  for (const returnTo of ['/ar/collections/new', root + '/admin', root + '/recover', '/auth/session']) {
    for (const response of [await get(path + '?returnTo=' + encodeURIComponent(returnTo)),
      await post(path, cookie, { ...form, returnTo })]) {
      assert.equal(response.status, 400);
      assert.equal(response.headers.get('location'), null);
    }
  }
  const result = await post(path, cookie, { ...form, returnTo: drafts });
  assert.equal(result.headers.get('location'), drafts);
  assert.match(await (await get(drafts, cookieFor(result))).text(), /lang="ar" dir="rtl"/);
});

test('a failed local sign-in keeps a safe username and tool source for correction, never the password', async () => {
  const path = '/auth/sign-in';
  const source = '/pt-BR/collections/00000000-0000-4000-8000-000000000001/tools/signtext?entry=10000000-0000-4000-8000-000000000001';
  const start = await get(path + '?returnTo=' + encodeURIComponent(source));
  const binding = start.headers.get('set-cookie').split(';')[0];
  const username = 'A & B' + 'e\u0301'.repeat(65);
  assert.equal(cli(['create', username], password), 0);
  const data = { username, returnTo: source, password: 'wrong synthetic password', csrf: token(await start.text()) };
  const denied = await post(path, binding, data);
  assert.equal(denied.status, 401);
  assert.equal(denied.headers.get('set-cookie'), null);
  const html = await denied.text();
  assert.match(html, /Verifique o nome de usuário e a senha/);
  assert.ok(html.includes(username.replace('&', '&amp;')) && html.includes(source));
  assert.ok(!html.includes(data.password));
  const corrected = await post(path, binding, { ...data, csrf: token(html), password });
  assert.equal(corrected.headers.get('location'), source);
  assert.equal((await get(source, cookieFor(corrected))).status, 404);
});

test('local session controls support keyboard correction, confirmation and sign-out in Orbit', async t => {
  const username = 'Orbit reader';
  assert.equal(cli(['create', username], password), 0);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const outbound = t.mock.method(globalThis, 'fetch', async () => { throw Error('Offline'); });
  for (const javaScriptEnabled of [false, true]) {
    for (const [locale, signInLabel, sessionLabel, confirm, confirmed, logout, retry] of [
      ['en', 'Sign in', 'My session', 'Confirm recent sign-in', 'Recent sign-in confirmed.', 'Sign out', 'Check your password'],
      ['pt-BR', 'Entrar', 'Minha sessão', 'Confirmar início de sessão recente', 'Início de sessão confirmado.', 'Sair', 'Verifique sua senha'],
      ['ar', 'تسجيل الدخول', 'جلستي', 'تأكيد تسجيل الدخول الأخير', 'تم تأكيد تسجيل الدخول الأخير.', 'تسجيل الخروج', 'تحقق من كلمة المرور'],
    ]) {
      const page = await localPage(browser, { javaScriptEnabled, hasTouch: true });
      page.setDefaultTimeout(4000);
      const remote = [];
      await page.route('**/*', route => {
        if (new URL(route.request().url()).origin === origin) return route.continue();
        remote.push(route.request().url());
        return route.abort();
      });
      const button = name => page.getByRole('button', { name, exact: true });
      const secret = page.locator('input[type=password]');
      const sessionUrl = origin + '/auth/session?locale=' + locale;
      assert.equal((await page.goto(sessionUrl)).status(), 401);
      await checkSessionLayout(page, locale);
      await tapAndNavigate(page.getByRole('link', { name: signInLabel, exact: true }));
      await secret.waitFor();
      await checkSessionLayout(page, locale);
      await page.goBack();
      assert.equal(page.url(), sessionUrl);
      await enterAndNavigate(page.getByRole('link', { name: signInLabel, exact: true }));
      await page.locator('[name=username]').fill(username);
      await secret.fill(password);
      await enterAndNavigate(button(signInLabel));
      await page.setViewportSize({ width: 390, height: 844 });
      assert.ok(await page.locator('header').evaluate(async header => {
        await document.fonts.ready;
        const links = [...header.querySelectorAll(':scope > a, summary, nav > a')];
        return links.every(el => el.offsetHeight <= 48 && Math.abs(el.offsetTop - links[0].offsetTop) < 5)
          && document.documentElement.scrollWidth <= innerWidth;
      }), locale);
      await page.getByRole('link', { name: sessionLabel, exact: true }).tap();
      await page.waitForURL(sessionUrl);
      await checkSessionLayout(page, locale);
      assert.ok(await page.getByText('orbit reader', { exact: true }).isVisible());
      assert.equal(await button(confirm).count(), 0);
      assert.ok(await page.locator('main a[href="/' + locale + '/"]').isVisible());
      await page.locator('main summary').press('Enter');
      await enterAndNavigate(button(confirm));
      await secret.fill('wrong synthetic password');
      await enterAndNavigate(button(confirm));
      const alert = page.getByRole('alert');
      assert.ok((await alert.innerText()).includes(retry));
      assert.ok(await alert.evaluate(el => el === document.activeElement));
      assert.equal(await secret.inputValue(), '');
      await checkSessionLayout(page, locale);
      await page.keyboard.press('Tab');
      assert.ok(await secret.evaluate(el => el === document.activeElement));
      await secret.fill(password);
      await enterAndNavigate(button(confirm));
      assert.equal(page.url(), sessionUrl);
      assert.equal(await page.getByRole('status').innerText(), confirmed);
      await checkSessionLayout(page, locale);
      await button(logout).tap();
      await page.waitForURL(origin + '/' + locale + '/');
      assert.equal((await page.goto(sessionUrl)).status(), 401);
      assert.deepEqual(remote, []);
      await page.close();
    }
  }
  assert.equal(outbound.mock.callCount(), 0);
});

test('a local reader returns to the selected Saved Entry without moving visit bookmarks into the account', async t => {
  assert.equal(cli(['create', 'VisitReader'], password), 0);
  const { rows: [entry] } = await owner.query(`WITH book AS (
    INSERT INTO collections(name,kind,icon,language,country,public_level,published)
    VALUES ('Visit','dictionary','📘','Libras','BR',1,true) RETURNING id
  ) INSERT INTO entries(collection_id, sign, owner_id)
    SELECT id, 'M520x520S10000490x490', principal_id FROM book CROSS JOIN local_accounts WHERE login='visitreader'
    RETURNING collection_id, id`);
  const root = origin + '/en/collections/' + entry.collection_id;
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await localPage(browser);
  page.setDefaultTimeout(4000);
  await page.goto(root);
  await clickAndNavigate(page.getByRole('button', { name: 'Save for this visit' }));
  await clickAndNavigate(page.getByRole('link', { name: 'Saved', exact: true }));
  await clickAndNavigate(page.locator('.open'));
  await clickAndNavigate(page.locator('[rel=up]'));
  await clickAndNavigate(page.getByRole('link', { name: 'Sign in' }));
  await page.getByLabel('Username').fill('VisitReader');
  await page.getByLabel('Password').fill(password);
  await clickAndNavigate(page.getByRole('button', { name: 'Sign in' }));
  assert.equal(page.url(), root + '/entries/' + entry.id + '?from=browse&list=visit');
  assert.ok(await page.getByRole('link', { name: 'Edit Entry' }).isVisible());
  assert.equal(await page.getByRole('link', { name: 'Share Entry' }).getAttribute('href'),
    '/en/collections/' + entry.collection_id + '/entries/' + entry.id);
  await clickAndNavigate(page.locator('[rel=up]'));
  assert.equal(await page.locator('.lists [aria-current]').innerText(), 'Saved for this visit');
  assert.equal(await page.locator('.cards li').count(), 1);
  await clickAndNavigate(page.getByRole('link', { name: 'Saved', exact: true }));
  assert.match(await page.getByRole('status').innerText(), /No saved Entries/);
  await page.goto(root);
  await clickAndNavigate(page.getByRole('button', { name: 'Save to account' }));
  await clickAndNavigate(page.getByRole('link', { name: 'Saved', exact: true }));
  await clickAndNavigate(page.getByRole('button', { name: 'Remove from account' }));
  assert.match(await page.locator('main').innerText(), /No saved Entries/);
  await owner.query(`INSERT INTO collection_grants(collection_id,principal_id,level,grantor_id,origin)
    SELECT collection_id,owner_id,1,owner_id,'synthetic' FROM entries WHERE id=$1`, [entry.id]);
  await owner.query('UPDATE collections SET public_level=0 WHERE id=$1', [entry.collection_id]);
  assert.equal((await page.goto(root + '/entries/' + entry.id)).status(), 200);
  for (const path of ['?list=visit', '/search?type=symbol&q=100&list=visit', '/entries/' + entry.id + '?from=browse&list=visit']) {
    assert.equal((await page.goto(root + path)).status(), 404);
    assert.ok(!(await page.content()).includes(entry.id));
  }
  await owner.query('UPDATE collections SET public_level=1 WHERE id=$1', [entry.collection_id]);
  await page.context().clearCookies({ name: '__Host-signpuddle' });
  await page.goto(root + '?list=saved');
  assert.ok(await page.getByRole('button', { name: 'Remove from this visit' }).isVisible());
});

async function localAssignmentCollection({ cookie, csrf, id }, count) {
  const created = await createCollection(cookie, {
    csrf, name: 'Offline', language: 'ASL', country: 'US',
    kind: 'dictionary', icon: '📘', public_level: '1', registered_level: '1',
  });
  assert.equal(created.status, 303);
  const root = created.headers.get('location');
  const cid = root.split('/').at(-1);
  const { rows: [entry] } = await owner.query(`INSERT INTO entries(collection_id,owner_id,sign)
    SELECT $1,$2,'L520x520S10000490x490' FROM generate_series(1,$3::integer) RETURNING id`, [cid, id, count]);
  return { root, cid, entry };
}

test('local reassignment checks the recipient is still enabled at confirmation', async () => {
  const { id, cookie, csrf } = await operator('Local manager');
  const first = await operator('Former recipient');
  const second = await operator('Next recipient');
  const { root, entry } = await localAssignmentCollection({ cookie, csrf, id }, 1);
  const path = root + '/entries/' + entry.id + '/reassign';
  const review = async account => {
    const response = await post(path, cookie, { csrf, account, action: 'review' });
    assert.equal(response.status, 200);
    return assignmentConfirmation(await response.text(), account);
  };
  const stale = await review(first.id);
  // Stop the CLI between disabling the recipient and closing their session.
  await owner.query('BEGIN');
  let disable, pending;
  try {
    await owner.query('SELECT FROM local_sessions WHERE principal_id=$1 FOR UPDATE', [first.id]);
    disable = promisify(execFile)(process.execPath, ['dist/account.js', 'disable', 'Former recipient'],
      { env: { ...local, DATABASE_URL: operatorUrl } });
    for (let waits = 1; waits <= 2; waits++) {
      for (let attempt = 0; ; attempt++) {
        const blocked = await owner.query('SELECT FROM pg_locks WHERE NOT granted');
        if (blocked.rowCount >= waits) break;
        assert.ok(attempt < 200, 'Expected a waiting account change or reassignment');
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      if (waits === 1) pending = post(path, cookie, stale);
    }
  } finally {
    await owner.query('ROLLBACK');
    await disable;
  }
  assert.equal((await pending).status, 409);
  assert.equal((await owner.query('SELECT owner_id FROM entries WHERE id=$1', [entry.id])).rows[0].owner_id, id);
  const assignments = async () => (await owner.query(`SELECT new_policy->>'owner_id' AS recipient FROM audit_events
    WHERE action='entry-reassign' AND new_policy->>'entry_id'=$1`, [entry.id])).rows;
  assert.deepEqual(await assignments(), []);
  assert.equal((await post(path, cookie, await review(second.id))).status, 303);
  assert.deepEqual(await assignments(), [{ recipient: second.id }]);
  assert.equal((await get(root + '/entries/' + entry.id + '/edit', second.cookie)).status, 200);
});

test('local contributor reassignment requires review again after password confirmation', async () => {
  const manager = await operator('Offline administrator');
  const recipient = await operator('Offline recipient');
  const { id, cookie, csrf } = manager;
  const { root, cid } = await localAssignmentCollection(manager, 2);
  const path = root + '/reassign';
  const review = async () => {
    const response = await post(path, cookie, { csrf, contributor: id, account: recipient.id, action: 'review' });
    assert.equal(response.status, 200);
    return assignmentConfirmation(await response.text(), recipient.id, id);
  };
  const stale = await review();
  await owner.query('UPDATE local_sessions SET recent_auth_time=NULL WHERE principal_id=$1', [id]);
  const prompt = await post(path, cookie, stale);
  assert.equal(prompt.status, 200);
  assert.ok((await prompt.text()).includes('name="returnTo" value="' + path + '"'));
  const invalid = await post('/auth/step-up', cookie, { csrf, returnTo: path + '?account=hidden', password });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.headers.get('location'), null);
  const step = await post('/auth/step-up', cookie, { csrf, returnTo: path, password });
  assert.equal(step.status, 303);
  assert.equal(step.headers.get('location'), path);
  assert.equal((await post(path, cookie, stale)).status, 409);
  const owners = async () => (await owner.query('SELECT owner_id FROM entries WHERE collection_id=$1', [cid])).rows;
  const audits = async () => (await owner.query("SELECT FROM audit_events WHERE collection_id=$1 AND action='entry-reassign'", [cid])).rowCount;
  assert.deepEqual(await owners(), [{ owner_id: id }, { owner_id: id }]);
  assert.equal(await audits(), 0);
  assert.equal((await post(path, cookie, await review())).status, 303);
  assert.deepEqual(await owners(), [{ owner_id: recipient.id }, { owner_id: recipient.id }]);
  assert.equal(await audits(), 2);
});

test('local password renewal restores creation fields and the selected recovery without granting access', async () => {
  const creator = await operator('Local gardener');
  const deputy = await operator('Local deputy');
  const create = '/pt-BR/collections/new';
  const review = async (url, actor) => grantConfirmation(await (await get(url, actor.cookie)).text());
  async function renew(url, actor, fields) {
    const { cookie, csrf, id } = actor;
    const form = { csrf, review: await review(url, actor), ...fields };
    await owner.query('UPDATE local_sessions SET recent_auth_time=NULL WHERE principal_id=$1', [id]);
    const prompt = await post(url, cookie, form);
    assert.equal(prompt.status, 200);
    const html = await prompt.text();
    assert.ok(html.includes('value="' + url + '"'));
    assert.doesNotMatch(html, /Private orchard|BR-SP/);
    const confirmed = await post('/auth/step-up', cookie, { csrf, password, returnTo: url });
    assert.equal(confirmed.headers.get('location'), url);
    const stale = await post(url, cookie, form);
    assert.equal(stale.status, 409);
    if (fields.action === 'recover') assert.doesNotMatch(await stale.text(), /Private orchard|BR-SP|Libras/);
    const current = await review(url, actor);
    return () => post(url, cookie, { ...form, review: current });
  }
  const submit = await renew(create, creator, {
    name: 'Private orchard', country: 'BR', region: 'BR-SP', language: 'Libras',
    kind: 'literature', icon: '📚', public_level: '0', registered_level: '0',
  });
  assert.doesNotMatch(await (await get(create, deputy.cookie)).text(), /Private orchard|BR-SP/);
  assert.match(await (await get(create, creator.cookie)).text(), /Private orchard.*BR-SP/s);
  const saved = await submit();
  assert.equal(saved.status, 303);
  const path = saved.headers.get('location');
  const cid = path.split('/').at(-1);
  const selected = await get(create + '?recover=' + cid, deputy.cookie);
  assert.equal(selected.headers.get('location'), path + '/recover');
  const confirm = await renew(path + '/recover', deputy, { action: 'recover' });
  assert.doesNotMatch(await (await get(path + '/recover', deputy.cookie)).text(), /Private orchard|BR-SP|Libras/);
  assert.equal((await get(path, deputy.cookie)).status, 404);
  const grants = async () => (await owner.query(`
    SELECT g.principal_id, g.level, g.origin, e.actor_id, e.action, e.revision
    FROM collection_grants g JOIN audit_events e ON e.collection_id=g.collection_id AND e.actor_id=g.principal_id
    WHERE g.collection_id=$1 ORDER BY e.revision`, [cid])).rows;
  const initial = { principal_id: creator.id, level: 5, origin: 'creation', actor_id: creator.id, action: 'create', revision: 1 };
  assert.deepEqual(await grants(), [initial]);
  assert.equal((await confirm()).headers.get('location'), path);
  assert.match(await (await get(path, deputy.cookie)).text(), /Private orchard/);
  assert.deepEqual(await grants(), [initial, {
    principal_id: deputy.id, level: 5, origin: 'recover', actor_id: deputy.id, action: 'recover', revision: 2,
  }]);
});

test('local password renewal returns to the same access review and rejects a prior confirmation', async () => {
  const { cookie, csrf, id } = await operator('Maple');
  const created = await createCollection(cookie, {
    csrf, name: 'Maple leaves', language: 'ASL', country: 'US',
    kind: 'dictionary', icon: '📘', public_level: '0', registered_level: '0',
  });
  const path = created.headers.get('location');
  const proposal = await post(path + '/admin', cookie, {
    action: 'policy', csrf, revision: '1', country: 'CA', region: 'CA-ON', public_level: '1', registered_level: '2',
  });
  const url = proposal.headers.get('location');
  const review = async () => grantConfirmation(await (await get(url, cookie)).text());
  const confirm = token => post(url, cookie, { csrf, action: 'confirm', review: token });
  const prior = await review();
  await owner.query('UPDATE local_sessions SET recent_auth_time=NULL WHERE principal_id=$1', [id]);
  const prompt = await confirm(prior);
  assert.ok((await prompt.text()).includes(url));
  const renewed = await post('/auth/step-up', cookie, { password, csrf, returnTo: url });
  assert.equal(renewed.headers.get('location'), url);
  assert.equal((await confirm(prior)).status, 409);
  assert.equal((await get(path)).status, 404);
  assert.equal((await confirm(await review())).status, 303);
  assert.match(await (await get(path)).text(), /Ontario/);
});

test('local import approval needs a new review after password confirmation', async () => {
  const { cookie, csrf, id } = await operator('Batch reviewer');
  const created = await createCollection(cookie, {
    csrf, name: 'Local imports', language: 'ASL', country: 'US',
    kind: 'dictionary', icon: '📘', public_level: '0', registered_level: '0',
  });
  assert.equal(created.status, 303);
  const collection = created.headers.get('location');
  const path = collection + '/imports';
  const fields = async url => {
    const html = await (await get(url, cookie)).text();
    return Object.fromEntries([...html.matchAll(/name="(\w+)" value="([^"]*)"/g)].map(m => [m[1], m[2]]));
  };
  const body = new FormData();
  for (const [key, value] of Object.entries({ ...await fields(path), mode: 'create', encoding: 'FSW', format: 'json' })) {
    body.set(key, value);
  }
  body.set('file', new Blob([JSON.stringify({
    version: 1, encoding: 'FSW', collection: collection.split('/').at(-1),
    entries: [{ sign: 'L520x520S10000490x490', terms: ['Orchid'] }],
  })]), 'entries.json');
  const upload = await fetch(origin + path, { method: 'POST', headers: { cookie, origin }, body });
  assert.equal(upload.status, 202);
  const job = upload.headers.get('location');
  const { importWorker } = await import('../dist/import-worker.js');
  const work = importWorker(db, local);
  await work();
  const old = await fields(job);
  await owner.query('UPDATE local_sessions SET recent_auth_time=NULL WHERE principal_id=$1', [id]);
  const prompt = await post(job, cookie, old);
  assert.match(await prompt.text(), /Enter your local password/);
  const renewed = await post('/auth/step-up', cookie, { password, csrf, returnTo: job });
  assert.equal(renewed.headers.get('location'), job);
  assert.equal((await post(job, cookie, old)).status, 409);
  await work();
  assert.doesNotMatch(await (await get(collection, cookie)).text(), /Orchid/);
  assert.equal((await post(job, cookie, await fields(job))).status, 303);
  await work();
  assert.match(await (await get(job, cookie)).text(), /Entries applied 1/);
  assert.match(await (await get(collection, cookie)).text(), /Orchid/);
});

test('browser Back rechecks an overlapping Saved search with the new local account', async t => {
  const first = await operator('Search first');
  const second = await operator('Search second');
  const { root, cid } = await localAssignmentCollection(first, 2);
  const { rows: [previous, shared] } = await owner.query('SELECT id FROM entries WHERE collection_id=$1 ORDER BY id', [cid]);
  await owner.query('INSERT INTO saved_entries VALUES ($1,$3),($1,$4),($2,$4)', [first.id, second.id, previous.id, shared.id]);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const javaScriptEnabled of [false, true]) {
    const page = await localPage(browser, { javaScriptEnabled });
    page.setDefaultTimeout(4000);
    await useAccount(page, first.cookie, origin);
    const path = root + '/search?type=symbol&q=100&list=saved&frequency=base&returnPage=1' +
      '&returnSelected=' + previous.id + '&returnHit=sign-1&focus=spatial.S100';
    await page.goto(origin + path);
    assert.match(await page.locator('main').innerText(), /Entries \(2\)/);
    const open = page.locator('#open-' + shared.id);
    await clickAndNavigate(open);
    await useAccount(page, second.cookie, origin);
    await page.goBack();
    assert.match(await page.locator('main').innerText(), /Entries \(1\)/);
    assert.ok(!(await page.content()).includes(previous.id));
    assert.ok(!page.url().includes(previous.id));
    await clickAndNavigate(open);
    assert.equal(await page.locator('[rel=bookmark]').getAttribute('href'), root + '/entries/' + shared.id);
    assert.ok(!(await page.content()).includes(previous.id));
    assert.ok(!page.url().includes(previous.id));
    await page.context().close();
  }
});
