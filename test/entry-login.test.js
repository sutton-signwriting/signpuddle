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
import { clickAndNavigate, navigate, tapAndNavigate } from '../support/navigation.js';
import { startDatabase } from '../support/service.js';
import { roses } from '../support/roses.js';

const site = 'https://test.signpuddle.org';
const issuer = 'https://login-test.signwriting.org';
const client = 'signpuddle-test';
const cid = '00000000-0000-4000-8000-000000000001';
const eid = '10000000-0000-4000-8000-000000000001';
const entry = '/ar/collections/' + cid + '/entries/' + eid;
const split = entry + '?from=search&q=Flower&mode=exact&layout=reader';
const location = response => response.headers.get('location');
let owner, ownerUrl, provider, partner, localIssuer, base;
const start = (path = split, cookie = '', origin = base) => fetch(origin + '/auth/sign-in?returnTo=' + encodeURIComponent(path), {
  redirect: 'manual', headers: { cookie },
});

before(async t => {
  t.after(() => owner?.end());
  t.after(() => db?.end());
  const database = await startDatabase(t);
  ownerUrl = database.ownerUrl;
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
  const db = new Pool({ connectionString: database.webUrl });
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

test('a Saved Split hit keeps its visit anchor and drops an unavailable selection from both Back links', async () => {
  const origin = await partner();
  const other = '10000000-0000-4000-8000-000000000099';
  const query = '?from=search&type=symbol&q=100&list=saved&frequency=base&returnPage=1';
  const focus = '&focus=spatial.S100&hit=sign-1';
  const visit = await fetch(origin + entry);
  const cookie = visit.headers.getSetCookie().find(c => c.startsWith('__Host-signpuddle-visit=')).split(';')[0];
  const action = entry + '/bookmark';
  const values = bookmarkValues(await visit.text(), action);
  assert.equal((await submitSave({ origin, cookie, action, values })).status, 303);
  const page = await fetch(origin + entry + query + '&returnSelected=' + other + '&returnHit=sign-1' + focus, {
    headers: { cookie },
  });
  const html = await page.text();
  assert.ok(!html.includes(other));
  const link = html.match(/href="(\/auth\/sign-in[^"]+)"/)[1];
  const flow = await attempt(new URL(link, site).searchParams.get('returnTo'), cookie, origin);
  const result = await flow.finish();
  assert.equal(location(result), entry + query.replace('list=saved', 'list=visit') + focus + '#sign-1');
  const headers = { cookie: cookie + '; ' + sessionCookie(result).split(';')[0] };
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

async function interactiveReader(t) {
  const reader = await partner(renewal);
  const hosts = ['MAP test.signpuddle.org ' + new URL(reader).host, 'MAP login-test.signwriting.org ' + new URL(localIssuer).host];
  const browser = await chromium.launch({ args: ['--no-proxy-server', '--host-resolver-rules=' + hosts.join(', ')] });
  t.after(() => browser.close());
  provider.response.interactive = true;
  t.after(() => { delete provider.response.interactive; });
  return browser;
}

async function openLogin(page, enhanced, activate) {
  if (!enhanced) {
    await navigate(page, activate);
    return page;
  }
  const [popup] = await Promise.all([page.context().waitForEvent('page', { timeout: 5000 }), activate()]);
  popup.setDefaultTimeout(5000);
  await popup.waitForURL(url => url.protocol === 'https:');
  const waiting = page.getByRole('dialog');
  assert.ok(await waiting.evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight
    && el.querySelector('button') === document.activeElement && el.querySelector('a').offsetHeight >= 44));
  return popup;
}

async function returnFromLogin(page, login, choice, url) {
  await Promise.all([
    login === page || login.waitForEvent('close'),
    navigate(page, () => login.getByRole('button', { name: choice }).click()),
  ]);
  await page.waitForURL(url);
}

test('localized readers keep visit bookmarks through cancellation and return signed in after consent', async t => {
  const browser = await interactiveReader(t);
  for (const javaScriptEnabled of [false, true]) {
    for (const [locale, signIn, session, add, remove, unavailable] of [
      ['en', 'Sign in', 'My session', 'Save', 'Saved for this visit', 'Service unavailable'],
      ['pt-BR', 'Entrar', 'Minha sessão', 'Salvar', 'Salva nesta visita', 'Serviço indisponível'],
      ['ar', 'تسجيل الدخول', 'جلستي', 'حفظ', 'تم الحفظ لهذه الزيارة', 'الخدمة غير متاحة'],
    ]) {
      const page = await browser.newPage({ javaScriptEnabled, hasTouch: true, ignoreHTTPSErrors: true });
      page.setDefaultTimeout(5000);
      const url = site + split.replace('/ar/', '/' + locale + '/');
      const loginLink = page.getByRole('link', { name: signIn, exact: true });
      const authorizations = [];
      page.context().on('request', request => {
        if (request.url().startsWith(issuer + '/authorize')) authorizations.push(request);
      });
      await page.goto(url);
      await clickAndNavigate(page.getByRole('button', { name: add }));
      await page.getByRole('button', { name: remove }).waitFor();
      for (const [width, height, outcome] of [[390, 844, 'cancel'], [768, 1024, 'decline'], [1440, 900, 'allow']]) {
        await page.setViewportSize({ width, height });
        assert.equal(await page.locator('html').getAttribute('dir'), locale === 'ar' ? 'rtl' : 'ltr');
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        await loginLink.focus();
        assert.ok(await loginLink.evaluate(link => link.matches(':focus') && link.getBoundingClientRect().height >= 44));
        const login = await openLogin(page, javaScriptEnabled, () => page.keyboard.press('Enter'));
        await login.getByRole('button', { name: 'Continue' }).waitFor();
        assert.equal(new URL(login.url()).origin, issuer);
        assert.equal(provider.pushes.at(-1).ui_locales, locale);
        if (outcome !== 'cancel') await clickAndNavigate(login.getByRole('button', { name: 'Continue' }));
        await returnFromLogin(page, login, outcome === 'allow' ? 'Allow' : 'Cancel', url);
        assert.equal(await page.locator('html').getAttribute('lang'), locale);
        assert.match(await page.getByRole('heading', { level: 1 }).innerText(), /Flower/);
        const signedIn = outcome === 'allow';
        assert.equal((await page.context().cookies(site)).some(c => c.name === '__Host-signpuddle'), signedIn);
        if (signedIn) await page.getByRole('link', { name: session, exact: true }).waitFor();
        else await page.getByRole('button', { name: remove }).waitFor();
        assert.equal(await page.locator(':focus').innerText(), signedIn ? session : signIn);
        await saves(0);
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
        const login = await openLogin(page, javaScriptEnabled, () => loginLink.click());
        const feedback = login.getByRole('heading', { name: unavailable });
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

async function startSave(path = split, origin = base) {
  const page = await fetch(origin + path);
  const link = /href="([^"]+)">تسجيل الدخول للحفظ<\/a>/.exec(await page.text());
  assert.ok(link, 'The visitor can choose Sign in to save on the Entry');
  return fetch(origin + link[1].replaceAll('&amp;', '&'), { redirect: 'manual' });
}

test('Sign in to save pushes only the authorized Entry number as task context', async () => {
  const response = await startSave();
  assert.equal(response.status, 303);
  assert.deepEqual([...new URL(location(response)).searchParams.keys()].sort(), ['client_id', 'request_uri']);
  const { state, nonce, code_challenge, ...body } = provider.pushes.at(-1);
  for (const random of [state, nonce, code_challenge]) assert.match(random, /^[\w-]{43}$/);
  assert.deepEqual(body, {
    client_id: client, redirect_uri: site + '/auth/callback', response_type: 'code',
    scope: 'openid profile remember_session', code_challenge_method: 'S256', ui_locales: 'ar', signpuddle: 'save:1',
  });
});

async function returnSave(path = split, origin = base) {
  const flow = await authorize(await startSave(path, origin), '', origin);
  return finishSave(flow, origin);
}

async function finishSave(flow, origin = base) {
  const response = await flow.finish();
  assert.equal(response.status, 303);
  const cookie = sessionCookie(response).split(';')[0];
  const read = async route => {
    const page = await fetch(origin + route, { headers: { cookie } });
    assert.equal(page.status, 200);
    return page.text();
  };
  return { cookie, origin, read, path: location(response) };
}

function bookmarkValues(html, action) {
  const form = html.split('action="' + action + '"')[1]?.split('</form>')[0];
  assert.ok(form, 'Expected a bookmark form for ' + action);
  return Object.fromEntries(Array.from(form.matchAll(/name="(\w+)" value="([^"]*)"/g),
    ([, key, value]) => [key, value.replaceAll('&amp;', '&')]));
}

async function saveForm(reader, path = reader.path) {
  const html = await reader.read(path);
  const action = entry + '/save';
  const values = bookmarkValues(html, action);
  return { ...reader, html, action, values };
}

function submitSave({ origin, cookie, action, values }, source = site) {
  return fetch(origin + action, {
    method: 'POST', headers: { origin: source, cookie }, body: new URLSearchParams(values), redirect: 'manual',
  });
}

async function saves(count) {
  assert.equal((await owner.query('SELECT FROM saved_entries')).rowCount, count);
}

test('a returned save keeps the localized hit and requires one explicit confirmation even across tabs', async t => {
  t.after(() => owner.query('DELETE FROM saved_entries'));
  const path = entry + '?from=search&type=symbol&q=100&layout=reader&hit=signtext-2';
  const reader = await returnSave(path);
  assert.equal(reader.path, path + '#signtext-2');
  const form = await saveForm(reader);
  assert.equal(form.values.change, 'confirm');
  assert.match(form.html, /حفظ في الحساب/);
  const list = '/ar/collections/' + cid;
  assert.doesNotMatch(await reader.read(list + '?list=saved'), /Flower/);
  assert.doesNotMatch(await reader.read(list + '?layout=reader&selected=' + eid), /name="change" value="add"/);
  await saves(0);
  const results = await Promise.all([submitSave(form), submitSave(form)]);
  assert.deepEqual(results.map(r => r.status).sort(), [303, 403]);
  const success = results.find(r => r.status === 303);
  assert.equal(location(success), reader.path);
  assert.match(await reader.read(list + '?list=saved'), /Flower/);
  assert.equal((await submitSave(form)).status, 403);
  await saves(1);
});

test('an expired save at Login keeps the session and restarts without saving or reauthorizing', async t => {
  t.after(() => owner.query('DELETE FROM saved_entries'));
  const origin = await partner();
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 60_000 });
  const flow = await authorize(await startSave(split, origin), '', origin);
  const pushes = provider.pushes.length;
  t.mock.timers.tick(599_999);
  const reader = await finishSave(flow, origin);
  assert.equal(reader.path, split);
  const restart = await saveForm(reader);
  assert.equal(restart.values.change, 'restart');
  assert.match(restart.html, /لم يتم حفظ أي شيء/);
  assert.doesNotMatch(restart.html, /حفظ في الحساب/);
  assert.match(await reader.read('/auth/session'), /<bdi>[a-f0-9-]{36}<\/bdi>/);
  await saves(0);
  assert.equal(location(await submitSave(restart)), split);
  assert.equal((await submitSave(restart)).status, 403);
  assert.equal(provider.pushes.length, pushes);
  await saves(0);
  t.mock.timers.tick(299_999);
  const fresh = await saveForm(reader);
  assert.equal(fresh.values.change, 'confirm');
  t.mock.timers.tick(1);
  assert.equal(location(await submitSave(fresh)), split);
  await saves(0);
  const again = await saveForm(reader);
  assert.equal(again.values.change, 'restart');
  assert.equal(location(await submitSave(again)), split);
  assert.equal((await submitSave(await saveForm(reader))).status, 303);
  await saves(1);
});

async function waitForSave(blocker) {
  for (let count = 0; ; count++) {
    const blocked = await blocker.query('SELECT FROM pg_stat_activity WHERE pg_backend_pid()=ANY(pg_blocking_pids(pid))');
    if (blocked.rowCount) break;
    assert.ok(count < 150, 'Expected a pending account save');
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

test('a pending save expiring during a blocked insert rolls back and its old form cannot confirm a restart', async t => {
  t.after(() => owner.query('DELETE FROM saved_entries'));
  const reader = await returnSave(split, await partner());
  const old = await saveForm(reader);
  await owner.query('BEGIN');
  let response;
  try {
    await owner.query('LOCK TABLE saved_entries IN SHARE MODE');
    response = submitSave(old);
    await waitForSave(owner);
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 301_000 });
  } finally {
    await owner.query('ROLLBACK');
  }
  assert.equal(location(await response), split);
  await saves(0);
  const restart = await saveForm(reader);
  assert.equal(restart.values.change, 'restart');
  assert.equal(location(await submitSave(old)), split);
  assert.equal(location(await submitSave(restart)), split);
  const fresh = await saveForm(reader);
  assert.notEqual(fresh.values.csrf, old.values.csrf);
  assert.equal((await submitSave(old)).status, 403);
  await saves(0);
  assert.equal((await submitSave(fresh)).status, 303);
  await saves(1);
});

test('a pending save rejects substitutions, account changes, revocation and logout without disclosing the Entry', async t => {
  const origin = await partner();
  const reader = await returnSave(split, origin);
  const form = await saveForm(reader);
  const other = await returnSave(entry, origin);
  const denied = async (request, status = 403, source) => {
    const result = await submitSave(request, source);
    assert.equal(result.status, status);
    assert.equal(location(result), null);
    assert.doesNotMatch(await result.text(), /Flower|Jardim|10000000-0000/);
    await saves(0);
  };
  await denied(form, 403, issuer);
  await denied({ ...form, cookie: other.cookie });
  await denied({ ...form, action: entry.slice(0, -1) + '2/save' });
  for (const change of [{ change: 'add' }, { change: 'restart' }, { csrf: 'wrong' }, { path: entry }, { extra: 'yes' }]) {
    await denied({ ...form, values: { ...form.values, ...change } });
  }

  await owner.query('UPDATE collections SET public_level=0 WHERE id=$1', [cid]);
  try {
    await denied(form, 404);
    const hidden = await fetch(origin + entry, { headers: { cookie: reader.cookie } });
    assert.equal(hidden.status, 404);
    assert.doesNotMatch(await hidden.text(), /Flower|Jardim/);
  } finally {
    await owner.query('UPDATE collections SET public_level=1 WHERE id=$1', [cid]);
  }

  const sub = '9a3efced-f923-4646-8453-21ea37760e27';
  provider.response.claims = { sub };
  provider.response.profile = { sub };
  t.after(() => { delete provider.response.claims; delete provider.response.profile; });
  const changed = await (await attempt(entry, reader.cookie, origin)).finish();
  const replacement = sessionCookie(changed).split(';')[0];
  await denied({ ...form, cookie: replacement });
  await denied(form);
  const logout = await other.read('/auth/session');
  const csrf = logout.match(/name="csrf" value="([^"]+)"/)[1];
  const stale = await saveForm(other);
  assert.equal((await submitSave({ ...other, action: '/auth/sign-out', values: { csrf } })).status, 303);
  await denied(stale);
});

test('a pending save cannot outlive authorization or substitute an ordinary read attempt', async t => {
  const origin = await partner();
  const save = async () => authorize(await startSave(split, origin), '', origin);
  const changed = await save();
  await owner.query(`UPDATE auth_transactions SET save_expires_at=NULL
    WHERE state_digest=sha256(convert_to($1, 'UTF8'))`, [changed.callback.searchParams.get('state')]);
  await rejected(changed, 403);
  const early = await save();
  await owner.query(`UPDATE auth_transactions SET expires_at=clock_timestamp()
    WHERE state_digest=sha256(convert_to($1, 'UTF8'))`, [early.callback.searchParams.get('state')]);
  await rejected(early, 400);
  const late = await save();
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 601_000 });
  await rejected(late, 400);
  await saves(0);
});

