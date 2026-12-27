import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { before, test } from 'node:test';
import express from 'express';
import { Client, Pool } from 'pg';
import { clickAndNavigate } from '../support/navigation.js';
import { startDatabase } from '../support/service.js';
import { checkSessionLayout, httpsFixture, login, grantWebAccess } from '../support/login.js';
import { createApp } from '../dist/app.js';

const renewal = { OIDC_ALLOW_RENEWAL: 'true', PARTNER_TOKEN_KEY: randomBytes(32).toString('base64url') };
let partner, origin, otherOrigin, primary, second, owner, db;
const collection = '/ar/collections/00000000-0000-4000-8000-000000000001';
const get = (path, cookie = '') => fetch(origin + path, { headers: { cookie }, redirect: 'manual' });
const location = response => response.headers.get('location');

before(async t => {
  t.after(() => owner?.end());
  t.after(() => db?.end());
  const { ownerUrl, webUrl } = await startDatabase(t);
  execFileSync(process.execPath, ['dist/migrate.js'], { env: { DATABASE_URL: ownerUrl } });
  owner = new Client({ connectionString: ownerUrl });
  await owner.connect();
  await owner.query(await readFile('db/demo.sql', 'utf8'));
  await grantWebAccess(owner);
  db = new Pool({ connectionString: webUrl });
  const listen = await httpsFixture(t);
  primary = await login(listen, '127.0.0.2');
  second = await login(listen, '127.0.0.3');
  partner = async (provider, options = {}) => {
    const app = express();
    const base = await listen('127.0.0.1', app);
    if (options.SIGNPUDDLE_ORIGIN) app.use((req, _res, next) => {
      req.headers.host = new URL(options.SIGNPUDDLE_ORIGIN).host;
      next();
    });
    app.use(createApp(db, {
      SIGNPUDDLE_ORIGIN: base, OIDC_ISSUER: provider.issuer, OIDC_SITE: 'synthetic.test',
      OIDC_CLIENT_ID: 'synthetic', OIDC_CLIENT_SECRET: 'synthetic-secret', ...options,
    }));
    return base;
  };
  origin = await partner(primary);
  otherOrigin = await partner(second);
});

test('sign in from a localized Collection uses the registered Login client and a private browser binding', async () => {
  const page = await get(collection);
  assert.match(await page.text(), /href="\/auth\/sign-in\?returnTo=/);
  const start = await get('/auth/sign-in?returnTo=' + encodeURIComponent(collection));
  assert.equal(start.status, 303);
  assert.match(start.headers.get('cache-control'), /no-store/);
  assert.match(start.headers.get('set-cookie'), /^__Host-.*Path=\/; .*HttpOnly; Secure; SameSite=Lax/);
  const url = new URL(location(start));
  assert.equal(url.origin + url.pathname, primary.metadata.authorization_endpoint);
  const params = Object.fromEntries(url.searchParams);
  assert.equal(params.client_id, 'synthetic');
  assert.equal(params.redirect_uri, origin + '/auth/callback');
  assert.equal(params.response_type, 'code');
  assert.equal(params.scope, 'openid profile remember_session');
  assert.equal(params.prompt, undefined);
  assert.equal(params.ui_locales, 'ar');
  assert.equal(params.code_challenge_method, 'S256');
  assert.match(params.code_challenge, /^[\w-]{43}$/);
  assert.ok(params.state.length >= 32 && params.nonce.length >= 32);
  assert.doesNotMatch(url.href, /secret|verifier|returnTo/);
});

test('sign-in preserves a full-length Unicode word search and its page', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ ignoreHTTPSErrors: true, javaScriptEnabled: false });
  page.setDefaultTimeout(3000);
  const query = new URLSearchParams({ q: '木'.repeat(256), mode: 'contains', spoken: 'pt', topic: '花'.repeat(100), sort: 'desc', page: '2', layout: 'columns' });
  const url = origin + collection + '/search?' + query;
  await page.goto(url);
  await clickAndNavigate(page.getByRole('link', { name: 'تسجيل الدخول' }));
  assert.equal(page.url(), url);
  assert.equal(await page.locator('input[name=q]:visible').inputValue(), '木'.repeat(256));
});

test('a browser without JavaScript returns to its Collection and Login locale applies on unprefixed visits', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ ignoreHTTPSErrors: true, javaScriptEnabled: false, locale: 'en' });
  page.setDefaultTimeout(3000);
  await page.goto(origin + collection);
  await clickAndNavigate(page.getByRole('link', { name: 'تسجيل الدخول' }));
  assert.equal(page.url(), origin + collection);
  assert.equal(await page.locator('html').getAttribute('lang'), 'ar');
  assert.match(await page.locator('article').innerText(), /Jardim/);
  const cookies = await page.context().cookies(origin);
  assert.deepEqual(cookies.map(c => c.name).sort(), ['__Host-signpuddle', '__Host-signpuddle-visit']);
  const session = cookies.find(c => c.name === '__Host-signpuddle');
  assert.ok(session.name.startsWith('__Host-') && session.secure && session.httpOnly);
  assert.equal(session.sameSite, 'Lax');
  assert.equal(session.path, '/');
  assert.equal(session.expires, -1);
  assert.match(session.value, /^[\w-]{43}$/);
  await page.goto(origin + '/');
  assert.equal(page.url(), origin + '/pt-BR/');
  await clickAndNavigate(page.getByRole('link', { name: 'Minha sessão' }));
  assert.equal(page.url(), origin + '/auth/session?locale=pt-BR');
  await page.locator('header summary').click();
  await clickAndNavigate(page.getByRole('link', { name: 'العربية' }));
  assert.equal(await page.locator('html').getAttribute('dir'), 'rtl');
  await page.locator('header summary').click();
  await clickAndNavigate(page.getByRole('link', { name: 'Português (Brasil)' }));
  const main = page.getByRole('main');
  assert.doesNotMatch(await main.innerText(), /[a-f0-9-]{36}/);
  assert.ok(await main.getByText('Sua sessão no SignPuddle está ativa.').isVisible());
  assert.ok(await main.getByRole('link', { name: 'Voltar às coleções' }).isVisible());
  await main.getByText('Detalhes técnicos').click();
  assert.match(await main.innerText(), /[a-f0-9-]{36}/);
  await clickAndNavigate(page.getByRole('button', { name: 'Confirmar início de sessão recente' }));
  await page.getByText('Início de sessão confirmado.').waitFor();
  const logout = page.waitForRequest(request => request.url().startsWith(primary.metadata.end_session_endpoint));
  await page.getByRole('button', { name: 'Sair' }).click();
  assert.equal(new URL((await logout).url()).searchParams.get('ui_locales'), 'pt-BR');
  await page.waitForURL(origin + '/pt-BR/');
  assert.deepEqual((await page.context().cookies(origin)).map(c => c.name), ['__Host-signpuddle-visit']);
  assert.ok(await page.getByRole('link', { name: 'Entrar' }).isVisible());
});

async function authorize(base = origin, change = () => {}, previous = '', ip = '192.0.2.1') {
  const start = await fetch(base + '/auth/sign-in', { headers: { cookie: previous, 'x-forwarded-for': ip }, redirect: 'manual' });
  assert.equal(start.status, 303);
  return follow(start, previous, change);
}

async function follow(start, previous, change = () => {}) {
  const url = new URL(location(start));
  change(url.searchParams);
  const redirect = await fetch(url, { redirect: 'manual' });
  const callback = new URL(location(redirect));
  const cookie = start.headers.get('set-cookie').split(';')[0] + '; ' + previous;
  return {
    callback, cookie,
    finish: (binding = cookie) => fetch(callback, { headers: { cookie: binding }, redirect: 'manual' }),
  };
}

async function changeReturn(flow, path) {
  const changed = await owner.query(
    "UPDATE auth_transactions SET return_path=$1 WHERE state_digest=sha256(convert_to($2, 'UTF8'))",
    [path, flow.callback.searchParams.get('state')]);
  assert.equal(changed.rowCount, 1);
}

