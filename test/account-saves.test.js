import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { Client, Pool } from 'pg';
import express from 'express';
import { roses } from '../support/roses.js';
import { startDatabase } from '../support/service.js';
import { grantWebAccess, httpsFixture, login } from '../support/login.js';
import { createApp } from '../dist/app.js';

let owner, origin, db, otherOrigin;
const collection = '/en/collections/00000000-0000-4000-8000-000000000001';
const id = '10000000-0000-4000-8000-000000000001';
const entry = collection + '/entries/' + id;
const saved = collection + '?list=saved';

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
  async function partner(host) {
    const provider = await login(listen, host);
    const app = express();
    const base = await listen('127.0.0.1', app);
    app.use(createApp(db, {
      SIGNPUDDLE_ORIGIN: base, OIDC_ISSUER: provider.issuer, OIDC_SITE: 'synthetic.test',
      OIDC_CLIENT_ID: 'synthetic', OIDC_CLIENT_SECRET: 'synthetic-secret',
    }));
    return base;
  }
  origin = await partner('127.0.0.2');
  otherOrigin = await partner('127.0.0.3');
});

async function signIn(base = origin) {
  const start = await fetch(base + '/auth/sign-in?returnTo=' + encodeURIComponent(entry), { redirect: 'manual' });
  const code = await fetch(start.headers.get('location'), { redirect: 'manual' });
  const finish = await fetch(code.headers.get('location'), {
    headers: { cookie: start.headers.get('set-cookie').split(';')[0] }, redirect: 'manual',
  });
  assert.equal(finish.headers.get('location'), entry);
  const cookie = finish.headers.getSetCookie().find(value => value.startsWith('__Host-signpuddle=')).split(';')[0];
  return { base, cookie };
}

function get({ base, cookie }, path) {
  return fetch(base + path, { headers: { cookie }, redirect: 'manual' });
}

async function form(reader, path, target = entry) {
  const page = await get(reader, path);
  assert.equal(page.status, 200);
  assert.equal(page.headers.get('cache-control'), 'private, no-store');
  const html = await page.text();
  const action = target + '/save';
  const fragment = html.split('<form ').find(text => text.includes('action="' + action + '"'));
  assert.ok(fragment, 'Expected an explicit account action on ' + path);
  const values = Object.fromEntries(Array.from(fragment.split('</form>')[0].matchAll(/name="(\w+)" value="([^"]*)"/g),
    ([, name, value]) => [name, value.replaceAll('&amp;', '&')]));
  return { ...reader, action, values, html };
}

function submit({ base, cookie, action, values }, source = base) {
  return fetch(base + action, {
    method: 'POST', headers: { origin: source, cookie }, body: new URLSearchParams(values), redirect: 'manual',
  });
}

test('only explicit account saves persist across devices, scoped to issuer and subject', async () => {
  const first = await signIn();
  const second = await signIn();
  const other = await signIn(otherOrigin);
  assert.notEqual(first.cookie, second.cookie);
  assert.match(await (await get(first, saved)).text(), /Entries \(0\)/);
  const card = await form(first, collection);
  assert.match(card.html, /Save to account/);
  assert.ok(card.html.includes('href="' + saved + '"'));
  const split = await form(second, entry);
  for (const response of await Promise.all([submit(card), submit(split)])) {
    assert.equal(response.status, 303);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
  }
  const third = await signIn();
  const remove = await form(third, saved);
  assert.match(remove.html, /Entries \(1\)/);
  assert.match(remove.html, /Remove from account/);
  assert.doesNotMatch(await (await get(other, saved)).text(), /Flower/);
  assert.equal((await owner.query('SELECT FROM saved_entries')).rowCount, 1);
  assert.equal((await submit(await form(other, entry))).status, 303);
  assert.equal((await owner.query('SELECT FROM saved_entries')).rowCount, 2);
  for (const response of await Promise.all([submit(remove), submit(remove)])) assert.equal(response.status, 303);
  assert.doesNotMatch(await (await get(first, saved)).text(), /Flower/);
  assert.match(await (await get(other, saved)).text(), /Flower/);
  assert.equal((await submit(await form(other, entry))).status, 303);
  assert.equal((await owner.query('SELECT FROM saved_entries')).rowCount, 0);
  assert.equal((await owner.query('SELECT FROM activity_events')).rowCount, 0);
});

test('the account list filters browse, word, sign and frequency results before counting and paging', async t => {
  const items = await roses(t, owner, collection, 15);
  const reader = await signIn();
  for (const path of items.slice(1, 14)) {
    assert.equal((await submit(await form(reader, path, path))).status, 303);
  }
  const options = 'spoken=en&topic=Garden&sort=asc&list=saved&page=2&layout=columns';
  for (const prefix of ['?', '/search?q=Rose&mode=prefix&', '/search?type=symbol&q=100&']) {
    const path = collection + prefix + options;
    const page = await get(reader, path);
    const html = await page.text();
    assert.ok(html.includes('Entries (13)'), path);
    assert.match(html, /Rose 014/);
    assert.doesNotMatch(html, /Rose 00|Rose 01[235]/);
    assert.match(html, /Remove from account/);
  }
  const frequency = await get(reader, collection + '/search?q=Rose&mode=prefix&list=saved&frequency=base');
  assert.match(await frequency.text(), /S100<\/a><\/td><td>13<\/td><td>13</);
});