test('localized returned saves keep visit bookmarks and focus through both cancellations, expiry and confirmation', async t => {
  const browser = await interactiveReader(t);
  t.after(() => { delete provider.response.profile; });
  t.after(() => owner.query('DELETE FROM saved_entries'));
  for (const javaScriptEnabled of [false, true]) {
    for (const [locale, startLabel, visit, bookmarked, restart, expired, confirm, saved] of [
      ['en', 'Sign in to save', 'Save', 'Saved for this visit', 'Start again', 'Nothing was saved',
        'Save to account', 'Saved to your account.'],
      ['pt-BR', 'Entrar para salvar', 'Salvar', 'Salva nesta visita', 'Recomeçar', 'Nada foi salvo',
        'Salvar na conta', 'Entrada salva na sua conta.'],
      ['ar', 'تسجيل الدخول للحفظ', 'حفظ', 'تم الحفظ لهذه الزيارة', 'البدء من جديد', 'لم يتم حفظ أي شيء',
        'حفظ في الحساب', 'تم الحفظ في حسابك.'],
    ]) {
      const page = await browser.newPage({ javaScriptEnabled, hasTouch: true, ignoreHTTPSErrors: true });
      page.setDefaultTimeout(5000);
      const url = site + split.replace('/ar/', '/' + locale + '/');
      const button = name => page.getByRole('button', { name, exact: true });
      const checkFocus = async control => {
        await control.waitFor();
        assert.ok(await control.evaluate(el => el === document.activeElement && el.offsetHeight > 0
          && el.scrollWidth <= el.clientWidth && document.documentElement.scrollWidth <= innerWidth));
      };
      provider.response.profile = { locale: locale === 'ar' ? 'pt-BR' : 'ar' };
      await page.goto(url);
      await tapAndNavigate(button(visit));
      await button(bookmarked).waitFor();
      const [bookmark] = (await page.context().cookies(site)).filter(c => c.name === '__Host-signpuddle-visit');
      for (const [width, height, outcome] of [[390, 844, 'cancel'], [768, 1024, 'decline'], [1440, 900, 'allow']]) {
        await page.setViewportSize({ width, height });
        const link = page.getByRole('link', { name: startLabel, exact: true });
        await link.focus();
        await checkFocus(link);
        const y = await page.evaluate(() => scrollY);
        const login = await openLogin(page, javaScriptEnabled, () => page.keyboard.press('Enter'));
        await login.getByRole('button', { name: 'Continue' }).waitFor();
        assert.equal(new URL(login.url()).origin, issuer);
        const pushed = provider.pushes.at(-1);
        assert.equal(pushed.signpuddle, 'save:1');
        assert.equal(pushed.ui_locales, locale);
        if (outcome !== 'cancel') await tapAndNavigate(login.getByRole('button', { name: 'Continue' }));
        if (outcome === 'allow') {
          await owner.query(`UPDATE auth_transactions SET save_expires_at=clock_timestamp()
            WHERE state_digest=sha256(convert_to($1, 'UTF8'))`, [pushed.state]);
        }
        await returnFromLogin(page, login, outcome === 'allow' ? 'Allow' : 'Cancel', url);
        if (outcome !== 'allow') {
          await checkFocus(link);
          if (javaScriptEnabled) await page.waitForFunction(expected => scrollY === expected, y);
        }
        assert.equal(await page.locator('html').getAttribute('lang'), locale);
        assert.equal(await page.locator('html').getAttribute('dir'), locale === 'ar' ? 'rtl' : 'ltr');
        const cookies = await page.context().cookies(site);
        assert.equal(cookies.find(c => c.name === bookmark.name).value, bookmark.value);
        assert.equal(cookies.some(c => c.name === '__Host-signpuddle'), outcome === 'allow');
        if (outcome !== 'allow') await button(bookmarked).waitFor();
        await saves(0);
      }
      for (const label of [restart, confirm]) {
        await button(label).waitFor();
        const feedback = page.getByRole('status').filter({ visible: true });
        if (label === restart) assert.ok((await feedback.innerText()).includes(expired));
        for (const [width, height] of [[390, 844], [768, 1024], [1440, 900]]) {
          await page.setViewportSize({ width, height });
          await checkFocus(feedback);
          assert.ok(await button(label).evaluate(el => el.offsetHeight >= 44 && el.scrollWidth <= el.clientWidth));
        }
        await page.keyboard.press('Tab');
        await checkFocus(button(label));
        await saves(0);
        await navigate(page, () => page.keyboard.press('Enter'));
      }
      await page.getByText(saved, { exact: true }).waitFor();
      await saves(1);
      await clickAndNavigate(page.locator('a[rel=up]'));
      assert.ok(page.url().endsWith('/search?q=Flower&mode=exact&selected=' + eid + '&layout=reader#card-' + eid));
      await page.goBack();
      await page.getByText(saved, { exact: true }).waitFor();
      await page.close();
      await owner.query('DELETE FROM saved_entries');
    }
  }
});