function sessionCookie(result) {
  const value = result.headers.getSetCookie().find(item => item.startsWith('__Host-signpuddle='));
  return value?.split(';')[0];
}

test('only validated Login responses can create a session', async () => {
  const now = Math.floor(Date.now() / 1000);
  for (const invalid of [
    { claims: { iss: second.issuer } }, { claims: { aud: 'wrong' } }, { claims: { nonce: 'wrong' } },
    { signer: second.signer }, { alg: 'RS512' }, { profile: { sub: 'other' } },
    { claims: { auth_time: now + 100 } }, { claims: { auth_time: now - 28800 } },
    { claims: { auth_time: undefined } }, { claims: { exp: now } }, { claims: { iat: now + 60 } },
    { claims: { sid: '' } }, { claims: { sid: undefined } }, { expiresIn: 0 },
    { claims: { azp: 'wrong' } }, { claims: { at_hash: 'wrong' } }, { claims: { c_hash: 'wrong' } },
    { claims: { sub: 'invalid' }, profile: { sub: 'invalid' } },
  ]) {
    const flow = await authorize(origin, undefined, undefined, '192.0.2.2');
    Object.assign(primary.response, invalid);
    const result = await flow.finish();
    for (const key of Object.keys(invalid)) delete primary.response[key];
    assert.equal(result.status, 400, Object.keys(invalid.claims ?? invalid).join(','));
    assert.equal(sessionCookie(result), undefined);
    assert.equal((await flow.finish()).status, 400);
  }
});

test('only a same-origin, CSRF-protected POST signs out, then Login ends the issuer session', async () => {
  const result = await (await authorize()).finish();
  assert.equal(location(result), '/pt-BR/');
  const cookie = sessionCookie(result);
  const session = await get('/auth/session', cookie);
  assert.match(session.headers.get('cache-control'), /private, no-store/);
  const html = await session.text();
  const csrf = /name="csrf" value="([\w-]+)"/.exec(html)?.[1];
  assert.ok(csrf);
  const logout = (source, token) => fetch(origin + '/auth/sign-out', {
    method: 'POST', redirect: 'manual', headers: { cookie, origin: source },
    body: new URLSearchParams({ csrf: token }),
  });
  assert.equal((await get('/auth/sign-out', cookie)).status, 404);
  assert.equal((await logout('https://example.org', csrf)).status, 403);
  assert.equal((await logout(origin, 'wrong')).status, 403);
  assert.equal((await get('/auth/session', cookie)).status, 200);
  const end = await logout(origin, csrf);
  assert.equal(end.status, 303);
  assert.match(end.headers.get('set-cookie'), /^__Host-signpuddle=;/);
  const url = new URL(location(end));
  assert.equal(url.origin + url.pathname, primary.metadata.end_session_endpoint);
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    client_id: 'synthetic', post_logout_redirect_uri: origin + '/signed-out',
  });
  assert.equal((await get('/auth/session', cookie)).status, 401);
  assert.equal(location(await get('/signed-out?returnTo=https://example.org')), '/');
});

test('unknown return destinations never leave SignPuddle', async () => {
  for (const path of ['https://example.org', '//evil.test', '/\\evil.test', '/%2fevil.test', '/auth/callback', '/en/?code=private']) {
    const response = await get('/auth/sign-in?returnTo=' + encodeURIComponent(path));
    assert.equal(response.status, 400);
    assert.equal(location(response), null);
  }
});

test('one browser can consume its own state once, with the expected response issuer and PKCE challenge', async () => {
  const first = await authorize();
  const other = await authorize();
  assert.equal((await first.finish(other.cookie)).status, 400);
  const concurrent = await Promise.all([first.finish(), first.finish()]);
  assert.deepEqual(concurrent.map(r => r.status).sort(), [303, 400]);
  other.callback.searchParams.set('iss', second.issuer);
  assert.equal((await other.finish()).status, 400);
  other.callback.searchParams.set('iss', primary.issuer);
  assert.equal((await other.finish()).status, 400);
  const missing = await authorize();
  missing.callback.searchParams.delete('iss');
  assert.equal((await missing.finish()).status, 400);
  const altered = await authorize();
  altered.callback.searchParams.set('state', 'different');
  assert.equal((await altered.finish()).status, 400);
  const pkce = await authorize(origin, params => params.set('code_challenge', 'A'.repeat(43)));
  assert.equal((await pkce.finish()).status, 400);
});

async function identity(base, cookie) {
  const result = await fetch(base + '/auth/session', { headers: { cookie } });
  assert.equal(result.status, 200);
  return /<bdi>([\da-f-]{36})<\/bdi>/.exec(await result.text())[1];
}

test('issuer discovery fails closed, leaves public browse usable and isolates identical subjects on recovery', async () => {
  second.response.unavailable = true;
  const outage = await fetch(otherOrigin + '/auth/sign-in?returnTo=/ar/');
  assert.equal(outage.status, 503);
  assert.match(await outage.text(), /lang="ar" dir="rtl"/);
  assert.equal((await fetch(otherOrigin + collection)).status, 200);
  delete second.response.unavailable;
  second.metadata.issuer = second.issuer + '/';
  const start = await fetch(otherOrigin + '/auth/sign-in', { redirect: 'manual' });
  assert.equal(start.status, 503);
  assert.equal((await fetch(otherOrigin + collection)).status, 200);
  second.metadata.issuer = second.issuer;
  const a = sessionCookie(await (await authorize()).finish());
  const b = sessionCookie(await (await authorize(otherOrigin)).finish());
  assert.notEqual(await identity(origin, a), await identity(otherOrigin, b));
  assert.equal((await get('/auth/session', b)).status, 401);
});

test('a subsequent sign-in rotates the handle, preserving identity across signing key rotation', async t => {
  const previous = sessionCookie(await (await authorize()).finish());
  const id = await identity(origin, previous);
  primary.rotate();
  // openid-client bounds unknown-key refreshes with a 60-second cooldown.
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 61_000 });
  const next = sessionCookie(await (await authorize(origin, undefined, previous)).finish());
  assert.notEqual(next, previous);
  assert.equal(await identity(origin, next), id);
  assert.equal((await get('/auth/session', previous)).status, 401);
});

test('session access ends at the first token, idle or original authentication deadline', async t => {
  const now = Math.floor(Date.now() / 1000);
  t.mock.timers.enable({ apis: ['Date'], now: now * 1000 });
  async function open(authTime, idLifetime, accessLifetime) {
    primary.response.claims = { auth_time: authTime, exp: now + idLifetime };
    primary.response.expiresIn = accessLifetime;
    const result = await (await authorize()).finish();
    delete primary.response.claims;
    delete primary.response.expiresIn;
    assert.equal(result.status, 303);
    return sessionCookie(result);
  }
  const id = await open(now, 5, 600);
  const access = await open(now, 600, 6);
  const absolute = await open(now - 28800 + 7, 600, 600);
  const idle = await open(now, 10000, 10000);
  const active = await open(now, 10000, 10000);
  for (const [seconds, cookie] of [[5, id], [6, access], [7, absolute]]) {
    t.mock.timers.setTime((now + seconds - 1) * 1000);
    assert.equal((await get('/auth/session', cookie)).status, 200);
    t.mock.timers.setTime((now + seconds) * 1000);
    assert.equal((await get('/auth/session', cookie)).status, 401);
  }
  t.mock.timers.setTime((now + 7199) * 1000);
  for (const path of ['/auth/session', '/en/']) {
    const head = await fetch(origin + path, { method: 'HEAD', headers: { cookie: idle } });
    assert.equal(head.status, 200);
    const prefetch = await fetch(origin + path, { headers: { cookie: idle, 'sec-purpose': 'prefetch' } });
    assert.equal(prefetch.status, 200);
  }
  assert.equal((await get('/auth/session', active)).status, 200);
  t.mock.timers.setTime((now + 7200) * 1000);
  assert.equal((await get('/auth/session', idle)).status, 401);
  assert.equal((await get('/auth/session', active)).status, 200);
});

