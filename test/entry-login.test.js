import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chromium } from 'playwright';
import { readFile } from 'node:fs/promises';
import { before, test } from 'node:test';
import express from 'express';
import { Client, Pool } from 'pg';
import { createApp } from '../dist/app.js';
import { grantWebAccess, httpsFixture, login } from '../support/login.js';
import { startDatabase } from '../support/service.js';

const site = 'https://test.signpuddle.org';
const issuer = 'https://login-test.signwriting.org';
const client = 'signpuddle-test';
const cid = '00000000-0000-4000-8000-000000000001';
const eid = '10000000-0000-4000-8000-000000000001';
const entry = '/ar/collections/' + cid + '/entries/' + eid;
const split = entry + '?from=search&q=Flower&mode=exact&layout=reader';
const location = response => response.headers.get('location');
let owner, provider, partner, localIssuer, base;
const start = (path = split, cookie = '', origin = base) => fetch(origin + '/auth/sign-in?returnTo=' + encodeURIComponent(path), {
  redirect: 'manual', headers: { cookie },
});

before(async t => {
  t.after(() => owner?.end());
  t.after(() => db?.end());
  const { ownerUrl, webUrl } = await startDatabase(t);
  const migrate = () => execFileSync(process.execPath, ['dist/migrate.js'], { env: { DATABASE_URL: ownerUrl } });
  owner = new Client({ connectionString: ownerUrl });
  await owner.connect();
  // Seed an installation with UUID and legacy links before assigning Entry references.
  await owner.query('CREATE TABLE schema_migrations (version integer PRIMARY KEY); INSERT INTO schema_migrations VALUES (24)');
  migrate();
  await owner.query(await readFile('db/demo.sql', 'utf8'));
  await owner.query('DELETE FROM schema_migrations WHERE version=24');
  migrate();
  await grantWebAccess(owner);
  await owner.query('REVOKE ALL ON entries FROM health_probe; GRANT SELECT (id, entry_reference) ON entries TO health_probe');
  const db = new Pool({ connectionString: webUrl });
  const listen = await httpsFixture(t);
  provider = await login(async (host, app) => {
    localIssuer = await listen(host, app);
    return issuer;
  }, '127.0.0.2', client);
  const request = fetch;
  t.mock.method(globalThis, 'fetch', (url, options) => {
    const target = new URL(url);
    if (target.origin === issuer) return request(localIssuer + target.pathname + target.search, options);
    assert.ok(target.hostname === '127.0.0.1' || target.origin === localIssuer);
    return request(url, options);
  });
  partner = async options => {
    const app = express();
    const origin = await listen('127.0.0.1', app);
    app.use((req, _res, next) => {
      req.headers.host = new URL(site).host;
      next();
    });
    app.use(createApp(db, { SIGNPUDDLE_ORIGIN: site, OIDC_CLIENT_SECRET: 'synthetic-secret', ...options }));
    return origin;
  };
  base = await partner();
});

test('Entry sign-in sends only the client and a pushed request URI to the browser', async () => {
  const response = await start();
  assert.equal(response.status, 303);
  const url = new URL(location(response));
  assert.equal(url.origin + url.pathname, issuer + '/authorize');
  assert.deepEqual([...url.searchParams.keys()].sort(), ['client_id', 'request_uri']);
  assert.equal(url.searchParams.get('client_id'), client);
  assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
  assert.match(response.headers.get('cache-control'), /no-store/);
  const { state, nonce, code_challenge, ...body } = provider.pushes.at(-1);
  for (const random of [state, nonce, code_challenge]) assert.match(random, /^[\w-]{43}$/);
  assert.deepEqual({ ...body }, {
    client_id: client, redirect_uri: site + '/auth/callback', response_type: 'code',
    scope: 'openid profile remember_session', code_challenge_method: 'S256', ui_locales: 'ar', signpuddle: 'read:1',
  });
  const flow = await authorize(response);
  assert.equal(flow.callback.searchParams.get('state'), state);
  assert.equal((await fetch(url, { redirect: 'manual' })).status, 400);
  url.searchParams.set('signpuddle', 'read:2');
  url.searchParams.delete('request_uri');
  assert.equal((await fetch(url, { redirect: 'manual' })).status, 400);
  const result = await flow.finish();
  assert.equal(result.status, 303);
  assert.equal(location(result), split);
  const cookie = sessionCookie(result);
  assert.ok(cookie && !cookie.includes('Max-Age'));
  assert.equal((await fetch(base + '/auth/session', { headers: { cookie: cookie.split(';')[0] } })).status, 200);
  assert.equal((await flow.finish()).status, 400);
});