test('a returned save and cancellation both preserve the selected page of a filtered word search', async t => {
  const collection = '/ar/collections/' + cid;
  const items = await roses(t, owner, collection, 13);
  const last = items[12];
  const selected = last.split('/').at(-1);
  const filters = 'q=Rose&mode=prefix&spoken=en&topic=Garden&sort=asc';
  const path = last + '?from=search&' + filters + '&page=2&layout=columns';
  const back = collection + '/search?' + filters + '&selected=' + selected + '&page=2&layout=columns#card-' + selected;
  const origin = await partner();
  const cancel = await authorize(await startSave(path, origin), '', origin);
  cancel.callback.searchParams.delete('code');
  cancel.callback.searchParams.set('error', 'access_denied');
  const before = await sessionState();
  const result = await cancel.finish();
  assert.equal(location(result), path);
  assert.deepEqual(await sessionState(), before);
  const reader = await returnSave(path, origin);
  assert.equal(reader.path, path);
  for (const html of [await (await fetch(origin + location(result))).text(), await reader.read(reader.path)]) {
    assert.equal(/rel="up" href="([^"]+)"/.exec(html)[1].replaceAll('&amp;', '&'), back);
  }
  assert.match(await reader.read(back), /Rose 013/);
  await saves(0);
});

test('an existing account save can be removed from Saved while a returned save is pending', async t => {
  t.after(() => owner.query('DELETE FROM saved_entries'));
  const origin = await partner();
  const returning = await returnSave(split, origin);
  const stale = await saveForm(returning);
  const other = await returnSave(entry, origin);
  assert.equal((await submitSave(await saveForm(other))).status, 303);
  const saved = '/ar/collections/' + cid + '?list=saved';
  const remove = await saveForm(returning, saved);
  assert.equal(remove.values.change, 'remove');
  assert.equal((await submitSave(remove)).status, 303);
  await saves(0);
  assert.doesNotMatch(await returning.read(saved), /Flower/);
  assert.equal((await submitSave(stale)).status, 403);
  await saves(0);
});

test('a pending save uses the database deadline when the application clock lags', async t => {
  const origin = await partner();
  const reader = await returnSave(split, origin);
  await owner.query(`UPDATE partner_sessions SET save_expires_at=clock_timestamp()
    WHERE handle_digest=sha256(convert_to($1, 'UTF8'))`, [reader.cookie.split('=')[1]]);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() - 30_000 });
  const expired = await saveForm(reader);
  assert.equal(expired.values.change, 'restart');
  await saves(0);
});

test('a pending save cannot cross its deadline waiting for the final session lock', async t => {
  t.after(() => owner.query('DELETE FROM saved_entries'));
  const status = new Client({ connectionString: ownerUrl });
  await status.connect();
  t.after(() => status.end());
  const reader = await returnSave(split, await partner());
  const form = await saveForm(reader);
  let response;
  await owner.query('BEGIN');
  try {
    await owner.query('LOCK TABLE saved_entries IN SHARE MODE');
    response = submitSave(form);
    await waitForSave(owner);
    await status.query('BEGIN');
    await status.query(`SELECT FROM partner_session_status WHERE session_id=(
      SELECT id FROM partner_sessions WHERE handle_digest=sha256(convert_to($1, 'UTF8'))) FOR UPDATE`,
      [reader.cookie.split('=')[1]]);
    await owner.query('ROLLBACK');
    await waitForSave(status);
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 301_000 });
  } finally {
    await owner.query('ROLLBACK');
    await status.query('ROLLBACK');
  }
  assert.equal(location(await response), split);
  await saves(0);
  assert.equal((await saveForm(reader)).values.change, 'restart');
});