test('an expired browser can sign in again or finish signing out after local cleanup', async t => {
  const cookie = sessionCookie(await (await authorize()).finish());
  const old = await (await get('/auth/session', cookie)).text();
  const token = /name="csrf" value="([\w-]+)"/.exec(old)[1];
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 601_000 });
  await (await authorize()).finish();
  const expired = await get('/auth/session', cookie);
  assert.equal(expired.status, 401);
  const page = await expired.text();
  assert.match(page, /href="\/auth\/sign-in"/);
  assert.match(page, /action="\/auth\/sign-out"/);
  assert.doesNotMatch(page, /<bdi>|[a-f0-9-]{36}/);
  const end = await fetch(origin + '/auth/sign-out', {
    method: 'POST', headers: { cookie, origin }, redirect: 'manual',
    body: new URLSearchParams({ csrf: token }),
  });
  assert.equal(end.status, 303);
  assert.equal(new URL(location(end)).origin, primary.issuer);
  assert.match(end.headers.get('set-cookie'), /^__Host-signpuddle=;/);
});

test('a session storage failure produces a private localized browse error', async () => {
  const cookie = sessionCookie(await (await authorize()).finish());
  await owner.query('REVOKE SELECT ON partner_sessions FROM health_probe');
  try {
    const result = await get(collection, cookie);
    assert.equal(result.status, 503);
    assert.equal(result.headers.get('cache-control'), 'private, no-store');
    assert.match(await result.text(), /الخدمة غير متاحة/);
    assert.equal((await get(collection)).status, 200);
  } finally {
    await owner.query('GRANT SELECT ON partner_sessions TO health_probe');
  }
});

test('a request waiting for the session lock cannot use an expired token', async () => {
  primary.response.expiresIn = 2;
  const cookie = sessionCookie(await (await authorize()).finish());
  delete primary.response.expiresIn;
  assert.equal((await get('/auth/session', cookie)).status, 200);
  await owner.query('BEGIN');
  let request;
  try {
    await owner.query('SELECT id FROM partner_sessions FOR UPDATE');
    request = get('/auth/session', cookie);
    await owner.query('SELECT pg_sleep(2)');
  } finally {
    await owner.query('ROLLBACK');
  }
  assert.equal((await request).status, 401);
});

test('startup checks the registered Nexus environment and requires a literal site and HTTPS issuer', () => {
  const staging = { SIGNPUDDLE_ORIGIN: 'https://test.signpuddle.org', OIDC_CLIENT_SECRET: 'synthetic-secret' };
  const independent = { ...staging, SIGNPUDDLE_ORIGIN: origin, OIDC_ISSUER: primary.issuer, OIDC_CLIENT_ID: 'synthetic' };
  for (const registration of [
    { ...staging, OIDC_CLIENT_SECRET: '' },
    { ...staging, OIDC_ISSUER: 'https://login.signwriting.org' },
    { ...staging, OIDC_CLIENT_ID: 'signpuddle' },
    { ...staging, OIDC_SITE: 'signpuddle.org' },
    { ...independent, OIDC_ISSUER: 'http://example.org' },
    { ...independent, OIDC_SITE: '*' },
    { ...independent, OIDC_SITE: ' synthetic.test' },
  ]) {
    assert.throws(() => createApp(db, registration), /Login registration/);
  }
});

// Keep the controlled clock ahead of PostgreSQL's wall clock during setup.
function startClock(t) {
  const now = Math.floor(Date.now() / 1000) + 60;
  t.mock.timers.enable({ apis: ['Date'], now: now * 1000 });
  return now;
}

test('only granted remember_session extends idle and absolute limits and persists the remaining lifetime', async t => {
  const now = startClock(t);
  async function signIn(scope, age) {
    Object.assign(primary.response, { scope, claims: { auth_time: now - age, exp: now + 90000 }, expiresIn: 90000 });
    try {
      const response = await (await authorize()).finish();
      assert.equal(response.status, 303);
      return response.headers.getSetCookie().find(c => c.startsWith('__Host-signpuddle='));
    } finally {
      delete primary.response.scope;
      delete primary.response.claims;
      delete primary.response.expiresIn;
    }
  }
  const ordinary = await signIn('openid profile remember_session_extra', 0);
  assert.doesNotMatch(ordinary, /Max-Age|Expires/);
  const remembered = await signIn('openid remember_session', 0);
  assert.match(remembered, /Max-Age=604800;/);
  const old = await signIn('openid remember_session', 604790);
  assert.match(old, /Max-Age=10;/);
  const use = (cookie, seconds) => {
    t.mock.timers.setTime((now + seconds) * 1000);
    return get('/auth/session', cookie.split(';')[0]);
  };
  const active = await use(old, 9);
  assert.equal(active.status, 200);
  const handle = old.split(';')[0];
  const start = await post(origin, handle, 'step-up', csrfOf(await active.text()));
  const stepUp = await follow(start, handle);
  assert.equal((await stepUp.finish()).status, 303);
  assert.equal((await use(old, 10)).status, 401);
  assert.equal((await use(ordinary, 7200)).status, 401);
  assert.equal((await use(remembered, 86400)).status, 401);
});

test('only an approved registration with a dedicated key requests renewal consent', async () => {
  const base = await partner(primary, renewal);
  const flow = await authorize(base, params => {
    assert.equal(params.get('scope'), 'openid profile remember_session offline_access');
    assert.equal(params.get('prompt'), 'consent');
  });
  assert.equal((await flow.finish()).status, 303);
  const registration = {
    SIGNPUDDLE_ORIGIN: origin, OIDC_ISSUER: primary.issuer, OIDC_CLIENT_ID: 'synthetic',
    OIDC_CLIENT_SECRET: renewal.PARTNER_TOKEN_KEY, OIDC_ALLOW_RENEWAL: 'true',
  };
  for (const key of [undefined, 'short', renewal.PARTNER_TOKEN_KEY + '=', renewal.PARTNER_TOKEN_KEY]) {
    assert.throws(() => createApp(db, { ...registration, PARTNER_TOKEN_KEY: key }), /key/);
  }
});

async function renewableSession() {
  const base = await partner(primary, renewal);
  primary.response.renew = true;
  try {
    const result = await (await authorize(base)).finish();
    assert.equal(result.status, 303);
    return { base, cookie: sessionCookie(result), token: primary.lastIssued };
  } finally {
    delete primary.response.renew;
  }
}

function session(base, cookie, method = 'GET') {
  return fetch(base + '/auth/session', { method, headers: { cookie }, redirect: 'manual' });
}

test('two workers share encrypted rotation across restart and report pending interactive activity once', async t => {
  const now = startClock(t);
  const { base, cookie, token } = await renewableSession();
  const id = await identity(base, cookie);
  const { rows: [stored] } = await owner.query('SELECT * FROM partner_sessions WHERE sid=$1', [primary.renewals.get(token).sid]);
  assert.ok(stored.refresh_ciphertext?.length > token.length);
  assert.ok(!stored.refresh_ciphertext.includes(token));
  assert.ok(!JSON.stringify(stored).includes(token));
  t.mock.timers.tick(45000);
  assert.equal((await session(base, cookie)).status, 200);
  const restarted = await partner(primary, renewal);
  const worker = await partner(primary, renewal);
  const count = primary.exchanges.length;
  t.mock.timers.tick(555000);
  const results = await Promise.all([session(restarted, cookie, 'HEAD'), session(worker, cookie, 'HEAD')]);
  assert.deepEqual(results.map(r => r.status), [200, 200]);
  assert.deepEqual(primary.exchanges.slice(count), [{
    grant_type: 'refresh_token', refresh_token: token, first_activity: String(now),
    last_activity: String(now + 45), user_active: '0',
  }]);
  const successor = primary.lastIssued;
  t.mock.timers.tick(600000);
  assert.equal(await identity(worker, cookie), id);
  assert.deepEqual(primary.exchanges.at(-1), {
    grant_type: 'refresh_token', refresh_token: successor, last_activity: String(now + 45), user_active: '1',
  });
});