test('untrusted discovery and failed pushes never send credentials off issuer or fall back to a direct redirect', async () => {
  const push = provider.metadata.pushed_authorization_request_endpoint;
  const authorize = provider.metadata.authorization_endpoint;
  const before = provider.pushes.length;
  try {
    for (const endpoint of [undefined, localIssuer + '/push', issuer + '/unavailable']) {
      provider.metadata.pushed_authorization_request_endpoint = endpoint;
      const response = await start(entry, '', await partner());
      assert.equal(response.status, 503);
      assert.equal(location(response), null);
      assert.equal(response.headers.get('set-cookie'), null);
      assert.equal(provider.pushes.length, before);
    }
    provider.metadata.pushed_authorization_request_endpoint = push;
    provider.metadata.authorization_endpoint = authorize + '?signpuddle=read:42';
    assert.equal((await start(entry, '', await partner())).status, 503);
    assert.equal(provider.pushes.length, before);
  } finally {
    provider.metadata.pushed_authorization_request_endpoint = push;
    provider.metadata.authorization_endpoint = authorize;
  }
});

function sessionCookie(result) {
  return result.headers.getSetCookie().find(value => value.startsWith('__Host-signpuddle='));
}

async function authorize(response, cookie = '', origin = base) {
  assert.equal(response.status, 303);
  const redirect = await fetch(location(response), { redirect: 'manual' });
  const callback = new URL(location(redirect));
  assert.equal(callback.origin + callback.pathname, site + '/auth/callback');
  const binding = response.headers.get('set-cookie').split(';')[0];
  return {
    callback, binding,
    finish: (previous = cookie, browser = binding) => fetch(origin + callback.pathname + callback.search, {
      headers: { cookie: browser + '; ' + previous }, redirect: 'manual',
    }),
  };
}

test('existing and new Entries keep distinct decimal references across edits and equal legacy IDs', async () => {
  const other = cid.slice(0, -1) + '2';
  await owner.query('ALTER TABLE entries ALTER COLUMN entry_reference RESTART WITH 9007199254740993');
  const { rows: [newEntry] } = await owner.query(`
    INSERT INTO entries (collection_id, sign, legacy_sid) SELECT $1, sign, legacy_sid FROM entries WHERE id=$2
    RETURNING id`, [other, eid]);
  const path = '/pt-BR/collections/' + other + '/entries/' + newEntry.id;
  for (const [target, context] of [[entry, 'read:1'], [path, 'read:9007199254740993']]) {
    assert.equal((await start(target)).status, 303);
    assert.equal(provider.pushes.at(-1).signpuddle, context);
    await owner.query("UPDATE entries SET text='Edited Entry' WHERE id=$1", [target.split('/').at(-1)]);
    assert.equal((await start(target)).status, 303);
    assert.equal(provider.pushes.at(-1).signpuddle, context);
    assert.match(await (await fetch(base + target)).text(), /Edited Entry/);
  }
  const count = provider.pushes.length;
  await owner.query('UPDATE collections SET public_level=0 WHERE id=$1', [other]);
  for (const target of [path, entry.replace(eid, newEntry.id), entry.replace(cid, other)]) {
    const denied = await start(target);
    assert.equal(denied.status, 404);
    assert.equal(location(denied), null);
    assert.doesNotMatch(await denied.text(), /Edited Entry|9007199254740993/);
  }
  assert.equal(provider.pushes.length, count);
});

async function attempt(path = split, cookie = '', origin = base) {
  return authorize(await start(path, cookie, origin), cookie, origin);
}