test('a returned save can be confirmed just before the five-minute deadline', async t => {
  t.after(() => owner.query('DELETE FROM saved_entries'));
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 60_000 });
  const reader = await returnSave(split, await partner());
  t.mock.timers.tick(299_999);
  const form = await saveForm(reader);
  assert.equal(form.values.change, 'confirm');
  assert.equal((await submitSave(form)).status, 303);
  await saves(1);
});

test('a returned save on a matched position keeps focus on the hit and shows the saved status', async t => {
  const browser = await interactiveReader(t);
  t.after(() => owner.query('DELETE FROM saved_entries'));
  const path = site + entry + '?from=search&type=symbol&q=100&layout=reader&hit=signtext-2';
  for (const javaScriptEnabled of [false, true]) {
    const page = await browser.newPage({ javaScriptEnabled, ignoreHTTPSErrors: true });
    page.setDefaultTimeout(4000);
    await page.goto(path);
    const login = await openLogin(page, javaScriptEnabled, () => page.getByRole('link', { name: 'تسجيل الدخول للحفظ' }).click());
    await clickAndNavigate(login.getByRole('button', { name: 'Continue' }));
    await returnFromLogin(page, login, 'Allow', path + '#signtext-2');
    assert.equal(await page.locator(':focus').getAttribute('id'), 'signtext-2');
    await saves(0);
    await clickAndNavigate(page.getByRole('button', { name: 'حفظ في الحساب' }));
    await page.getByRole('button', { name: 'إزالة من الحساب' }).waitFor();
    assert.equal(page.url(), path + '#signtext-2');
    assert.equal(await page.locator(':focus').getAttribute('id'), 'signtext-2');
    assert.ok(await page.getByText('تم الحفظ في حسابك.', { exact: true }).isVisible());
    await saves(1);
    await page.close();
    await owner.query('DELETE FROM saved_entries');
  }
});

test('an expired save explains an unchanged existing bookmark and still allows removal', async t => {
  t.after(() => owner.query('DELETE FROM saved_entries'));
  const origin = await partner();
  const earlier = await returnSave(entry, origin);
  assert.equal((await submitSave(await saveForm(earlier))).status, 303);
  const flow = await authorize(await startSave(split, origin), '', origin);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 301_000 });
  const reader = await finishSave(flow, origin);
  const remove = await saveForm(reader);
  assert.match(remove.html, /انتهت مهلة الحفظ. لم يتغير الحفظ السابق/);
  assert.equal(remove.values.change, 'remove');
  await saves(1);
  assert.equal((await submitSave(remove)).status, 303);
  await saves(0);
});

test('a pending save starts with a full five minutes even when the application clock lags', async t => {
  const now = Date.now();
  t.mock.timers.enable({ apis: ['Date'], now: now - 30_000 });
  const reader = await returnSave(split, await partner());
  t.mock.timers.setTime(now + 299_000);
  assert.equal((await saveForm(reader)).values.change, 'confirm');
  await saves(0);
});

test('an isolated Login window leaves the Entry open with keyboard-accessible waiting controls', async t => {
  const browser = await interactiveReader(t);
  const page = await browser.newPage({ ignoreHTTPSErrors: true });
  page.context().setDefaultTimeout(4000);
  const url = site + split.replace('/ar/', '/en/');
  await page.goto(url);
  const start = page.getByRole('link', { name: 'Sign in to save', exact: true });
  await start.focus();
  const [popup] = await Promise.all([
    page.context().waitForEvent('page', { timeout: 3000 }), page.keyboard.press('Enter'),
  ]);
  await popup.getByRole('button', { name: 'Continue' }).waitFor();
  assert.equal(new URL(popup.url()).origin, issuer);
  assert.ok(await popup.evaluate(() => window === top && opener === null));
  assert.equal(page.url(), url);
  const dialog = page.getByRole('dialog', { name: 'Continue in Login' });
  assert.ok(await dialog.isVisible());
  assert.ok(await dialog.getByRole('button', { name: 'Keep reading' }).evaluate(el => el === document.activeElement));
  await page.bringToFront();
  await page.keyboard.press('Escape');
  assert.ok(await start.evaluate(el => el === document.activeElement));
  assert.ok(await dialog.isHidden());
});

test('a closed reader leaves a safe localized return link after the window finishes', async t => {
  const browser = await interactiveReader(t);
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  context.setDefaultTimeout(5000);
  const page = await context.newPage();
  const url = site + split.replace('/ar/', '/pt-BR/');
  await page.goto(url);
  const [popup] = await Promise.all([
    context.waitForEvent('page'), page.getByRole('link', { name: 'Entrar para salvar' }).click(),
  ]);
  await popup.waitForURL(url => url.origin === issuer);
  await clickAndNavigate(popup.getByRole('button', { name: 'Continue' }));
  await popup.clock.install();
  await page.close();
  await clickAndNavigate(popup.getByRole('button', { name: 'Allow' }));
  const back = popup.getByRole('link', { name: 'Voltar à entrada' });
  await back.waitFor();
  await popup.clock.fastForward(2000);
  assert.ok(!popup.isClosed());
  assert.equal(await back.evaluate(el => el.href), url);
  await clickAndNavigate(back);
  await popup.getByRole('button', { name: 'Salvar na conta' }).waitFor();
  assert.equal(popup.url(), url);
  await saves(0);
});

const englishEntry = site + split.replace('/ar/', '/en/');

test('blocked popups, unavailable channels and Use this tab follow the ordinary save link', async t => {
  const browser = await interactiveReader(t);
  for (const mode of ['blocked', 'missing', 'throws', 'same-tab']) {
    const page = await browser.newPage({ ignoreHTTPSErrors: true });
    page.setDefaultTimeout(5000);
    await page.addInitScript(mode => {
      if (mode === 'blocked') window.open = () => null;
      if (mode === 'missing') delete window.BroadcastChannel;
      if (mode === 'throws') window.BroadcastChannel = class {
        constructor() { throw new DOMException('Disabled'); }
      };
    }, mode);
    await page.goto(englishEntry);
    const link = page.getByRole('link', { name: 'Sign in to save' });
    const ordinary = await link.evaluate(el => el.href);
    const requests = [];
    page.on('request', request => {
      if (request.url().startsWith(site + '/auth/sign-in')) requests.push(request.url());
    });
    const login = await openLogin(page, mode === 'same-tab', () => link.click());
    if (login !== page) {
      await login.getByRole('button', { name: 'Continue' }).waitFor();
      await clickAndNavigate(page.getByRole('link', { name: 'Use this tab' }));
    } else {
      assert.equal(page.context().pages().length, 1);
    }
    await clickAndNavigate(page.getByRole('button', { name: 'Continue' }));
    assert.deepEqual(requests, [ordinary]);
    assert.equal(provider.pushes.at(-1).signpuddle, 'save:1');
    await returnFromLogin(page, page, 'Allow', englishEntry);
    await page.getByRole('button', { name: 'Save to account' }).waitFor();
    assert.ok(await page.getByRole('status').filter({ visible: true }).evaluate(el => el === document.activeElement));
    await saves(0);
    await page.context().close();
  }
});