test('invalid grants, lost responses and invalid replacements require sign-in without replaying rotation', async t => {
  startClock(t);
  for (const failure of [
    { invalid: true }, { disconnect: true }, { noSuccessor: true },
    { claims: { sub: '9a3efced-f923-4646-8453-21ea37760e27' } },
    { signer: second.signer }, { expiresIn: 0 },
  ]) {
    const { base, cookie, token } = await renewableSession();
    if (failure.invalid) primary.renewals.delete(token);
    t.mock.timers.tick(600000);
    const count = primary.exchanges.length;
    Object.assign(primary.response, failure);
    try {
      for (let i = 0; i < 2; i++) {
        const result = await session(base, cookie);
        assert.equal(result.status, 401);
        assert.doesNotMatch(await result.text(), /auth\/continue|<bdi>|[a-f0-9-]{36}/);
      }
      assert.equal(primary.exchanges.length, count + 1);
    } finally {
      for (const key of Object.keys(failure)) delete primary.response[key];
    }
  }
});

function post(base, cookie, action, csrf, source = base) {
  return fetch(base + '/auth/' + action, {
    method: 'POST', redirect: 'manual', headers: { cookie, origin: source },
    body: new URLSearchParams({ csrf }),
  });
}
const csrfOf = html => /name="csrf" value="([\w-]+)"/.exec(html)[1];

test('without renewal consent a bound silent authorization preserves identity, activity and device choice', async t => {
  startClock(t);
  const base = await partner(primary, renewal);
  const cookie = sessionCookie(await (await authorize(base)).finish());
  const id = await identity(base, cookie);
  const other = sessionCookie(await (await authorize(base)).finish());
  t.mock.timers.tick(7100000);
  const expired = await session(base, cookie);
  assert.equal(expired.status, 401);
  const html = await expired.text();
  assert.match(html, /action="\/auth\/continue"/);
  const start = await post(base, cookie, 'continue', csrfOf(html));
  assert.equal(start.status, 303);
  const flow = await follow(start, cookie, params => {
    assert.equal(params.get('scope'), 'openid profile');
    assert.equal(params.get('prompt'), 'none');
    assert.equal(params.has('max_age'), false);
  });
  assert.ok([400, 403].includes((await flow.finish(flow.cookie.replace(cookie, other))).status));
  const altered = await follow(await post(base, cookie, 'continue', csrfOf(html)), cookie);
  await changeReturn(altered, '/en/?country=BR&continued=1');
  const rejected = await altered.finish();
  assert.equal(rejected.status, 400);
  assert.equal(location(rejected), null);
  const again = await follow(await post(base, cookie, 'continue', csrfOf(html)), cookie);
  primary.response.scope = 'openid profile remember_session';
  const result = await again.finish();
  delete primary.response.scope;
  assert.equal(result.status, 303);
  assert.equal(location(result), '/auth/session?continued=1');
  assert.equal(sessionCookie(result), undefined);
  const returned = await fetch(base + location(result), { headers: { cookie } });
  assert.equal(returned.status, 200);
  assert.ok((await returned.text()).includes(id));
  t.mock.timers.tick(100000);
  assert.equal((await session(base, cookie)).status, 401);
  assert.equal((await post(base, cookie, 'continue', csrfOf(html))).status, 401);
  assert.equal(await identity(base, sessionCookie(await (await authorize(base)).finish())), id);
});

test('confirmation verifies the same writer, remembers each sid and rechecks recent sign-in on use', async t => {
  const now = startClock(t);
  const { base, cookie, token } = await renewableSession();
  const initial = primary.renewals.get(token).sid;
  const html = await (await session(base, cookie)).text();
  assert.match(html, /action="\/auth\/step-up"/);
  const csrf = csrfOf(html);
  assert.equal((await post(base, cookie, 'step-up', 'bad')).status, 403);
  assert.equal((await post(base, cookie, 'step-up', csrf, otherOrigin)).status, 403);
  async function confirm(claims, profile) {
    const start = await post(base, cookie, 'step-up', csrf);
    assert.equal(start.status, 303);
    const flow = await follow(start, cookie, params => {
      assert.equal(params.get('max_age'), '900');
      assert.equal(params.get('scope'), 'openid profile');
      assert.equal(params.has('prompt'), false);
    });
    Object.assign(primary.response, { claims, profile });
    try {
      return await flow.finish();
    } finally {
      delete primary.response.claims;
      delete primary.response.profile;
    }
  }
  const sub = '9a3efced-f923-4646-8453-21ea37760e27';
  assert.equal((await confirm({ sub }, { sub })).status, 403);
  assert.equal((await confirm({ auth_time: now + 1 })).status, 400);
  assert.equal((await confirm({ auth_time: now - 901 })).status, 400);
  assert.doesNotMatch(await (await session(base, cookie)).text(), /Início de sessão confirmado/);
  for (const sid of ['second', 'third', 'third']) {
    const response = await confirm({ sid });
    assert.equal(response.status, 303);
    assert.equal(location(response), '/auth/session');
    assert.equal(sessionCookie(response), undefined);
  }
  const { rows: [state] } = await owner.query('SELECT additional_sids FROM partner_sessions WHERE sid=$1', [initial]);
  assert.deepEqual(state.additional_sids, ['second', 'third']);
  t.mock.timers.tick(900000);
  assert.match(await (await session(base, cookie)).text(), /Início de sessão confirmado/);
  t.mock.timers.tick(1000);
  assert.doesNotMatch(await (await session(base, cookie)).text(), /Início de sessão confirmado/);
});

test('logout disables the handle before revocation and retries after a worker restart', async () => {
  const { base, cookie, token } = await renewableSession();
  const csrf = csrfOf(await (await session(base, cookie)).text());
  primary.response.revokeUnavailable = true;
  const result = await post(base, cookie, 'sign-out', csrf);
  delete primary.response.revokeUnavailable;
  assert.equal(result.status, 303);
  assert.match(result.headers.get('set-cookie'), /^__Host-signpuddle=;/);
  assert.equal((await session(base, cookie)).status, 401);
  assert.equal(primary.revocations.at(-1), token);
  assert.ok(primary.renewals.has(token));
  const restarted = await partner(primary, renewal);
  await waitUntil(() => !primary.renewals.has(token));
  assert.deepEqual(primary.revocations.slice(-2), [token, token]);
  assert.equal((await session(restarted, cookie)).status, 401);
});

async function waitUntil(predicate) {
  for (let i = 0; i < 100 && !predicate(); i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.ok(predicate());
}

test('logout during renewal disables access immediately and revokes the committed successor', { timeout: 10000 }, async t => {
  startClock(t);
  const { base, cookie, token } = await renewableSession();
  const csrf = csrfOf(await (await session(base, cookie)).text());
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  primary.response.beforeRotation = () => {
    started.resolve();
    return release.promise;
  };
  t.mock.timers.tick(600000);
  const pending = session(base, cookie);
  try {
    await started.promise;
    assert.equal((await post(base, cookie, 'sign-out', csrf)).status, 303);
    assert.equal((await session(base, cookie)).status, 401);
  } finally {
    delete primary.response.beforeRotation;
    release.resolve();
  }
  assert.equal((await pending).status, 401);
  assert.equal((await session(base, cookie)).status, 401);
  assert.notEqual(primary.revocations.at(-1), token);
  assert.equal(primary.revocations.at(-1), primary.lastIssued);
  assert.ok(!primary.renewals.has(primary.lastIssued));
});

test('a dedicated renewal key file must be mode 600 and contain the canonical PARTNER_TOKEN_KEY', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'signpuddle-key-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'renewal.env');
  const config = {
    SIGNPUDDLE_ORIGIN: origin, OIDC_ISSUER: primary.issuer, OIDC_CLIENT_ID: 'synthetic',
    OIDC_CLIENT_SECRET: 'synthetic-secret', OIDC_ALLOW_RENEWAL: 'true', PARTNER_TOKEN_KEY_FILE: file,
  };
  await writeFile(file, 'PARTNER_TOKEN_KEY=' + renewal.PARTNER_TOKEN_KEY + '\n', { mode: 0o600 });
  assert.doesNotThrow(() => createApp(db, config));
  await chmod(file, 0o640);
  assert.throws(() => createApp(db, config), /key/);
  await chmod(file, 0o600);
  await writeFile(file, 'PARTNER_TOKEN_KEY=bad\n');
  assert.throws(() => createApp(db, config), /key/);
});