async function sessionState() {
  return (await owner.query(`SELECT s.id, st.closing_at FROM partner_sessions s
    LEFT JOIN partner_session_status st ON st.session_id=s.id ORDER BY s.id`)).rows;
}

async function rejected(flow, status, cookie, expected) {
  expected ??= await sessionState();
  const result = await flow.finish(cookie);
  assert.equal(result.status, status);
  assert.equal(location(result), null);
  assert.equal(sessionCookie(result), undefined);
  assert.equal((await flow.finish()).status, 400);
  assert.deepEqual(await sessionState(), expected);
}

test('a pushed callback rejects ambiguity, swapped browsers, mismatched UserInfo and expired authorization', async () => {
  for (const key of ['state', 'iss', 'code', 'error']) {
    const flow = await attempt();
    flow.callback.searchParams.append(key, 'other');
    await rejected(flow, 400);
  }
  const flow = await attempt();
  const other = await attempt();
  assert.equal((await flow.finish('', other.binding)).status, 400);
  provider.response.profile = { sub: '9a3efced-f923-4646-8453-21ea37760e27' };
  try {
    await rejected(flow, 400);
  } finally {
    delete provider.response.profile;
  }
  await owner.query(`UPDATE auth_transactions SET expires_at=clock_timestamp()
    WHERE state_digest=sha256(convert_to($1, 'UTF8'))`, [other.callback.searchParams.get('state')]);
  await rejected(other, 400);
});

test('an Entry attempt cannot change destination or replace a session closed during UserInfo', async () => {
  const prior = await sessionState();
  const visitor = await attempt();
  const cookie = sessionCookie(await (await attempt()).finish()).split(';')[0];
  await rejected(visitor, 403, cookie);
  const swapped = await attempt(entry, cookie);
  await rejected(swapped, 403, '');

  const changed = await attempt();
  await owner.query(`UPDATE auth_transactions SET return_path='/en/'
    WHERE state_digest=sha256(convert_to($1, 'UTF8'))`, [changed.callback.searchParams.get('state')]);
  await rejected(changed, 403);

  const pending = await attempt(entry, cookie);
  const page = await fetch(base + '/auth/session', { headers: { cookie } });
  const csrf = /name="csrf" value="([\w-]+)"/.exec(await page.text())[1];
  provider.response.onUserInfo = async () => {
    const logout = await fetch(base + '/auth/sign-out', {
      method: 'POST', headers: { origin: site, cookie }, redirect: 'manual', body: new URLSearchParams({ csrf }),
    });
    assert.equal(logout.status, 303);
  };
  try {
    await rejected(pending, 403, cookie, prior);
    assert.equal((await fetch(base + '/auth/session', { headers: { cookie } })).status, 401);
  } finally {
    delete provider.response.onUserInfo;
  }
});

test('success and cancellation restore the local reading anchor only after checking the response issuer and state', async () => {
  const path = entry + '?from=search&type=symbol&q=100&layout=reader&hit=signtext-2';
  const cancel = async () => {
    const flow = await attempt(path);
    flow.callback.searchParams.delete('code');
    flow.callback.searchParams.set('error', 'access_denied');
    return flow;
  };
  for (const key of ['state', 'iss', 'error']) {
    const invalid = await cancel();
    invalid.callback.searchParams.append(key, 'other');
    await rejected(invalid, 400);
  }
  const wrong = await cancel();
  wrong.callback.searchParams.set('iss', localIssuer);
  await rejected(wrong, 400);
  const prior = await sessionState();
  const cancelled = await cancel();
  const response = await cancelled.finish();
  assert.equal(sessionCookie(response), undefined);
  assert.equal(location(response), path + '#signtext-2');
  assert.equal((await cancelled.finish()).status, 400);
  assert.deepEqual(await sessionState(), prior);
  const success = await (await attempt(path)).finish();
  assert.equal(location(success), path + '#signtext-2');
  assert.ok(sessionCookie(success));
});