test('a dismissed window cannot sign in, and closing and retrying isolate completion signals', async t => {
  const browser = await interactiveReader(t);
  const page = await browser.newPage({ ignoreHTTPSErrors: true });
  page.setDefaultTimeout(5000);
  const requests = [];
  page.context().on('request', request => requests.push(request));
  await page.goto(englishEntry);
  const start = page.getByRole('link', { name: 'Sign in to save' });
  async function again() {
    const login = await openLogin(page, true, () => start.click());
    await clickAndNavigate(login.getByRole('button', { name: 'Continue' }));
    const url = requests.findLast(request => request.url().startsWith(site + '/auth/sign-in')).url();
    return { login, channel: new URL(url).searchParams.get('window') };
  }
  const first = await again();
  await page.getByRole('button', { name: 'Keep reading' }).click();
  assert.ok(await start.evaluate(el => el === document.activeElement));
  const before = await sessionState();
  await clickAndNavigate(first.login.getByRole('button', { name: 'Allow' }));
  await first.login.getByRole('heading', { name: /Unable to complete/ }).waitFor();
  assert.deepEqual(await sessionState(), before);
  const second = await again();
  await second.login.close();
  await page.getByRole('button', { name: 'Keep reading' }).click();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  assert.ok(await start.evaluate(el => el === document.activeElement));
  const third = await again();
  const channels = [first.channel, second.channel, third.channel];
  assert.equal(new Set(channels).size, 3);
  for (const channel of channels) assert.match(channel, /^[a-f0-9-]{36}$/);
  // Listen from a different SignPuddle window. Neither an old attempt nor
  // a proposed outcome on the current channel can drive the reader.
  await first.login.evaluate(channels => {
    for (const name of channels) {
      const bus = new BroadcastChannel(name);
      bus.postMessage(name === channels[2] ? { signedIn: true, path: '/en/' } : 'finished');
      bus.close();
    }
    window.messages = [];
    window.listener = new BroadcastChannel(channels[2]);
    window.listener.onmessage = e => window.messages.push(e.data);
  }, channels);
  await third.login.evaluate(channel => {
    const bus = new BroadcastChannel(channel);
    bus.postMessage('finished');
    bus.close();
  }, third.channel);
  await page.bringToFront();
  assert.ok(await page.getByRole('dialog').isVisible());
  await returnFromLogin(page, third.login, 'Allow', englishEntry);
  await page.getByRole('button', { name: 'Save to account' }).waitFor();
  assert.deepEqual(await first.login.evaluate(() => window.messages), ['finished']);
  assert.ok(requests.every(request => [site, issuer].includes(new URL(request.url()).origin)));
  for (const request of requests.filter(request => request.method() === 'POST')) {
    if (request.url() === site + '/auth/dismiss-window') {
      assert.equal(request.postData(), null);
    } else {
      assert.equal(new URL(request.url()).origin, issuer);
    }
  }
  await saves(0);
});

test('a competing reader supersedes the old window and the new reader rechecks the session after completion', async t => {
  const browser = await interactiveReader(t);
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  context.setDefaultTimeout(5000);
  const first = await context.newPage();
  await first.goto(englishEntry);
  const older = await openLogin(first, true, () => first.getByRole('link', { name: 'Sign in', exact: true }).click());
  await clickAndNavigate(older.getByRole('button', { name: 'Continue' }));
  const reader = await context.newPage();
  await reader.goto(englishEntry);
  const save = reader.getByRole('link', { name: 'Sign in to save' });
  const latest = await openLogin(reader, true, () => save.click());
  await clickAndNavigate(latest.getByRole('button', { name: 'Continue' }));
  await clickAndNavigate(older.getByRole('button', { name: 'Allow' }));
  await older.getByRole('heading', { name: /Unable to complete/ }).waitFor();
  await first.getByRole('dialog').waitFor({ state: 'hidden' });
  assert.ok(await reader.getByRole('dialog').isVisible());

  // Revoke the returning session between notification and the fresh Entry read.
  let revoked = false;
  await reader.route('**/*', async route => {
    if (!route.request().isNavigationRequest()) return route.continue();
    const handle = (await context.cookies(site)).find(c => c.name === '__Host-signpuddle').value;
    const result = await owner.query(`UPDATE partner_session_status SET closing_at=clock_timestamp()
      WHERE session_id=(SELECT id FROM partner_sessions WHERE handle_digest=sha256(convert_to($1, 'UTF8')))`, [handle]);
    revoked = result.rowCount === 1;
    await route.continue();
  });
  await returnFromLogin(reader, latest, 'Allow', englishEntry);
  assert.ok(revoked);
  assert.ok(await save.evaluate(el => el === document.activeElement));
  assert.equal(await reader.getByRole('button', { name: 'Save to account' }).count(), 0);
  assert.equal(await first.getByRole('link', { name: 'My session' }).count(), 0);
  await saves(0);
});

test('window sign-in rejects missing, substituted and ambiguous browser markers before pushing', async () => {
  const channel = '30e2d9ef-0adb-49ef-b8b4-6dcbd44e651f';
  const marker = '__Host-signpuddle-window=' + channel;
  const pushes = provider.pushes.length;
  const origin = await partner();
  for (const [destination, value, cookie] of [
    [split, channel, ''], [split, channel, marker + '1'], [split, channel + '&window=' + channel, marker],
    [split, 'invalid', '__Host-signpuddle-window=invalid'], ['/en/', channel, marker],
  ]) {
    const response = await fetch(origin + '/auth/sign-in?returnTo=' + encodeURIComponent(destination) + '&window=' + value,
      { headers: { cookie: '__Host-signpuddle-reader=' + randomBytes(32).toString('base64url') + '; ' + cookie }, redirect: 'manual' });
    assert.equal(response.status, 400);
    assert.equal(location(response), null);
    assert.equal(response.headers.get('set-cookie'), null);
  }
  assert.equal(provider.pushes.length, pushes);
});

test('the returning reader keeps visit frequency and drops a stale selection before opening Login', async t => {
  const browser = await interactiveReader(t);
  const page = await browser.newPage({ ignoreHTTPSErrors: true });
  page.setDefaultTimeout(5000);
  const report = site + entry + '?from=search&type=symbol&q=100&list=saved&frequency=base&returnPage=1';
  const selection = '&returnSelected=10000000-0000-4000-8000-000000000099&returnHit=sign-1';
  const focus = '&focus=spatial.S100&hit=sign-1';
  const read = await browser.newPage({ ignoreHTTPSErrors: true });
  read.setDefaultTimeout(5000);
  for (const visitor of [page, read]) {
    await visitor.goto(site + entry);
    await clickAndNavigate(visitor.getByRole('button', { name: 'حفظ' }));
    await visitor.getByRole('button', { name: 'تم الحفظ لهذه الزيارة' }).waitFor();
  }
  const returned = report.replace('list=saved', 'list=visit');
  await read.goto(report + selection + '&focus=spatial.S100');
  await read.getByRole('link', { name: 'تسجيل الدخول', exact: true }).focus();
  await read.evaluate(() => scrollTo(0, 80));
  const reading = await openLogin(read, true, () => read.keyboard.press('Enter'));
  await clickAndNavigate(reading.getByRole('button', { name: 'Continue' }));
  await returnFromLogin(read, reading, 'Allow', returned + '&focus=spatial.S100');
  assert.equal(await read.locator(':focus').innerText(), 'جلستي');
  await read.waitForFunction(() => scrollY === 80);
  await page.goto(report + selection + focus);
  const login = await openLogin(page, true, () => page.getByRole('link', { name: 'تسجيل الدخول', exact: true }).click());
  await clickAndNavigate(login.getByRole('button', { name: 'Continue' }));
  await returnFromLogin(page, login, 'Allow', returned + focus + '#sign-1');
  assert.equal(await page.locator(':focus').getAttribute('id'), 'sign-1');
  assert.doesNotMatch(await page.locator('a[rel=up]').getAttribute('href'), /returnSelected|returnHit/);
});

test('the window return route only redirects to a validated localized Entry', async () => {
  const read = (path, extra = '') => fetch(base + '/auth/entry-return?returnTo=' + encodeURIComponent(path) + extra,
    { redirect: 'manual' });
  for (const path of ['//elsewhere.example', '/auth/callback', '/en/', entry.slice(3), split + '&q=Other']) {
    const denied = await read(path);
    assert.equal(denied.status, 400);
    assert.equal(location(denied), null);
  }
  assert.equal((await read(entry, '&returnTo=' + entry)).status, 400);
  assert.equal((await read(entry, '&task=save')).status, 400);
  const allowed = await read(split);
  assert.equal(allowed.status, 303);
  assert.equal(location(allowed), split);
  assert.match(allowed.headers.get('cache-control'), /no-store/);
  assert.equal(sessionCookie(allowed), undefined);
  await saves(0);
});

function pauseLogin(t, step) {
  const hold = Promise.withResolvers();
  const started = Promise.withResolvers();
  provider.response[step] = () => {
    delete provider.response[step];
    started.resolve();
    return hold.promise;
  };
  t.after(() => { delete provider.response[step]; hold.resolve(); });
  return { reached: started.promise, release: hold.resolve };
}