test('background renewal respects the replacement ID token deadline and cannot move idle expiry', async t => {
  const now = startClock(t);
  const { base, cookie } = await renewableSession();
  const before = primary.exchanges.length;
  t.mock.timers.tick(600000);
  primary.response.claims = { exp: now + 610 };
  assert.equal((await session(base, cookie, 'HEAD')).status, 200);
  delete primary.response.claims;
  t.mock.timers.tick(10000);
  assert.equal((await session(base, cookie, 'HEAD')).status, 200);
  assert.equal(primary.exchanges.length, before + 2);
  t.mock.timers.setTime((now + 7200) * 1000);
  const token = primary.lastIssued;
  assert.equal((await session(base, cookie)).status, 401);
  assert.equal(primary.exchanges.length, before + 2);
  await partner(primary, renewal);
  await waitUntil(() => !primary.renewals.has(token));
});

test('disabling renewal leaves bound authorization available for an existing writer', async t => {
  startClock(t);
  const { cookie, token } = await renewableSession();
  const base = await partner(primary, { ...renewal, OIDC_ALLOW_RENEWAL: 'false' });
  t.mock.timers.tick(600000);
  const expired = await session(base, cookie);
  const csrf = csrfOf(await expired.text());
  const start = await post(base, cookie, 'continue', csrf);
  const result = await (await follow(start, cookie)).finish();
  assert.equal(result.status, 303);
  assert.equal((await session(base, cookie)).status, 200);
  assert.ok(primary.renewals.has(token));
  assert.equal((await post(base, cookie, 'sign-out', csrf)).status, 303);
  assert.ok(!primary.renewals.has(token));
});

test('logout retains the unconsumed token for revocation when Login cannot rotate', async t => {
  startClock(t);
  const { base, cookie, token } = await renewableSession();
  const csrf = csrfOf(await (await session(base, cookie)).text());
  primary.response.refreshUnavailable = true;
  primary.response.onRefreshRequest = async () => {
    const result = await post(base, cookie, 'sign-out', csrf);
    assert.equal(result.status, 303);
  };
  t.mock.timers.tick(600000);
  try {
    assert.equal((await session(base, cookie)).status, 401);
    assert.equal((await session(base, cookie)).status, 401);
    assert.equal(primary.revocations.at(-1), token);
    assert.ok(!primary.renewals.has(token));
  } finally {
    delete primary.response.refreshUnavailable;
    delete primary.response.onRefreshRequest;
  }
});

test('a discovery outage before exchange leaves renewal available on recovery', async t => {
  startClock(t);
  const { cookie, token } = await renewableSession();
  const restarted = await partner(primary, renewal);
  t.mock.timers.tick(600000);
  primary.response.unavailable = true;
  try {
    assert.equal((await session(restarted, cookie)).status, 503);
    assert.ok(primary.renewals.has(token));
  } finally {
    delete primary.response.unavailable;
  }
  assert.equal((await session(restarted, cookie)).status, 200);
  assert.equal(primary.exchanges.at(-1).refresh_token, token);
});

test('browser fetch polling renews in the background without extending idle time', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ ignoreHTTPSErrors: true });
  startClock(t);
  const { base, cookie } = await renewableSession();
  const [name, value] = cookie.split('=');
  await page.context().addCookies([{ name, value, url: base, secure: true, httpOnly: true }]);
  await page.goto(base + '/en/');
  t.mock.timers.tick(600000);
  const status = await page.evaluate(async () => (await fetch('/auth/session')).status);
  assert.equal(status, 200);
  assert.equal(primary.exchanges.at(-1).user_active, '0');
  t.mock.timers.tick(6600000);
  assert.equal((await session(base, cookie)).status, 401);
});