test('forged, substituted, pending and logged-out posts leave private lists alone', async () => {
  const reader = await signIn();
  const second = await signIn();
  const other = await signIn(otherOrigin);
  const add = await form(reader, entry);
  const { values } = add;
  for (const [attempt, source] of [
    [add, otherOrigin], [add, 'null'], [{ ...add, cookie: '' }], [{ ...add, ...second }], [{ ...add, ...other }],
    [{ ...add, action: entry + '/bookmark' }], [{ ...add, action: entry.replace(/1$/, '2') + '/save' }],
    [{ ...add, values: { ...values, csrf: 'wrong' } }], [{ ...add, values: { ...values, change: 'remove' } }],
    [{ ...add, values: { ...values, path: 'https://elsewhere.example/' } }],
    [{ ...add, values: [...Object.entries(values), ['change', 'remove']] }],
    [{ ...add, values: { ...values, pending: 'other-action' } }],
  ]) {
    const denied = await submit(attempt, source);
    assert.equal(denied.status, 403);
    assert.equal(denied.headers.get('location'), null);
    assert.doesNotMatch(await denied.text(), /Flower|10000000-0000|elsewhere/);
  }
  assert.equal((await owner.query('SELECT FROM saved_entries')).rowCount, 0);
  assert.equal((await submit(add)).status, 303);
  const remove = await form(reader, entry);
  const session = await (await get(reader, '/auth/session')).text();
  const csrf = session.match(/name="csrf" value="([^"]+)"/)[1];
  assert.equal((await submit({ ...reader, action: '/auth/sign-out', values: { csrf } })).status, 303);
  assert.equal((await submit(remove)).status, 403);
  assert.equal((await submit({ ...remove, ...other })).status, 403);
  assert.match(await (await get(second, saved)).text(), /Flower/);
  assert.doesNotMatch(await (await get(other, saved)).text(), /Flower/);
  assert.equal((await submit(await form(second, entry))).status, 303);
  assert.equal((await submit(add)).status, 403);
  assert.equal((await owner.query('SELECT FROM saved_entries')).rowCount, 0);
});