test('a delayed push cannot overwrite the binding of a retry', async t => {
  const browser = await interactiveReader(t);
  const page = await browser.newPage({ ignoreHTTPSErrors: true });
  page.setDefaultTimeout(5000);
  await page.goto(englishEntry);
  const push = pauseLogin(t, 'onPush');
  const [old] = await Promise.all([
    page.context().waitForEvent('page', { timeout: 5000 }), page.getByRole('link', { name: 'Sign in to save' }).click(),
    push.reached,
  ]);
  await page.getByRole('button', { name: 'Keep reading' }).click();
  const latest = await openLogin(page, true, () => page.getByRole('link', { name: 'Sign in', exact: true }).click());
  await clickAndNavigate(latest.getByRole('button', { name: 'Continue' }));
  push.release();
  await old.getByRole('button', { name: 'Continue' }).waitFor({ timeout: 5000 });
  await returnFromLogin(page, latest, 'Allow', englishEntry);
  await page.getByRole('link', { name: 'My session' }).waitFor();
  assert.equal(await page.getByText('Save this Entry to your account?').count(), 0);
  await saves(0);
});

test('Keep reading during UserInfo prevents session creation and preserves the next attempt', async t => {
  const browser = await interactiveReader(t);
  const page = await browser.newPage({ ignoreHTTPSErrors: true });
  page.setDefaultTimeout(5000);
  await page.goto(englishEntry);
  const start = () => page.getByRole('link', { name: 'Sign in to save' }).click();
  const first = await openLogin(page, true, start);
  await clickAndNavigate(first.getByRole('button', { name: 'Continue' }));
  const before = await sessionState();
  const userInfo = pauseLogin(t, 'onUserInfo');
  const submitting = clickAndNavigate(first.getByRole('button', { name: 'Allow' }));
  await userInfo.reached;
  const [dismissal] = await Promise.all([
    page.waitForResponse(site + '/auth/dismiss-window'),
    page.getByRole('button', { name: 'Keep reading' }).click(),
  ]);
  assert.equal(dismissal.status(), 204);
  userInfo.release();
  await submitting;
  assert.deepEqual(await sessionState(), before);
  assert.ok(!(await page.context().cookies(site)).some(c => c.name === '__Host-signpuddle'));
  const retry = await openLogin(page, true, start);
  await clickAndNavigate(retry.getByRole('button', { name: 'Continue' }));
  await returnFromLogin(page, retry, 'Allow', englishEntry);
  await page.getByRole('button', { name: 'Save to account' }).waitFor();
  await saves(0);
});

test('dismissal requires the reader, origin and current attempt', async () => {
  const origin = await partner();
  const channel = '07dfb096-12b0-44a6-9d0f-12c7a66f4c91';
  const cookie = '__Host-signpuddle-reader=' + randomBytes(32).toString('base64url') + '; __Host-signpuddle-window=' + channel;
  const signIn = await fetch(origin + '/auth/sign-in?returnTo=' + encodeURIComponent(split) + '&window=' + channel,
    { headers: { cookie }, redirect: 'manual' });
  assert.equal(signIn.status, 303);
  const dismiss = headers => fetch(origin + '/auth/dismiss-window', { method: 'POST', headers, redirect: 'manual' });
  for (const headers of [
    { origin: issuer, cookie, 'X-Login-Window': channel },
    { origin: site, 'X-Login-Window': channel },
    { origin: site, cookie },
  ]) {
    const denied = await dismiss(headers);
    assert.equal(denied.status, 403);
    assert.doesNotMatch(await denied.text(), /Flower|07dfb096/);
  }
  const stale = await dismiss({ origin: site, cookie, 'X-Login-Window': '0e08352c-7955-47fc-adb5-aefbe29e4630' });
  assert.equal(stale.status, 204);
  const approved = await fetch(location(signIn), { redirect: 'manual' });
  const callback = new URL(location(approved));
  const result = await fetch(origin + callback.pathname + callback.search, { headers: { cookie }, redirect: 'manual' });
  assert.equal(result.status, 200);
  assert.ok(sessionCookie(result));
  await saves(0);
});

test('only the latest Entry attempt can finish when windows compete with ordinary sign-in', async t => {
  const browser = await interactiveReader(t);
  for (const popupFirst of [true, false]) {
    const context = await browser.newContext({ ignoreHTTPSErrors: true });
    context.setDefaultTimeout(5000);
    const reader = await context.newPage();
    const ordinary = await context.newPage();
    await ordinary.addInitScript(() => { window.open = () => null; });
    await reader.goto(englishEntry);
    await ordinary.goto(englishEntry);
    async function begin(enhanced) {
      const page = enhanced ? reader : ordinary;
      const login = await openLogin(page, enhanced, () => page.getByRole('link', { name: 'Sign in to save' }).click());
      await clickAndNavigate(login.getByRole('button', { name: 'Continue' }));
      return login;
    }
    const before = await sessionState();
    const older = await begin(popupFirst);
    const latest = await begin(!popupFirst);
    await clickAndNavigate(older.getByRole('button', { name: 'Allow' }));
    assert.deepEqual(await sessionState(), before);
    await older.getByRole('heading', { name: /Unable to complete/ }).waitFor();
    await returnFromLogin(popupFirst ? ordinary : reader, latest, 'Allow', englishEntry);
    await (popupFirst ? ordinary : reader).getByRole('button', { name: 'Save to account' }).waitFor();
    await saves(0);
    await context.close();
  }
});

async function beginTask(browser, javaScriptEnabled, locale, label) {
  const context = await browser.newContext({ javaScriptEnabled, ignoreHTTPSErrors: true });
  return openTask(await context.newPage(), javaScriptEnabled, locale, label);
}

async function openTask(page, javaScriptEnabled, locale, label) {
  page.setDefaultTimeout(5000);
  const url = site + split.replace('/ar/', '/' + locale + '/');
  await page.goto(url);
  await page.getByRole('link', { name: label, exact: true }).focus();
  const login = await openLogin(page, javaScriptEnabled, () => page.keyboard.press('Enter'));
  await login.getByRole('button', { name: 'Continue' }).waitFor();
  assert.equal(new URL(login.url()).origin, issuer);
  const pushed = provider.pushes.at(-1);
  assert.equal(pushed.ui_locales, locale);
  assert.equal(pushed.signpuddle, 'save:1');
  return { page, login, url, pushed };
}

async function register(login, email) {
  await clickAndNavigate(login.getByRole('button', { name: 'Create account' }));
  await login.getByLabel('Email').fill(email);
  await login.getByLabel('Password').fill('synthetic first password');
  await clickAndNavigate(login.getByRole('button', { name: 'Create account' }));
  assert.match(await login.locator('body').innerText(), /Entry 1 · test\.signpuddle\.org/);
  const code = latestMailFor(email).match(/\b\d{6}\b/)[0];
  await login.getByLabel('Verification code').fill('000000');
  await clickAndNavigate(login.getByRole('button', { name: 'Verify email' }));
  assert.doesNotMatch(await login.content(), /HistoricalWriter|DeferredWriter/);
  assert.equal(provider.interactions.accounts.has(email), false);
  await login.getByLabel('Verification code').fill(code);
  await clickAndNavigate(login.getByRole('button', { name: 'Verify email' }));
}

async function checkSubject(page, subject) {
  const session = await page.context().newPage();
  assert.equal((await session.goto(site + '/auth/session')).status(), 200);
  const { rows: [principal] } = await owner.query('SELECT id FROM principals WHERE issuer=$1 AND subject=$2', [issuer, subject]);
  const id = session.getByText(principal.id, { exact: true });
  assert.ok(await id.isHidden());
  await session.locator('main summary').press('Enter');
  await id.waitFor({ timeout: 3000 });
  await session.close();
}

const tasks = [
  { locale: 'pt-BR', start: 'Entrar para salvar', confirm: 'Salvar na conta', saved: 'Entrada salva na sua conta.', feedback: 'Salvar esta entrada na sua conta?' },
  { locale: 'ar', start: 'تسجيل الدخول للحفظ', confirm: 'حفظ في الحساب', saved: 'تم الحفظ في حسابك.', feedback: 'هل تريد حفظ هذه المدخلة في حسابك؟' },
  { locale: 'en', start: 'Sign in to save', confirm: 'Save to account', saved: 'Saved to your account.', feedback: 'Save this Entry to your account?' },
];