async function logoutEndpoint(t, options = {}) {
  const app = createApp(db, {
    SIGNPUDDLE_ORIGIN: origin, OIDC_ISSUER: primary.issuer, OIDC_CLIENT_ID: 'synthetic',
    OIDC_CLIENT_SECRET: 'synthetic-secret', ...options,
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server[Symbol.asyncDispose]());
  return 'http://127.0.0.1:' + server.address().port + '/oidc/backchannel-logout';
}

function deliver(url, token, headers) {
  return fetch(url, { method: 'POST', headers, body: new URLSearchParams({ logout_token: token }) });
}

test('signed back-channel logout ends the renewable session and acknowledges retries', async t => {
  const url = await logoutEndpoint(t);
  const { base, cookie, token } = await renewableSession();
  const { sid } = primary.renewals.get(token);
  const signed = primary.logoutToken(sid);
  assert.equal((await deliver(url, primary.logoutToken(sid, {}, {}, second.signer))).status, 400);
  assert.equal((await session(base, cookie)).status, 200);
  const result = await deliver(url, signed);
  assert.equal(result.status, 200);
  assert.equal(result.headers.get('cache-control'), 'private, no-store');
  assert.equal((await session(base, cookie)).status, 401);
  assert.equal((await deliver(url, signed)).status, 200);
});

test('back-channel logout accepts only a direct loopback form POST at the registered path', async t => {
  const url = await logoutEndpoint(t);
  const token = primary.logoutToken('direct-only');
  for (const headers of [
    { 'x-forwarded-for': '127.0.0.1' }, { 'x-forwarded-host': 'test.signpuddle.org' },
    { 'x-forwarded-proto': 'https' }, { forwarded: 'for=192.0.2.1' }, { 'x-real-ip': '192.0.2.1' },
  ]) {
    assert.equal((await deliver(url, token, headers)).status, 404);
  }
  for (const path of [url + '/', url + '?proxy', url.replace('/oidc/', '/OIDC/')]) {
    assert.equal((await deliver(path, token)).status, 404);
  }
  assert.equal((await fetch(url)).status, 404);
  const staging = await logoutEndpoint(t, {
    SIGNPUDDLE_ORIGIN: 'https://test.signpuddle.org', OIDC_CLIENT_ID: 'signpuddle-test',
    OIDC_ISSUER: 'https://login-test.signwriting.org',
  });
  assert.equal((await deliver(staging, 'invalid')).status, 404);
  for (const body of [
    JSON.stringify({ logout_token: token }), 'logout_token=' + token, new URLSearchParams(),
    new URLSearchParams([['logout_token', token], ['logout_token', token]]),
    new URLSearchParams({ logout_token: 'x'.repeat(20000) }),
  ]) {
    const result = await fetch(url, { method: 'POST', body });
    assert.equal(result.status, 400);
    assert.equal(await result.text(), '');
  }
});

test('back-channel logout requires a fresh signed Login event for this issuer and client', async t => {
  const now = startClock(t);
  const url = await logoutEndpoint(t);
  const { base, cookie, token } = await renewableSession();
  const { sid } = primary.renewals.get(token);
  const event = 'http://schemas.openid.net/event/backchannel-logout';
  for (const change of [
    { iss: second.issuer }, { aud: 'another-client' }, { exp: now }, { exp: undefined },
    { iat: now + 1 }, { iat: now - 121 }, { iat: undefined }, { nonce: null },
    { sid: undefined }, { sid: '' }, { sub: 123 }, { sub: '' }, { jti: undefined }, { jti: '' },
    { events: { other: {} } }, { events: { [event]: null } }, { events: { [event]: [] } },
    { events: { [event]: 'wrong' } }, { events: undefined }, { sid: 'invalid\0sid' },
  ]) {
    assert.equal((await deliver(url, primary.logoutToken(sid, change))).status, 400, Object.keys(change)[0]);
  }
  for (const header of [{ typ: 'JWT' }, { typ: undefined }, { alg: 'RS512' }, { kid: 'unknown' }]) {
    assert.equal((await deliver(url, primary.logoutToken(sid, {}, header))).status, 400);
  }
  assert.equal((await deliver(url, 'invalid')).status, 400);
  assert.equal((await session(base, cookie)).status, 200);
  assert.equal((await deliver(url, primary.logoutToken(sid, { iat: now - 120 }))).status, 200);
  assert.equal((await session(base, cookie)).status, 401);
});

async function finishWithSid(flow, sid, extras = {}) {
  Object.assign(primary.response, { claims: { sid }, ...extras });
  try {
    return await flow.finish();
  } finally {
    delete primary.response.claims;
    for (const key of Object.keys(extras)) delete primary.response[key];
  }
}

test('back-channel logout during initial authorization blocks the delayed callback across workers', async t => {
  const url = await logoutEndpoint(t);
  const base = await partner(primary);
  const previous = sessionCookie(await (await authorize(base)).finish());
  const flow = await authorize(base, undefined, previous);
  const sid = 'delayed-sign-in';
  const ended = await deliver(url, primary.logoutToken(sid));
  assert.equal(ended.status, 200);
  const result = await finishWithSid(flow, sid);
  assert.equal(result.status, 403);
  assert.equal(sessionCookie(result), undefined);
  assert.equal((await session(base, previous)).status, 200);
});

test('a remembered session rejects a delayed continuation and ends on a later verified sid', async t => {
  startClock(t);
  const url = await logoutEndpoint(t);
  const base = await partner(primary);
  const cookie = sessionCookie(await finishWithSid(await authorize(base), 'original', { scope: 'openid remember_session' }));
  t.mock.timers.tick(3 * 3600_000);
  const expired = await session(base, cookie);
  assert.equal(expired.status, 401);
  const csrf = csrfOf(await expired.text());
  const continuation = async () => follow(await post(base, cookie, 'continue', csrf), cookie);
  const pending = await continuation();
  assert.equal((await deliver(url, primary.logoutToken('ended'))).status, 200);
  assert.equal((await finishWithSid(pending, 'ended')).status, 403);
  assert.equal((await session(base, cookie)).status, 401);
  assert.equal((await finishWithSid(await continuation(), 'later')).status, 303);
  assert.equal((await session(base, cookie)).status, 200);
  const other = sessionCookie(await finishWithSid(await authorize(base), 'later'));
  assert.equal((await deliver(url, primary.logoutToken('later'))).status, 200);
  for (const handle of [cookie, other]) {
    assert.equal((await session(base, handle)).status, 401);
  }
});

test('back-channel logout retries key and storage outages without partially closing a session', async t => {
  const url = await logoutEndpoint(t);
  const { base, cookie, token } = await renewableSession();
  const signed = primary.logoutToken(primary.renewals.get(token).sid);
  for (const outage of ['unavailable', 'keysUnavailable']) {
    primary.response[outage] = true;
    try {
      assert.equal((await deliver(url, signed)).status, 503);
    } finally {
      delete primary.response[outage];
    }
    assert.equal((await session(base, cookie)).status, 200);
  }
  await owner.query('REVOKE INSERT ON partner_ended_sessions FROM health_probe');
  try {
    assert.equal((await deliver(url, signed)).status, 503);
  } finally {
    await owner.query('GRANT INSERT ON partner_ended_sessions TO health_probe');
  }
  assert.equal((await session(base, cookie)).status, 200);
  assert.equal((await deliver(url, signed)).status, 200);
  assert.equal((await session(base, cookie)).status, 401);
});

test('back-channel logout isolates identical sids across subjects, clients and issuers', async t => {
  const url = await logoutEndpoint(t);
  const otherClient = await logoutEndpoint(t, { OIDC_CLIENT_ID: 'another' });
  const otherIssuer = await logoutEndpoint(t, { OIDC_ISSUER: second.issuer });
  const sid = 'shared';
  const base = await partner(primary);
  const cookie = sessionCookie(await finishWithSid(await authorize(base), sid));
  const deliveries = [
    [url, primary.logoutToken(sid, { sub: '9a3efced-f923-4646-8453-21ea37760e27' })],
    [url, primary.logoutToken('other-device')],
    [otherClient, primary.logoutToken(sid, { aud: 'another' })],
    [otherIssuer, second.logoutToken(sid)],
  ];
  for (const [endpoint, token] of deliveries) {
    assert.equal((await deliver(endpoint, token)).status, 200);
  }
  assert.equal((await session(base, cookie)).status, 200);
  const next = await finishWithSid(await authorize(base), sid);
  assert.equal(next.status, 303);
  assert.equal((await deliver(url, primary.logoutToken(sid))).status, 200);
  assert.equal((await session(base, cookie)).status, 401);
  assert.equal((await session(base, sessionCookie(next))).status, 401);
});

test('an ended sid blocks sign-in for ten minutes, even on a restarted worker', async t => {
  const url = await logoutEndpoint(t);
  const sid = 'ten-minute-window';
  assert.equal((await deliver(url, primary.logoutToken(sid))).status, 200);
  const base = await partner(primary);
  // Age the fixture against PostgreSQL's clock, independently of token issuance.
  const age = minutes => owner.query(`UPDATE partner_ended_sessions
    SET expires_at=expires_at - make_interval(mins => $1) WHERE sid=$2`, [minutes, sid]);
  await age(9);
  assert.equal((await finishWithSid(await authorize(base), sid)).status, 403);
  await age(1);
  assert.equal((await finishWithSid(await authorize(base), sid)).status, 303);
});

test('logout racing a step-up that is still renewing cannot miss the new sid', async t => {
  startClock(t);
  const url = await logoutEndpoint(t);
  const { base, cookie } = await renewableSession();
  const csrf = csrfOf(await (await session(base, cookie)).text());
  const step = await follow(await post(base, cookie, 'step-up', csrf), cookie);
  t.mock.timers.tick(600000);
  const sid = 'step-up-in-flight';
  const token = primary.logoutToken(sid);
  let delivery;
  const result = await finishWithSid(step, sid, {
    async onRefreshRequest() {
      // The step-up has a new sid. Renewal still uses the original grant.
      delete primary.response.claims;
      delivery = deliver(url, token);
      await Promise.race([delivery, new Promise(resolve => setTimeout(resolve, 100))]);
    },
  });
  assert.equal(result.status, 303);
  assert.equal((await delivery).status, 200);
  assert.equal((await session(base, cookie)).status, 401);
});

test('a Nexus session links to My account and Linked identities only at its configured Login', async () => {
  const options = {
    SIGNPUDDLE_ORIGIN: 'https://test.signpuddle.org', OIDC_SITE: 'test.signpuddle.org',
    OIDC_ISSUER: 'https://login-test.signwriting.org', OIDC_CLIENT_ID: 'signpuddle-test',
    OIDC_CLIENT_SECRET: 'synthetic-secret',
  };
  const base = await partner(primary, options);
  const { Sessions } = await import('../dist/sessions.js');
  const { configureLogin } = await import('../dist/login.js');
  const now = Math.floor(Date.now() / 1000);
  const { value } = await new Sessions(db, configureLogin(options)).open({ headers: {} }, {
    sub: '00000000-0000-4000-8000-000000000018', sid: 'test-claim', locale: 'pt-BR',
    authTime: now, accessToken: 'synthetic', expiresAt: now + 600, absolute: now + 3600, remembered: false,
  });
  const page = await fetch(base + '/auth/session?username=Secret&issuer=https://wrong.test',
    { headers: { cookie: '__Host-signpuddle=' + value } });
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.ok(html.includes('href="https://login-test.signwriting.org/pt-BR/account"'));
  assert.ok(html.includes('href="https://login-test.signwriting.org/pt-BR/connect-signpuddle"'));
  const subject = '00000000-0000-4000-8000-000000000018';
  assert.match(html, /ID interno do SignPuddle.*UUID da conta global.*00000000-0000-4000-8000-000000000018/s);
  const headers = { cookie: '__Host-signpuddle=' + value };
  const detail = base + collection + '/admin/members?member=' + subject;
  await owner.query(`INSERT INTO collection_grants(collection_id,principal_id,level,grantor_id,origin)
    SELECT $1,id,5,id,'manual' FROM principals WHERE subject=$2 AND issuer=$3`,
  [collection.split('/')[3], subject, options.OIDC_ISSUER]);
  const prompt = await (await fetch(detail, { headers })).text();
  assert.doesNotMatch(prompt, new RegExp(subject + '|/admin/grants'));
  await owner.query("UPDATE partner_sessions SET recent_auth_time=now() WHERE sid='test-claim'");
  const access = await (await fetch(detail, { headers })).text();
  assert.ok(access.includes('href="https://login-test.signwriting.org/ar/admin/grants"'));
  assert.doesNotMatch(access, /login\.signwriting\.org|\/connect-signpuddle/);
  assert.doesNotMatch(html, /Secret|wrong.test/);
  assert.doesNotMatch(await (await session(base, '')).text(), /connect-signpuddle|\/account"/);
  const custom = await partner(primary);
  const cookie = sessionCookie(await (await authorize(custom)).finish());
  assert.doesNotMatch(await (await session(custom, cookie)).text(), /connect-signpuddle|\/account"/);
});

test('OIDC restores the filtered list, Collection page, Entry and SignMaker source from rendered sign-in links', async () => {
  const list = '/ar/?country=BR&region=BR-SP&language=Libras&kind=dictionary&page=2';
  const entry = collection + '/entries/10000000-0000-4000-8000-000000000001';
  const editor = collection + '/tools/signmaker?entry=10000000-0000-4000-8000-000000000001';
  for (const path of [list, collection + '?page=2', entry, editor]) {
    const html = await (await get(path + (path.includes('?') ? '&' : '?') + 'token=private')).text();
    const link = /href="(\/auth\/sign-in\?returnTo=[^"]+)"/.exec(html)[1];
    assert.equal(link, '/auth/sign-in?returnTo=' + encodeURIComponent(path));
    const start = await get(link);
    assert.equal(start.status, 303);
    assert.doesNotMatch(location(start), /returnTo|Libras|collections|signpuddle=|request_uri/);
    assert.equal(primary.pushes.length, 0);
    const result = await (await follow(start, '')).finish();
    assert.equal(result.status, 303);
    assert.equal(location(result), path);
    const restored = await (await get(location(result), sessionCookie(result))).text();
    assert.match(restored, /lang="ar" dir="rtl"/);
    if (path === editor) assert.match(restored, />AS10011L520x520S10000490x490<\/textarea>/);
    if (path === list) {
      for (const value of ['BR', 'BR-SP', 'Libras', 'dictionary']) assert.ok(restored.includes('value="' + value + '" selected'));
    }
  }
});

test('OIDC canonicalizes supported UI prefixes and negotiates only unprefixed returns', async () => {
  for (const [target, expected] of [['/AR/?page=1', '/ar/'], ['/?country=BR', '/pt-BR/?country=BR']]) {
    const start = await get('/auth/sign-in?returnTo=' + encodeURIComponent(target));
    assert.equal(start.status, 303);
    const result = await (await follow(start, '')).finish();
    assert.equal(result.status, 303);
    assert.equal(location(result), expected);
  }
});

test('the OIDC callback rechecks the stored ordinary return before redirecting', async () => {
  const flow = await authorize();
  await changeReturn(flow, collection + '?country=BR');
  const response = await flow.finish();
  assert.equal(response.status, 400);
  assert.equal(location(response), null);
});

test('OIDC restores symbol options and the page behind a frequency drilldown', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ ignoreHTTPSErrors: true, javaScriptEnabled: false });
  page.setDefaultTimeout(3000);
  const url = origin + collection + '/search?type=symbol&q=100&fill=1&rotation=1&part=sequence&page=2';
  await page.goto(url);
  await clickAndNavigate(page.locator('main a[href*="frequency=base"]'));
  await clickAndNavigate(page.locator('tbody a[href*="focus=sequence.S100"]'));
  await clickAndNavigate(page.locator('a[href^="/auth/sign-in"]'));
  assert.equal(page.url(), url.replace('&page=2', '&frequency=base&returnPage=2&focus=sequence.S100'));
  for (const [name, value] of Object.entries({ q: '100', fill: '1', rotation: '1', part: 'sequence' })) {
    assert.equal(await page.locator('[name=' + name + ']').inputValue(), value);
  }
  await clickAndNavigate(page.locator('main a[href$="page=2"]'));
  assert.equal(page.url(), url);
});