async function whileBlocked(request, change) {
  await owner.query('BEGIN');
  try {
    await owner.query('SELECT FROM collections WHERE legacy_sgn=42 FOR UPDATE');
    const response = submit(request);
    for (let attempt = 0; ; attempt++) {
      const blocked = await owner.query('SELECT FROM pg_stat_activity WHERE pg_backend_pid()=ANY(pg_blocking_pids(pid))');
      if (blocked.rowCount) break;
      assert.ok(attempt < 150, 'Expected a request waiting on the Collection');
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    await owner.query(change);
    await owner.query('COMMIT');
    return response;
  } catch (error) {
    await owner.query('ROLLBACK');
    throw error;
  }
}

test('access and session changes while waiting prevent writes and hidden memberships never disclose Entries', async t => {
  const [path] = await roses(t, owner, collection, 1);
  const eid = path.split('/').pop();
  const reader = await signIn();
  const grant = `INSERT INTO collection_grants(collection_id,principal_id,level,grantor_id,origin)
    SELECT c.id,p.id,1,p.id,'synthetic' FROM collections c CROSS JOIN principals p WHERE legacy_sgn=42`;
  await owner.query('UPDATE collections SET public_level=0 WHERE legacy_sgn=42');
  t.after(() => owner.query('DELETE FROM collection_grants; UPDATE collections SET public_level=1,archived_at=NULL WHERE legacy_sgn=42'));
  await owner.query(grant);
  const add = await form(reader, path, path);
  assert.equal((await submit(add)).status, 303);
  const remove = await form(reader, saved, path);
  const preview = saved + '&selected=' + eid + '&layout=reader';
  assert.match(await (await get(reader, preview)).text(), /Rose 001/);
  for (const [hide, restore] of [
    ['DELETE FROM collection_grants', grant],
    ['UPDATE collections SET archived_at=now() WHERE legacy_sgn=42', 'UPDATE collections SET archived_at=NULL WHERE legacy_sgn=42'],
    ["UPDATE entries SET deleted_at=now() WHERE topic='Garden'", "UPDATE entries SET deleted_at=NULL WHERE topic='Garden'"],
  ]) {
    const pending = await whileBlocked(remove, hide);
    assert.equal(pending.status, 404);
    for (const location of [saved, preview, path, collection + '/search?q=Rose&mode=prefix&list=saved']) {
      const page = await get(reader, location);
      const html = await page.text();
      if (page.status === 200) assert.match(html, /Entries \(0\)/);
      else assert.equal(page.status, 404);
      assert.doesNotMatch(html, /Rose 001|Garden/);
      assert.ok(!html.includes(eid));
    }
    for (const request of [add, remove]) {
      const denied = await submit(request);
      assert.equal(denied.status, 404);
      assert.doesNotMatch(await denied.text(), /Rose 001|Garden/);
    }
    await owner.query(restore);
    assert.match(await (await get(reader, saved)).text(), /Rose 001/);
  }
  const closed = await whileBlocked(remove, 'UPDATE partner_session_status SET closing_at=now()');
  assert.equal(closed.status, 403);
  const fresh = await signIn();
  assert.match(await (await get(fresh, saved)).text(), /Rose 001/);
  assert.equal((await submit(await form(fresh, saved, path))).status, 303);
  assert.doesNotMatch(await (await get(fresh, saved)).text(), /Rose 001/);
});

test('localized account feedback and focus follow keyboard and touch from Reader to Split and back', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  let address = 30;
  for (const javaScriptEnabled of [false, true]) {
    for (const [locale, save, remove, list, savedMessage, removed, empty, expired] of [
      ['en', 'Save to account', 'Remove from account', 'Saved', 'Saved to your account.', 'Removed from your account.', 'No saved Entries', 'expired'],
      ['pt-BR', 'Salvar na conta', 'Remover da conta', 'Salvas', 'Entrada salva na sua conta.', 'Entrada removida da sua conta.', 'Nenhuma entrada salva', 'expirou'],
      ['ar', 'حفظ في الحساب', 'إزالة من الحساب', 'المحفوظة', 'تم الحفظ في حسابك.', 'تمت الإزالة من حسابك.', 'لا توجد مداخل محفوظة', 'انتهت'],
    ]) {
      const page = await browser.newPage({ javaScriptEnabled, ignoreHTTPSErrors: true, hasTouch: true });
      page.setDefaultTimeout(4000);
      await page.setExtraHTTPHeaders({ 'x-forwarded-for': '192.0.2.' + address++ });
      const root = origin + collection.replace('/en/', '/' + locale + '/');
      const path = root + '/entries/' + id;
      const button = (name, scope = page) => scope.getByRole('button', { name, exact: true });
      const fits = async () => {
        assert.equal(await page.locator('html').getAttribute('dir'), locale === 'ar' ? 'rtl' : 'ltr');
        assert.ok(await page.evaluate(async () => {
          await document.fonts.ready;
          return document.documentElement.scrollWidth <= innerWidth;
        }));
      };
      await page.goto(origin + '/auth/sign-in?returnTo=' + encodeURIComponent(new URL(path).pathname));
      for (const [width, height] of [[390, 844], [768, 1024], [1440, 900]]) {
        await page.setViewportSize({ width, height });
        await page.goto(root + '?layout=reader#preview');
        const preview = page.getByRole('complementary');
        assert.ok(await button(save, preview).evaluate(el => el.offsetHeight >= 44 && el.scrollWidth <= el.clientWidth));
        await button(save, preview).press('Enter');
        await button(remove, preview).waitFor();
        assert.ok(await preview.evaluate(el => el === document.activeElement));
        assert.equal(await preview.getByRole('status').innerText(), savedMessage);
        await fits();
        await page.goto(root + '/search?q=Flo&mode=prefix&layout=columns');
        await page.getByRole('link', { name: list, exact: true }).tap();
        const results = root + '/search?q=Flo&mode=prefix&list=saved&layout=columns';
        await page.waitForURL(results);
        await page.getByRole('link', { name: /Flower/ }).click();
        assert.equal(origin + await page.locator('[rel=bookmark]').getAttribute('href'), path);
        await page.goBack();
        assert.equal(page.url(), results);
        await button(remove).press('Enter');
        await page.waitForURL(results + '#account-removed');
        assert.equal(await page.locator(':focus').innerText(), removed);
        assert.ok((await page.locator('main').innerText()).includes(empty));
        await fits();
        await page.goto(path);
        await button(save).press('Enter');
        await button(remove).waitFor();
        assert.ok(await button(remove).evaluate(el => el === document.activeElement));
        assert.ok(await page.getByText(savedMessage, { exact: true }).isVisible());
        await button(remove).tap();
        await button(save).waitFor();
        assert.ok(await button(save).evaluate(el => el === document.activeElement));
        assert.ok(await page.getByText(removed, { exact: true }).isVisible());
        await fits();
      }
      await page.context().clearCookies();
      await button(save).click();
      const error = page.getByRole('heading', { level: 1 });
      assert.ok((await error.innerText()).includes(expired));
      assert.ok(await error.evaluate(el => el === document.activeElement));
      await fits();
      await page.context().close();
    }
  }
});