async function noPartnerSession(page) {
  assert.equal((await page.context().cookies(site)).some(c => c.name === '__Host-signpuddle'), false);
  await saves(0);
}

async function confirmTask({ page, login, url, pushed }, task, sub, expired = false) {
  assert.equal(new URL(login.url()).origin, issuer);
  assert.match(await login.locator('body').innerText(), /Entry 1 · test\.signpuddle\.org/);
  await noPartnerSession(page);
  if (expired) {
    await owner.query(`UPDATE auth_transactions SET save_expires_at=clock_timestamp()
      WHERE state_digest=sha256(convert_to($1, 'UTF8'))`, [pushed.state]);
  }
  await returnFromLogin(page, login, 'Allow', url);
  assert.equal(await page.locator('html').getAttribute('lang'), task.locale);
  assert.equal(await page.locator('html').getAttribute('dir'), task.locale === 'ar' ? 'rtl' : 'ltr');
  assert.doesNotMatch(await page.content(), /HistoricalWriter|DeferredWriter|Skip for now|Verification code|password/i);
  await checkSubject(page, sub);
  if (expired) {
    await page.getByText(/Nothing was saved/).waitFor();
    assert.equal(await page.getByRole('button', { name: task.confirm }).count(), 0);
    await saves(0);
    await clickAndNavigate(page.getByRole('button', { name: 'Start again' }));
  }
  const feedback = page.getByText(task.feedback, { exact: true });
  for (const [width, height] of [[390, 844], [768, 1024], [1440, 900]]) {
    await page.setViewportSize({ width, height });
    assert.ok(await feedback.evaluate(el => el.matches(':focus') && el.offsetHeight > 0
      && el.scrollWidth <= el.clientWidth && document.documentElement.scrollWidth <= innerWidth));
  }
  await page.keyboard.press('Tab');
  assert.equal(await page.locator(':focus').innerText(), task.confirm);
  await saves(0);
  await navigate(page, () => page.keyboard.press('Enter'));
  await page.getByText(task.saved, { exact: true }).waitFor();
  assert.equal(page.url(), url + '#bookmark-' + eid);
  assert.deepEqual((await owner.query(`SELECT p.subject, s.entry_id FROM saved_entries s
    JOIN principals p ON p.id=s.principal_id`)).rows, [{ subject: sub, entry_id: eid }]);
  await page.context().close();
  await owner.query('DELETE FROM saved_entries');
}

test('registration with no matches, partial linking or Skip for now keeps the localized task until consent', async t => {
  const browser = await interactiveReader(t);
  t.after(() => owner.query('DELETE FROM saved_entries'));
  for (const javaScriptEnabled of [false, true]) {
    for (const task of tasks) {
      const flow = await beginTask(browser, javaScriptEnabled, task.locale, task.start);
      const { page, login } = flow;
      const email = `first-${task.locale}-${javaScriptEnabled}@example.test`;
      const matches = task.locale === 'pt-BR' ? [] : ['HistoricalWriter', 'DeferredWriter'];
      if (matches.length) provider.interactions.matches.set(email, matches);
      await register(login, email);
      const account = provider.interactions.accounts.get(email);
      const skip = task.locale === 'en';
      if (matches.length) {
        await noPartnerSession(page);
        if (skip) await clickAndNavigate(login.getByRole('button', { name: 'Skip for now' }));
        else {
          await login.getByLabel('HistoricalWriter').check();
          await clickAndNavigate(login.getByRole('button', { name: 'Confirm choices' }));
        }
        assert.deepEqual(account.linked, skip ? [] : ['HistoricalWriter']);
        assert.deepEqual(account.deferred, skip ? matches : ['DeferredWriter']);
      }
      await confirmTask(flow, task, account.sub, skip && javaScriptEnabled);
    }
  }
});

const replacement = 'synthetic replacement';
async function requestReset(login, email) {
  await clickAndNavigate(login.getByRole('button', { name: 'Request a password reset' }));
  await login.getByLabel('Email').fill(email);
  await clickAndNavigate(login.getByRole('button', { name: 'Request a password reset' }));
  return login.getByRole('status').innerText();
}

function latestMailFor(email) {
  const mail = provider.interactions.mail.at(-1);
  assert.equal(mail.to, email);
  return mail.text;
}

function resetLink(email) {
  const link = latestMailFor(email);
  assert.equal(new URL(link).origin, issuer);
  return link;
}

async function completeReset(login, link) {
  assert.equal((await login.goto(link)).status(), 200);
  await login.getByLabel('Password').fill(replacement);
  await clickAndNavigate(login.getByRole('button', { name: 'Reset password' }));
  assert.equal(await login.getByRole('status').innerText(), 'Password reset');
}

async function enterCredentials(login, email, password) {
  await login.getByLabel('Email').fill(email);
  await login.getByLabel('Password').fill(password);
  await clickAndNavigate(login.getByRole('button', { name: 'Sign in' }));
}

test('recovery requires the latest link, renewed sign-in by the same account and consent', async t => {
  const browser = await interactiveReader(t);
  t.after(() => owner.query('DELETE FROM saved_entries'));
  const { accounts, mail } = provider.interactions;
  const email = 'known@example.test';
  const other = 'other@example.test';
  const sub = 'aeaaeb42-3207-48ae-ab7b-bddf20aae101';
  accounts.set(other, { sub: '9a3efced-f923-4646-8453-21ea37760e27', password: 'other password' });
  for (const javaScriptEnabled of [false, true]) {
    for (const task of tasks) {
      accounts.set(email, { sub, password: 'old password' });
      const flow = await beginTask(browser, javaScriptEnabled, task.locale, task.start);
      const { page, login } = flow;
      const count = mail.length;
      const neutral = await requestReset(login, 'unknown@example.test');
      assert.equal(mail.length, count);
      await clickAndNavigate(login.getByRole('button', { name: 'Sign in' }));
      assert.equal(await requestReset(login, email), neutral);
      const old = resetLink(email);
      await clickAndNavigate(login.getByRole('button', { name: 'Resend link' }));
      const fresh = resetLink(email);
      assert.notEqual(fresh, old);
      assert.equal((await login.goto(old)).status(), 422);
      await completeReset(login, fresh);
      await noPartnerSession(page);
      await clickAndNavigate(login.getByRole('button', { name: 'Sign in' }));
      for (const [address, password] of [[other, 'other password'], [email, 'old password']]) {
        await enterCredentials(login, address, password);
        await login.getByRole('alert').waitFor();
        await noPartnerSession(page);
      }
      await enterCredentials(login, email, replacement);
      await confirmTask(flow, task, sub, task.locale === 'en' && !javaScriptEnabled);
    }
  }
});

test('cancelling recovery or losing the interaction leaves only standalone reset until mail expiry', async t => {
  const browser = await interactiveReader(t);
  const email = 'reset@example.test';
  const { accounts, advance } = provider.interactions;
  const before = await sessionState();
  for (const outcome of ['cancel', 'lost', 'lapse', 'during', 'expire']) {
    accounts.set(email, { sub: '9a3efced-f923-4646-8453-21ea37760e26', password: 'old password' });
    const { page, login, url } = await beginTask(browser, outcome !== 'cancel', 'en', 'Sign in to save');
    await requestReset(login, email);
    const link = resetLink(email);
    if (outcome === 'cancel') {
      await returnFromLogin(page, login, 'Cancel', url);
      assert.equal(await page.locator(':focus').innerText(), 'Sign in to save');
    } else if (outcome === 'lost') {
      await login.context().clearCookies({ domain: new URL(issuer).hostname });
    } else if (outcome === 'during') {
      await login.goto(link);
      await login.getByLabel('Password').fill('must not take effect');
      advance(600);
      const [rejected] = await Promise.all([
        login.waitForResponse(r => r.request().method() === 'POST'),
        clickAndNavigate(login.getByRole('button', { name: 'Reset password' })),
      ]);
      assert.equal(rejected.status(), 422);
      await login.getByRole('alert').waitFor();
      assert.doesNotMatch(await login.content(), /signpuddle.org|Entry 1|example.test/);
      assert.equal(accounts.get(email).password, 'old password');
      await noPartnerSession(page);
    } else {
      advance(outcome === 'lapse' ? 600 : 1800);
    }
    if (outcome === 'expire') {
      assert.equal((await login.goto(link)).status(), 422);
      assert.doesNotMatch(await login.content(), /example.test|signpuddle.org/);
    } else {
      await completeReset(login, link);
      assert.equal(await login.getByRole('link', { name: 'Sign in' }).getAttribute('href'), '/login');
      assert.doesNotMatch(await login.content(), /signpuddle.org|Entry 1|Cancel/);
      assert.equal((await login.goto(link)).status(), 422);
    }
    await noPartnerSession(page);
    assert.deepEqual(await sessionState(), before);
    await page.context().close();
  }
});