test('OIDC refuses inapplicable and duplicate search options without reflecting input', async () => {
  for (const suffix of ['&fill=1', '&q=b', '&frequency=group&returnPage=0']) {
    const target = collection + '/search?q=private' + suffix;
    const response = await get('/auth/sign-in?returnTo=' + encodeURIComponent(target));
    assert.equal(response.status, 400);
    assert.equal(location(response), null);
    assert.doesNotMatch(await response.text(), /private/);
  }
});

test('word matching trims Unicode whitespace while sign-in excludes control characters', async () => {
  const path = collection + '/search?q=%C2%85Flor';
  const page = await get(path);
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, />Flor</);
  assert.doesNotMatch(html, /href="\/auth\/sign-in\?returnTo=/);
  assert.equal((await get('/auth/sign-in?returnTo=' + encodeURIComponent(path))).status, 400);
});

test('OIDC session challenges ignore posted pages and consume invalid workflow returns once', async () => {
  const base = await partner(primary);
  const cookie = sessionCookie(await (await authorize(base)).finish());
  const csrf = csrfOf(await (await session(base, cookie)).text());
  const confirm = async () => follow(await fetch(base + '/auth/step-up', {
    method: 'POST', redirect: 'manual', headers: { cookie, origin: base },
    body: new URLSearchParams({ csrf, returnTo: collection + '/admin' }),
  }), cookie);
  const flow = await confirm();
  await changeReturn(flow, collection + '/imports');
  const rejected = await flow.finish();
  assert.equal(rejected.status, 400);
  assert.equal(location(rejected), null);
  const pending = await owner.query(
    "SELECT FROM auth_transactions WHERE state_digest=sha256(convert_to($1, 'UTF8'))",
    [flow.callback.searchParams.get('state')]);
  assert.equal(pending.rowCount, 0);
  assert.equal((await flow.finish()).status, 400);
  assert.equal(location(await (await confirm()).finish()), '/auth/session');
});

