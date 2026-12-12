import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { before, test } from 'node:test';
import express from 'express';
import { Client, Pool } from 'pg';
import { startDatabase } from '../support/service.js';
import { httpsFixture, login } from '../support/login.js';
import { createApp } from '../dist/app.js';

let origin, otherOrigin, primary, second, owner, db;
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
  await owner.query(`
    GRANT SELECT ON public_collections, public_entries TO health_probe;
    GRANT SELECT, INSERT, DELETE ON auth_transactions TO health_probe;
    GRANT SELECT, INSERT, UPDATE (locale) ON principals TO health_probe;
    GRANT SELECT, INSERT, DELETE, UPDATE (last_activity) ON partner_sessions TO health_probe;
  `);
  db = new Pool({ connectionString: webUrl });
  const listen = await httpsFixture(t);
  primary = await login(listen, '127.0.0.2');
  second = await login(listen, '127.0.0.3');
  async function partner(provider) {
    const app = express();
    const base = await listen('127.0.0.1', app);
    app.use(createApp(db, {
      SIGNPUDDLE_ORIGIN: base, OIDC_ISSUER: provider.issuer, OIDC_SITE: 'synthetic.test',
      OIDC_CLIENT_ID: 'synthetic', OIDC_CLIENT_SECRET: 'synthetic-secret',
    }));
    return base;
  }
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
  assert.equal(params.scope, 'openid profile');
  assert.equal(params.ui_locales, 'ar');
  assert.equal(params.code_challenge_method, 'S256');
  assert.match(params.code_challenge, /^[\w-]{43}$/);
  assert.ok(params.state.length >= 32 && params.nonce.length >= 32);
  assert.doesNotMatch(url.href, /secret|verifier|returnTo/);
});

test('a browser without JavaScript returns to its Collection and Login locale applies on unprefixed visits', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ ignoreHTTPSErrors: true, javaScriptEnabled: false, locale: 'en' });
  page.setDefaultTimeout(3000);
  await page.goto(origin + collection);
  await page.getByRole('link', { name: 'تسجيل الدخول' }).click();
  await page.waitForLoadState();
  assert.equal(page.url(), origin + collection);
  assert.equal(await page.locator('html').getAttribute('lang'), 'ar');
  assert.match(await page.locator('article').innerText(), /Jardim/);
  const cookies = await page.context().cookies(origin);
  assert.equal(cookies.length, 1);
  const [session] = cookies;
  assert.ok(session.name.startsWith('__Host-') && session.secure && session.httpOnly);
  assert.equal(session.sameSite, 'Lax');
  assert.equal(session.path, '/');
  assert.equal(session.expires, -1);
  assert.match(session.value, /^[\w-]{43}$/);
  await page.goto(origin + '/');
  assert.equal(page.url(), origin + '/pt-BR/');
  await page.locator('a[href="/auth/session"]').click();
  assert.match(await page.locator('main').innerText(), /[a-f0-9-]{36}/);
  await page.getByRole('button', { name: 'Sair' }).click();
  await page.waitForURL(origin + '/en/');
  assert.equal((await page.context().cookies(origin)).length, 0);
  assert.ok(await page.getByRole('link', { name: 'Sign in' }).isVisible());
});

async function authorize(base = origin, change = () => {}, previous = '', ip = '192.0.2.1') {
  const start = await fetch(base + '/auth/sign-in', { headers: { cookie: previous, 'x-forwarded-for': ip }, redirect: 'manual' });
  assert.equal(start.status, 303);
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
  assert.doesNotMatch(page, /<bdi>/);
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