test('a Saved Split hit keeps its anchor but drops a visit-only selection from both Back links', async () => {
  const origin = await partner();
  const other = '10000000-0000-4000-8000-000000000099';
  const query = '?from=search&type=symbol&q=100&list=saved&frequency=base&returnPage=1';
  const focus = '&focus=spatial.S100&hit=sign-1';
  const flow = await attempt(entry + query + '&returnSelected=' + other + '&returnHit=sign-1' + focus, '', origin);
  const result = await flow.finish();
  assert.equal(location(result), entry + query + focus + '#sign-1');
  const headers = { cookie: sessionCookie(result).split(';')[0] };
  const detail = await fetch(origin + location(result), { headers });
  const back = (await detail.text()).match(/rel="up" href="([^"]+)"/)[1].replaceAll('&amp;', '&');
  const report = await fetch(origin + back, { headers });
  assert.equal(report.status, 200);
  assert.doesNotMatch(await report.text(), new RegExp(other));
});

const renewal = { OIDC_ALLOW_RENEWAL: 'true', PARTNER_TOKEN_KEY: randomBytes(32).toString('base64url') };

test('only approved renewal requests consent and the authenticated grant determines persistence', async () => {
  const origin = await partner(renewal);
  provider.response.renew = true;
  try {
    for (const [scope, remembered, renewable] of [
      ['openid profile remember_session_extra', false, false],
      ['openid profile remember_session offline_access', true, true],
    ]) {
      const flow = await attempt(entry, '', origin);
      assert.equal(provider.pushes.at(-1).scope, 'openid profile remember_session offline_access');
      assert.equal(provider.pushes.at(-1).prompt, 'consent');
      provider.response.scope = scope;
      const response = await flow.finish();
      const cookie = sessionCookie(response);
      assert.equal(cookie.includes('Max-Age'), remembered);
      const { rows: [session] } = await owner.query(`SELECT refresh_ciphertext FROM partner_sessions
        WHERE handle_digest=sha256(convert_to($1, 'UTF8'))`, [cookie.split(';')[0].split('=')[1]]);
      assert.equal(!!session.refresh_ciphertext, renewable);
      if (renewable) assert.ok(!session.refresh_ciphertext.includes(provider.lastIssued));
    }
  } finally {
    delete provider.response.scope;
    delete provider.response.renew;
  }
});

test('localized readers keep visit bookmarks through cancellation and return signed in after consent', async t => {
  const reader = await partner(renewal);
  const hosts = ['MAP test.signpuddle.org ' + new URL(reader).host, 'MAP login-test.signwriting.org ' + new URL(localIssuer).host];
  const browser = await chromium.launch({ args: ['--no-proxy-server', '--host-resolver-rules=' + hosts.join(', ')] });
  t.after(() => browser.close());
  provider.response.interactive = true;
  t.after(() => { delete provider.response.interactive; });
  for (const javaScriptEnabled of [false, true]) {
    for (const [locale, signIn, session, add, remove, unavailable] of [
      ['en', 'Sign in', 'My session', 'Save for this visit', 'Remove from this visit', 'Service unavailable'],
      ['pt-BR', 'Entrar', 'Minha sessão', 'Salvar nesta visita', 'Remover desta visita', 'Serviço indisponível'],
      ['ar', 'تسجيل الدخول', 'جلستي', 'حفظ لهذه الزيارة', 'إزالة من هذه الزيارة', 'الخدمة غير متاحة'],
    ]) {
      const page = await browser.newPage({ javaScriptEnabled, hasTouch: true, ignoreHTTPSErrors: true });
      page.setDefaultTimeout(5000);
      const url = site + split.replace('/ar/', '/' + locale + '/');
      const loginLink = page.getByRole('link', { name: signIn, exact: true });
      const authorizations = [];
      page.on('request', request => {
        if (request.url().startsWith(issuer + '/authorize')) authorizations.push(request);
      });
      await page.goto(url);
      await page.getByRole('button', { name: add }).click();
      await page.getByRole('button', { name: remove }).waitFor();
      for (const [width, height, outcome] of [[390, 844, 'cancel'], [768, 1024, 'decline'], [1440, 900, 'allow']]) {
        await page.setViewportSize({ width, height });
        assert.equal(await page.locator('html').getAttribute('dir'), locale === 'ar' ? 'rtl' : 'ltr');
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        await loginLink.focus();
        assert.ok(await loginLink.evaluate(link => link.matches(':focus') && link.getBoundingClientRect().height >= 44));
        await page.keyboard.press('Enter');
        await page.getByRole('button', { name: 'Continue' }).waitFor();
        assert.equal(new URL(page.url()).origin, issuer);
        assert.equal(provider.pushes.at(-1).ui_locales, locale);
        if (outcome !== 'cancel') await page.getByRole('button', { name: 'Continue' }).click();
        await page.getByRole('button', { name: outcome === 'allow' ? 'Allow' : 'Cancel' }).click();
        await page.waitForURL(url);
        assert.equal(await page.locator('html').getAttribute('lang'), locale);
        assert.match(await page.getByRole('heading', { level: 1 }).innerText(), /Flower/);
        const signedIn = outcome === 'allow';
        assert.equal((await page.context().cookies(site)).some(c => c.name === '__Host-signpuddle'), signedIn);
        if (signedIn) await page.getByRole('link', { name: session, exact: true }).waitFor();
        else await page.getByRole('button', { name: remove }).waitFor();
      }
      assert.equal(authorizations.length, 3);
      for (const request of authorizations) {
        assert.equal(request.headers().referer, undefined);
        assert.deepEqual([...new URL(request.url()).searchParams.keys()].sort(), ['client_id', 'request_uri']);
      }
      await page.context().clearCookies();
      provider.response.pushUnavailable = true;
      try {
        await page.goto(url);
        await loginLink.click();
        const feedback = page.getByRole('heading', { name: unavailable });
        await feedback.waitFor();
        assert.ok(await feedback.evaluate(el => el.matches(':focus') && el.getBoundingClientRect().width <= innerWidth));
      } finally {
        delete provider.response.pushUnavailable;
      }
      await page.close();
    }
  }
});