test('another registration cannot read a saved or late draft, and recovery rejects the previous account’s confirmation', async t => {
  const browser = await interactiveReader(t);
  const context = await browser.newContext({ javaScriptEnabled: false, ignoreHTTPSErrors: true });
  context.setDefaultTimeout(5000);
  const page = await context.newPage();
  const create = site + '/en/collections/' + cid + '/entries/new';
  const email = 'original@example.test';
  const sub = '9a3efced-f923-4646-8453-21ea37760e26';
  provider.interactions.accounts.set(email, { sub, password: 'old password' });
  await owner.query("GRANT SELECT, UPDATE (text) ON entries TO health_probe");
  await owner.query('UPDATE collections SET registered_level=2 WHERE id=$1', [cid]);
  t.after(async () => {
    await owner.query('UPDATE collections SET registered_level=0 WHERE id=$1', [cid]);
    await owner.query('REVOKE ALL ON entries FROM health_probe; GRANT SELECT (id, entry_reference) ON entries TO health_probe');
  });
  await page.goto(site + '/auth/sign-in?returnTo=' + encodeURIComponent(new URL(create).pathname));
  await clickAndNavigate(page.getByRole('button', { name: 'Continue' }));
  await returnFromLogin(page, page, 'Allow', create);
  await checkSubject(page, sub);
  const text = page.locator('[name=text]');
  await text.fill('original private draft');
  await clickAndNavigate(page.getByRole('button', { name: 'Save draft' }));
  await context.clearCookies();
  await text.fill('late private draft');
  const [late] = await Promise.all([
    page.waitForResponse(r => r.url() === create && r.request().method() === 'POST'),
    clickAndNavigate(page.getByRole('button', { name: 'Publish' })),
  ]);
  assert.equal(late.status(), 401);
  assert.doesNotMatch(await page.content(), /private draft/);
  assert.deepEqual((await owner.query('SELECT id FROM entries WHERE collection_id=$1', [cid])).rows, [{ id: eid }]);

  const signup = await openTask(page, false, 'en', 'Sign in to save');
  await register(page, 'second@example.test');
  await returnFromLogin(page, page, 'Allow', signup.url);
  await checkSubject(page, provider.interactions.accounts.get('second@example.test').sub);
  const stale = page.getByRole('button', { name: 'Save to account' });
  await stale.waitFor();
  const writer = await context.newPage();
  await writer.goto(site + '/en/drafts');
  await writer.getByText('You have no drafts available.').waitFor();
  assert.equal((await writer.goto(create)).status(), 200);
  assert.doesNotMatch(await writer.content(), /private draft/);

  await context.clearCookies();
  const recovery = await openTask(writer, false, 'en', 'Sign in to save');
  await requestReset(writer, email);
  await completeReset(writer, resetLink(email));
  await clickAndNavigate(writer.getByRole('button', { name: 'Sign in' }));
  await enterCredentials(writer, email, replacement);
  await returnFromLogin(writer, writer, 'Allow', recovery.url);
  await checkSubject(writer, sub);
  const [denied] = await Promise.all([
    page.waitForEvent('response', r => r.request().method() === 'POST'), clickAndNavigate(stale),
  ]);
  assert.equal(denied.status(), 403);
  assert.doesNotMatch(await page.content(), /private draft|Flower|Jardim/);
  await saves(0);
  await writer.goto(site + '/en/drafts');
  await clickAndNavigate(writer.getByRole('link', { name: /Jardim/ }));
  assert.equal(await writer.locator('[name=text]').inputValue(), 'original private draft');
  await clickAndNavigate(writer.getByRole('button', { name: 'Use this version' }));
  assert.equal(await writer.locator('[name=text]').inputValue(), 'late private draft');
});

test('registration cancellation restores the matched position with the visit bookmark intact', async t => {
  const browser = await interactiveReader(t);
  const url = site + entry + '?from=search&type=symbol&q=100&layout=reader&hit=signtext-2';
  for (const javaScriptEnabled of [false, true]) {
    const page = await browser.newPage({ javaScriptEnabled, ignoreHTTPSErrors: true });
    page.setDefaultTimeout(5000);
    await page.goto(url);
    await clickAndNavigate(page.getByRole('button', { name: 'حفظ' }));
    const login = await openLogin(page, javaScriptEnabled, () => page.getByRole('link', { name: 'تسجيل الدخول للحفظ' }).click());
    const email = 'cancel-' + javaScriptEnabled + '@example.test';
    provider.interactions.matches.set(email, ['HistoricalWriter']);
    await register(login, email);
    await login.getByLabel('HistoricalWriter').check();
    await returnFromLogin(page, login, 'Cancel', url + '#signtext-2');
    assert.equal(await page.locator(':focus').getAttribute('id'), 'signtext-2');
    await page.getByRole('button', { name: 'تم الحفظ لهذه الزيارة' }).waitFor();
    await noPartnerSession(page);
    assert.deepEqual(provider.interactions.accounts.get(email).linked, []);
    await page.close();
  }
});

test('changing the partner session before approval or cancellation rejects the registration callback', async t => {
  const browser = await interactiveReader(t);
  const other = await browser.newPage({ ignoreHTTPSErrors: true });
  await other.goto(site + '/auth/sign-in?returnTo=' + encodeURIComponent('/en/'));
  await clickAndNavigate(other.getByRole('button', { name: 'Continue' }));
  await returnFromLogin(other, other, 'Allow', site + '/en/');
  const cookies = (await other.context().cookies(site)).filter(c => c.name === '__Host-signpuddle');
  assert.equal(cookies.length, 1);
  const before = await sessionState();
  for (const [enhanced, decision] of [[true, 'Allow'], [false, 'Cancel']]) {
    const { page, login } = await beginTask(browser, enhanced, 'en', 'Sign in to save');
    await register(login, 'swap-' + decision + '@example.test');
    await page.context().addCookies(cookies);
    const [result] = await Promise.all([
      login.waitForResponse(r => r.url().startsWith(site + '/auth/callback?')),
      clickAndNavigate(login.getByRole('button', { name: decision })),
    ]);
    assert.equal(result.status(), 403);
    assert.doesNotMatch(await login.content(), /Flower|Jardim|private draft/);
    await checkSubject(page, '9a3efced-f923-4646-8453-21ea37760e26');
    assert.deepEqual(await sessionState(), before);
    await saves(0);
    await page.context().close();
  }
});

test('a different Login session cannot open the reset link with another account’s task', async t => {
  const browser = await interactiveReader(t);
  const { page, login } = await beginTask(browser, true, 'en', 'Sign in to save');
  const email = 'waiting@example.test';
  const other = 'switch@example.test';
  const { accounts } = provider.interactions;
  accounts.set(email, { sub: '9a3efced-f923-4646-8453-21ea37760e26', password: 'old password' });
  accounts.set(other, { sub: '9a3efced-f923-4646-8453-21ea37760e27', password: 'second password' });
  const before = await sessionState();
  await requestReset(login, email);
  const link = resetLink(email);
  const tab = await page.context().newPage();
  tab.setDefaultTimeout(4000);
  await tab.goto(issuer + '/login');
  await enterCredentials(tab, other, 'second password');
  assert.equal((await login.goto(link)).status(), 403);
  assert.doesNotMatch(await login.content(), /Entry 1|signpuddle.org|example.test/);
  assert.equal(accounts.get(email).password, 'old password');
  await noPartnerSession(page);
  assert.deepEqual(await sessionState(), before);
});