test('silent Login errors require the original session and issuer and preserve the explicit locale and idle deadline', async t => {
  startClock(t);
  const { base, cookie: other, token } = await renewableSession();
  const cookie = sessionCookie(await (await authorize(base)).finish());
  t.mock.timers.tick(7100000);
  const page = await fetch(base + '/auth/session?locale=ar', { headers: { cookie } });
  const html = await page.text();
  const csrf = csrfOf(html);
  const action = 'continue?locale=ar';
  assert.equal((await post(base, cookie, action, 'wrong')).status, 403);
  async function denied(change = () => {}, session = cookie) {
    const start = await post(base, cookie, action, csrf);
    const flow = await follow(start, session, params => {
      assert.equal(params.get('ui_locales'), 'ar');
      assert.equal(params.get('prompt'), 'none');
    });
    const params = flow.callback.searchParams;
    const code = params.get('code');
    params.delete('code');
    params.set('error', 'login_required');
    change(params, code);
    const response = await flow.finish();
    assert.equal(sessionCookie(response), undefined);
    assert.equal((await flow.finish()).status, 400);
    return response;
  }
  for (const change of [
    params => params.set('iss', second.issuer),
    params => params.append('iss', second.issuer),
    (params, code) => params.set('code', code),
    params => params.append('error', 'access_denied'),
    params => params.append('state', 'other'),
  ]) {
    const response = await denied(change);
    assert.equal(response.status, 400);
    assert.equal(location(response), null);
    assert.match(await response.text(), /lang="ar" dir="rtl"/);
  }
  const exchanges = primary.exchanges.length;
  assert.equal((await denied(undefined, other)).status, 403);
  assert.equal(primary.exchanges.length, exchanges);
  assert.ok(primary.renewals.has(token));
  assert.equal((await session(base, other)).status, 200);
  assert.equal(primary.exchanges.at(-1).refresh_token, token);
  const result = await denied();
  assert.equal(location(result), '/auth/session?locale=ar&continued=1&failed=1');
  const fallback = await fetch(base + location(result), { headers: { cookie } });
  assert.equal(fallback.status, 401);
  assert.match(await fallback.text(), /تعذرت متابعة الجلسة/);
  t.mock.timers.tick(100000);
  assert.equal((await session(base, cookie)).status, 401);
  assert.equal((await post(base, cookie, action, csrf)).status, 401);
});

test('session forms give localized feedback without disclosing rejected values', async () => {
  const base = await partner(primary);
  const action = 'step-up?locale=ar';
  const failed = await post(base, '', action, 'not-a-token');
  assert.equal(failed.status, 403);
  assert.match(await failed.text(), /تعذر إكمال الطلب/);
  const large = await fetch(base + '/auth/' + action, {
    method: 'POST', headers: { origin: base }, body: new URLSearchParams({ csrf: 'private'.repeat(200) }),
  });
  assert.equal(large.status, 413);
  const html = await large.text();
  assert.match(html, /حجم النموذج المرسل كبير جدًا/);
  assert.doesNotMatch(html, /private/);
});

test('Chromium continues the same session in the chosen language without refreshing idle time', async t => {
  const base = await partner(primary);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  startClock(t);
  for (const javaScriptEnabled of [false, true]) {
    for (const [locale, label, status] of [
      ['en', 'Continue session', 'Signed in.'],
      ['pt-BR', 'Continuar sessão', 'Sessão iniciada.'],
      ['ar', 'متابعة الجلسة', 'تم تسجيل الدخول.'],
    ]) {
      const page = await browser.newPage({ javaScriptEnabled, ignoreHTTPSErrors: true, hasTouch: true, locale: 'en' });
      page.setDefaultTimeout(4000);
      const cookie = sessionCookie(await (await authorize(base)).finish());
      const id = await identity(base, cookie);
      const [name, value] = cookie.split('=');
      await page.context().addCookies([{ name, value, url: base, secure: true, httpOnly: true }]);
      t.mock.timers.tick(7100000);
      const sessionUrl = base + '/auth/session?locale=' + locale;
      assert.equal((await page.goto(sessionUrl)).status(), 401);
      assert.ok(!(await page.locator('main').innerText()).includes(id));
      const button = page.getByRole('button', { name: label, exact: true });
      await checkSessionLayout(page, locale);
      await page.keyboard.press('Tab');
      assert.ok(await button.evaluate(el => el === document.activeElement));
      await page.keyboard.press('Enter');
      await page.waitForURL(sessionUrl + '&continued=1');
      assert.equal(await page.locator('html').getAttribute('lang'), locale);
      assert.ok(!(await page.locator('main').innerText()).includes(id));
      await page.locator('main summary').click();
      assert.ok((await page.locator('main').innerText()).includes(id));
      assert.equal(await page.getByRole('status').innerText(), status);
      t.mock.timers.tick(100000);
      assert.equal((await page.goto(sessionUrl)).status(), 401);
      assert.equal(await button.count(), 0);
      await page.close();
    }
  }
});

test('cancelling step-up returns once to the localized session without fresh confirmation', async () => {
  const base = await partner(primary);
  const cookie = sessionCookie(await (await authorize(base)).finish());
  const csrf = csrfOf(await (await session(base, cookie)).text());
  const flow = await follow(await post(base, cookie, 'step-up?locale=ar', csrf), cookie);
  flow.callback.searchParams.delete('code');
  flow.callback.searchParams.set('error', 'access_denied');
  const cancelled = await flow.finish();
  assert.equal(location(cancelled), '/auth/session?locale=ar&failed=1');
  assert.equal((await flow.finish()).status, 400);
  const page = await fetch(base + location(cancelled), { headers: { cookie } });
  assert.equal(page.status, 200);
  assert.match(await page.text(), /تعذر إكمال الطلب/);
  assert.doesNotMatch(await (await session(base, cookie)).text(), /Início de sessão confirmado/);
});

test('Partner Lookup requires explicit opt-in on the exact staging or www registration', async t => {
  const { Sessions } = await import('../dist/sessions.js');
  const { configureLogin } = await import('../dist/login.js');
  const request = fetch;
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push({ url, options });
    const { iss, sub } = JSON.parse(options.body);
    return Response.json({ iss, sub, site_grants: [] }, { headers: { 'Cache-Control': 'no-store' } });
  });
  const production = 'https://login.signwriting.org';
  const staging = 'https://login-test.signwriting.org';
  for (const [site, issuer, client, flag, enabled] of [
    ['test.signpuddle.org', staging, 'signpuddle-test', undefined, false],
    ['test.signpuddle.org', staging, 'signpuddle-test', 'true', true],
    ['www.signpuddle.org', production, 'signpuddle-www', 'true', true],
    ['signpuddle.org', production, 'signpuddle', 'true', false],
    ['independent.test', 'https://other.test', 'other', 'true', false],
  ]) {
    const gated = issuer === staging;
    const env = {
      SIGNPUDDLE_ORIGIN: 'https://' + site, OIDC_SITE: site, OIDC_ISSUER: issuer, OIDC_CLIENT_ID: client,
      OIDC_CLIENT_SECRET: 'synthetic-secret', OIDC_PARTNER_LOOKUP: flag,
      ...(gated ? { CF_ACCESS_CLIENT_ID: 'gate-id', CF_ACCESS_CLIENT_SECRET: 'gate-secret' } : {}),
    };
    const base = await partner(primary, env);
    const sub = crypto.randomUUID();
    const now = Math.floor(Date.now() / 1000);
    const { value } = await new Sessions(db, configureLogin(env)).open({ headers: {} }, {
      sub, sid: sub, authTime: now, accessToken: 'synthetic', expiresAt: now + 600, absolute: now + 3600, remembered: false,
    });
    await owner.query("UPDATE partner_sessions SET recent_auth_time=now() WHERE sid=$1", [sub]);
    await owner.query(`INSERT INTO collection_grants(collection_id,principal_id,level,grantor_id,origin)
      SELECT $1,id,5,id,'manual' FROM principals WHERE subject=$2 AND issuer=$3`, [collection.split('/')[3], sub, issuer]);
    const response = await request(base + collection + '/admin/members?member=' + sub, {
      headers: { cookie: '__Host-signpuddle=' + value },
    });
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.equal(html.includes('name="query"'), enabled);
    assert.doesNotMatch(html, /gate-secret|synthetic-secret/);
    assert.equal(calls.length, Number(enabled));
    if (enabled) {
      const { url, options } = calls.pop();
      assert.equal(url, issuer + '/api/v1/partner/accounts/site-grants');
      assert.equal(options.redirect, 'manual');
      const headers = new Headers(options.headers);
      assert.equal(headers.get('cf-access-client-secret'), gated ? 'gate-secret' : null);
      assert.equal(headers.get('cf-access-client-id'), gated ? 'gate-id' : null);
      assert.equal(headers.get('authorization'), 'Basic ' + Buffer.from(client.replaceAll('-', '%2D') + ':synthetic%2Dsecret').toString('base64'));
      assert.ok(html.includes('href="' + issuer + '/ar/admin/grants"'));
    }
  }
});