test('a private Entry requires a current Collection Grant before each push', async t => {
  const origin = await partner();
  const cookie = sessionCookie(await (await attempt(entry, '', origin)).finish()).split(';')[0];
  const page = await fetch(origin + '/auth/session', { headers: { cookie } });
  const actor = /<bdi>([a-f0-9-]{36})<\/bdi>/.exec(await page.text())[1];
  await owner.query('UPDATE collections SET public_level=0 WHERE id=$1', [cid]);
  t.after(() => owner.query('UPDATE collections SET public_level=1 WHERE id=$1', [cid]));
  await owner.query(`INSERT INTO collection_grants (collection_id, principal_id, level, grantor_id, origin)
    VALUES ($1, $2, 1, $2, 'manual')`, [cid, actor]);
  const count = provider.pushes.length;
  assert.equal((await start(entry, '', origin)).status, 404);
  assert.equal((await start(entry, cookie, origin)).status, 303);
  assert.equal(provider.pushes.at(-1).signpuddle, 'read:1');
  await owner.query('DELETE FROM collection_grants WHERE collection_id=$1 AND principal_id=$2', [cid, actor]);
  assert.equal((await start(entry, cookie, origin)).status, 404);
  assert.equal(provider.pushes.length, count + 1);
});

test('authorization expiring during UserInfo rolls back rotation and keeps the initiating session usable', async t => {
  const origin = await partner();
  const cookie = sessionCookie(await (await attempt(entry, '', origin)).finish()).split(';')[0];
  const flow = await attempt(entry, cookie, origin);
  const { rows: [deadline] } = await owner.query(`UPDATE auth_transactions
    SET expires_at=clock_timestamp()+interval '1 second' WHERE state_digest=sha256(convert_to($1, 'UTF8'))
    RETURNING expires_at`, [flow.callback.searchParams.get('state')]);
  let reachedUserInfo = false;
  provider.response.onUserInfo = async () => {
    reachedUserInfo = true;
    await owner.query('SELECT pg_sleep_until($1)', [deadline.expires_at]);
  };
  t.after(() => { delete provider.response.onUserInfo; });
  await rejected(flow, 400);
  assert.ok(reachedUserInfo);
  assert.equal((await fetch(origin + '/auth/session', { headers: { cookie } })).status, 200);
});
