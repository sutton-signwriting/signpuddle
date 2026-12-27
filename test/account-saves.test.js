import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { Client, Pool } from 'pg';
import express from 'express';
import { clickAndNavigate, enterAndNavigate, tapAndNavigate } from '../support/navigation.js';
import { checkSavedRoses, roses } from '../support/roses.js';
import { startDatabase } from '../support/service.js';
import { grantWebAccess, httpsFixture, login, useAccount } from '../support/login.js';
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
  const reader = await signIn();
  await checkSavedRoses(t, owner, collection, {
    scope: 'account',
    save: async path => submit(await form(reader, path, path)),
    removeForm: (path, target) => form(reader, path, target),
    get: path => get(reader, path),
  });
});

test('a reader can save from Split and return to the current Saved search page without writer or media access', async t => {
  const reader = await signIn();
  await owner.query('REVOKE ALL ON entries, media FROM health_probe');
  t.after(() => grantWebAccess(owner));
  const query = 'type=symbol&q=100&list=saved';
  const report = '&frequency=base&returnPage=2&focus=spatial.S100';
  const path = entry + '?from=search&' + query + '&page=2&hit=sign-1' + report;
  const add = await form(reader, path.replace('&list=saved', ''));
  assert.equal((await submit(add)).status, 303);
  const remove = await form(reader, path);
  const back = remove.html.match(/rel="up" href="([^"]+)"/)[1].replaceAll('&amp;', '&');
  const selection = collection + '/search?' + query + '&selected=' + id;
  assert.equal(back, selection + '&page=2&hit=sign-1' + report + '#sign-1-' + id);
  for (const options of ['&hit=sign-1' + report, '&hit=sign-1']) {
    const moved = await get(reader, selection + '&page=2' + options);
    assert.equal(moved.status, 302);
    assert.equal(moved.headers.get('location'), selection + options);
    const result = await get(reader, selection + options);
    assert.equal(result.status, 200);
    assert.match(await result.text(), /Remove from account/);
  }
  assert.equal((await submit(remove)).status, 303);
  assert.equal((await get(reader, selection)).status, 404);
});

async function checkDenied(response, status, count, eid = id) {
  assert.equal(response.status, status);
  assert.equal(response.headers.get('location'), null);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  const html = await response.text();
  assert.doesNotMatch(html, /Flower|Rose 001|Garden|elsewhere/);
  assert.ok(!html.includes(eid));
  assert.equal((await owner.query('SELECT FROM saved_entries WHERE entry_id=$1', [eid])).rowCount, count);
}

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
    await checkDenied(await submit(attempt, source), 403, 0);
  }
  assert.equal((await owner.query('SELECT FROM saved_entries')).rowCount, 0);
  assert.equal((await submit(add)).status, 303);
  const remove = await form(reader, entry);
  const session = await (await get(reader, '/auth/session')).text();
  const csrf = session.match(/name="csrf" value="([^"]+)"/)[1];
  assert.equal((await submit({ ...reader, action: '/auth/sign-out', values: { csrf } })).status, 303);
  await checkDenied(await submit(remove), 403, 1);
  await checkDenied(await submit({ ...remove, ...other }), 403, 1);
  assert.match(await (await get(second, saved)).text(), /Flower/);
  assert.doesNotMatch(await (await get(other, saved)).text(), /Flower/);
  assert.equal((await submit(await form(second, entry))).status, 303);
  await checkDenied(await submit(add), 403, 0);
  assert.equal((await owner.query('SELECT FROM saved_entries')).rowCount, 0);
});

async function whileBlocked(request, change, lock = 'SELECT FROM collections WHERE legacy_sgn=42 FOR UPDATE') {
  await owner.query('BEGIN');
  try {
    await owner.query(lock);
    const response = request();
    for (let attempt = 0; ; attempt++) {
      const blocked = await owner.query('SELECT FROM pg_stat_activity WHERE pg_backend_pid()=ANY(pg_blocking_pids(pid))');
      if (blocked.rowCount) break;
      assert.ok(attempt < 150, 'Expected a blocked request');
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
    const pending = await whileBlocked(() => submit(remove), hide);
    await checkDenied(pending, 404, 1, eid);
    for (const location of [saved, preview, path, collection + '/search?q=Rose&mode=prefix&list=saved']) {
      const page = await get(reader, location);
      const html = await page.text();
      if (page.status === 200) assert.match(html, /Entries \(0\)/);
      else assert.equal(page.status, 404);
      assert.doesNotMatch(html, /Rose 001|Garden/);
      assert.ok(!html.includes(eid));
    }
    for (const request of [add, remove]) {
      await checkDenied(await submit(request), 404, 1, eid);
    }
    await owner.query(restore);
    assert.match(await (await get(reader, saved)).text(), /Rose 001/);
  }
  const closed = await whileBlocked(() => submit(remove), 'UPDATE partner_session_status SET closing_at=now()');
  await checkDenied(closed, 403, 1, eid);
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
    for (const [locale, save, remove, list, savedMessage, removed, unsaved, empty, expired] of [
      ['en', 'Save to account', 'Remove from account', 'Saved', 'Saved to your account.', 'Removed from your account.', 'Not saved to your account.', 'No saved Entries', 'expired'],
      ['pt-BR', 'Salvar na conta', 'Remover da conta', 'Salvas', 'Entrada salva na sua conta.', 'Entrada removida da sua conta.', 'Entrada não salva na sua conta.', 'Nenhuma entrada salva', 'expirou'],
      ['ar', 'حفظ في الحساب', 'إزالة من الحساب', 'المحفوظة', 'تم الحفظ في حسابك.', 'تمت الإزالة من حسابك.', 'غير محفوظ في حسابك.', 'لا توجد مداخل محفوظة', 'انتهت'],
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
        await enterAndNavigate(button(save, preview));
        await button(remove, preview).waitFor();
        assert.ok(await preview.evaluate(el => el === document.activeElement));
        assert.equal(await preview.getByRole('status').innerText(), savedMessage);
        // Lazy images can move the touch target after Playwright measures it.
        await preview.locator('img').evaluateAll(images => Promise.all(images.map(image => image.decode())));
        await fits();
        await tapAndNavigate(button(remove, preview));
        await button(save, preview).waitFor();
        assert.ok(await preview.evaluate(el => el === document.activeElement));
        assert.equal(await preview.getByRole('status').innerText(), unsaved);
        await fits();
        await enterAndNavigate(button(save, preview));
        await button(remove, preview).waitFor();
        await page.goto(root + '/search?q=Flo&mode=prefix&layout=columns');
        await page.getByRole('link', { name: list, exact: true }).tap();
        const results = root + '/search?q=Flo&mode=prefix&list=saved&layout=columns';
        await page.waitForURL(results);
        await clickAndNavigate(page.getByRole('link', { name: /Flower/ }));
        assert.equal(origin + await page.locator('[rel=bookmark]').getAttribute('href'), path);
        await page.goBack();
        assert.equal(page.url(), results);
        await button(remove).press('Enter');
        await page.waitForURL(results + '#account-removed');
        assert.equal(await page.locator(':focus').innerText(), removed);
        assert.ok((await page.locator('main').innerText()).includes(empty));
        await fits();
        await page.goto(path);
        await enterAndNavigate(button(save));
        await button(remove).waitFor();
        assert.ok(await button(remove).evaluate(el => el === document.activeElement));
        assert.ok(await page.getByText(savedMessage, { exact: true }).isVisible());
        await tapAndNavigate(button(remove));
        await button(save).waitFor();
        assert.ok(await button(save).evaluate(el => el === document.activeElement));
        assert.ok(await page.getByText(removed, { exact: true }).isVisible());
        await fits();
      }
      await page.context().clearCookies();
      await clickAndNavigate(button(save));
      const error = page.getByRole('heading', { level: 1 });
      assert.ok((await error.innerText()).includes(expired));
      await error.and(page.locator(':focus')).waitFor();
      await fits();
      await page.context().close();
    }
  }
});

test('switching accounts rechecks both selections even when the focused Saved hit overlaps', async t => {
  const first = await signIn();
  const second = await signIn(otherOrigin);
  const [previous, shared] = await roses(t, owner, collection, 2);
  const old = previous.split('/').pop();
  const hit = shared.split('/').pop();
  for (const [reader, path] of [[first, previous], [first, shared], [second, shared]]) {
    assert.equal((await submit(await form(reader, path, path))).status, 303);
  }
  const query = 'type=symbol&q=100&list=saved';
  const report = '&frequency=base&returnPage=1&returnSelected=' + old + '&returnHit=sign-1&focus=spatial.S100';
  for (const path of [collection + '/search?' + query + report,
    shared + '?from=search&' + query + report + '&hit=sign-1']) {
    const before = await form(first, path, shared);
    assert.ok(before.html.includes(old));
    const redirect = await get(second, path);
    assert.equal(redirect.status, 302);
    const cleaned = redirect.headers.get('location');
    assert.doesNotMatch(cleaned, /returnSelected|returnHit/);
    const after = await form(second, cleaned, shared);
    assert.ok(!after.html.includes(old), 'previous selection survived a switch');
    assert.doesNotMatch(after.html, /Rose 001|returnHit/);
    if (path.startsWith(shared)) assert.ok(after.html.includes('rel="bookmark" href="' + shared + '"'));
    else assert.match(after.html, /Entries \(1\)/);
  }
  for (const path of [previous + '?from=search&' + query,
    collection + '/search?' + query + '&selected=' + old + report]) {
    const response = await get(second, path);
    assert.equal(response.status, 404);
    assert.doesNotMatch(await response.text(), new RegExp(old + '|' + hit + '|Rose'));
  }
});

test('switching a personal Inline search to Word preserves the reading choices', async t => {
  const { first } = await personalRoses(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ ignoreHTTPSErrors: true, javaScriptEnabled: false });
  page.setDefaultTimeout(4000);
  await useAccount(page, first.cookie, origin);
  const filters = 'spoken=pt&topic=Garden&sort=desc&list=mine&layout=columns';
  await page.goto(origin + collection + '/search?type=symbol&q=100&' + filters);
  await clickAndNavigate(page.getByRole('link', { name: 'Search by word' }));
  await page.getByLabel('Word', { exact: true }).fill('Rose');
  await page.getByLabel('Match').selectOption('prefix');
  await clickAndNavigate(page.getByRole('button', { name: 'Search', exact: true }));
  assert.equal(await page.getByRole('heading', { level: 2 }).innerText(), 'Entries (14)');
  assert.equal(await page.locator('.lists [aria-current]').innerText(), 'Mine');
  assert.equal(await page.locator('.layouts [aria-current]').innerText(), 'Columns');
  assert.equal((await page.locator('li a.open').first().innerText()).trim(), 'Rosa 029 · Rose 029');
});

async function personalRoses(t) {
  const first = await signIn();
  const second = await signIn(otherOrigin);
  const paths = await roses(t, owner, collection, 30);
  const ids = paths.map(path => path.split('/').pop());
  // The two accounts save opposite ends, overlapping at Rose 014 and 015.
  for (const [reader, path] of [[first, paths[0]], [second, paths[29]]]) {
    assert.equal((await submit(await form(reader, path, path))).status, 303);
  }
  const { rows } = await owner.query(`SELECT principal_id FROM saved_entries WHERE entry_id=ANY($1)
    ORDER BY array_position($1, entry_id)`, [ids]);
  const [left, right] = rows.map(row => row.principal_id);
  await owner.query(`INSERT INTO saved_entries SELECT $1::uuid, unnest($3::uuid[])
    UNION ALL SELECT $2::uuid, unnest($4::uuid[])`, [left, right, ids.slice(1, 15), ids.slice(13, 29)]);
  await owner.query(`UPDATE entries e SET owner_id=CASE WHEN n%2=1 THEN $2::uuid ELSE $3::uuid END,
    topic=CASE WHEN n=3 OR n=30 THEN 'Elsewhere' ELSE 'Garden' END,
    signtext='M520x520S15a10490x490 M520x520S10000490x490'
    FROM unnest($1::uuid[]) WITH ORDINALITY AS r(id,n) WHERE e.id=r.id`, [ids, left, right]);
  await owner.query(`INSERT INTO terms(entry_id,ordinal,term,language)
    SELECT id,2,'Rosa ' || lpad(n::text,3,'0'),'pt' FROM unnest($1::uuid[]) WITH ORDINALITY AS r(id,n)`, [ids]);
  return { first, second, right, paths, ids };
}

test('personal frequency keeps both pages and positions through term and interface changes in every layout', async t => {
  const { first, ids } = await personalRoses(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  let address = 110;
  for (const javaScriptEnabled of [false, true]) {
    for (const [locale, next, list, label] of [
      ['en', 'pt-BR', 'mine', 'Mine'], ['pt-BR', 'ar', 'saved', 'Salvas'], ['ar', 'en', 'mine', 'مداخلي'],
    ]) {
      const page = await browser.newPage({ javaScriptEnabled, ignoreHTTPSErrors: true, hasTouch: true,
        extraHTTPHeaders: { 'x-forwarded-for': '192.0.2.' + address++ } });
      page.setDefaultTimeout(4000);
      await useAccount(page, first.cookie, origin);
      const root = origin + collection.replace('/en/', '/' + locale + '/');
      const previous = list === 'mine' ? ids[26] : ids[13];
      const start = root + '/search?type=query&q=QS100uu&spoken=en&topic=Garden&sort=asc&list=' + list +
        '&selected=' + previous + '&page=2&hit=signtext-2';
      for (const [width, height, layout] of [[390, 844, 'reader'], [768, 1024, 'columns'], [1440, 900, 'cards']]) {
        await page.setViewportSize({ width, height });
        assert.equal((await page.goto(start)).status(), 200);
        assert.equal(await page.locator('.lists [aria-current]').innerText(), label);
        await enterAndNavigate(page.locator('main > a[href*="frequency=base"]'));
        const choice = page.locator('tbody a[href*="focus=spatial.S100"]');
        assert.ok((await choice.boundingBox()).height >= 44);
        await tapAndNavigate(choice);
        await page.locator('.layouts a').nth(['cards', 'reader', 'columns'].indexOf(layout)).click();
        await page.waitForURL(url => (url.searchParams.get('layout') ?? 'cards') === layout && url.hash !== '');
        const hit = page.locator('li a[href$="#signtext-2"]').first();
        const anchor = await hit.getAttribute('id');
        await hit.focus();
        assert.equal(await page.locator(':focus').getAttribute('id'), anchor);
        await page.keyboard.press('Enter');
        await page.waitForURL(/#signtext-2$/);
        assert.equal(await page.locator(':focus').getAttribute('id'), 'signtext-2');
        const share = await page.locator('[rel=bookmark]').getAttribute('href');
        assert.equal(origin + share, root + '/entries/' + ids[0]);
        await page.goBack();
        if (javaScriptEnabled) await page.waitForFunction(id => document.activeElement.id === id, anchor);
        await clickAndNavigate(hit);
        await clickAndNavigate(page.locator('[rel=up]'));
        assert.equal(await page.locator(':focus').getAttribute('id'), anchor);
        await page.locator('.result-filters summary').click();
        await page.locator('[name=spoken]').filter({ visible: true }).selectOption('pt');
        await clickAndNavigate(page.locator('form:has(select[name=spoken]) button'));
        const params = new URL(page.url()).searchParams;
        assert.equal(params.get('focus'), 'spatial.S100');
        assert.equal(params.get('returnPage'), '2');
        assert.equal(params.get('returnSelected'), previous);
        assert.equal(params.get('hit'), 'signtext-2');
        assert.equal(params.get('list'), list);
        assert.equal(params.get('layout') ?? 'cards', layout);
        assert.equal((await page.locator('li a.open').first().innerText()).trim(), 'Rosa 001 · Rose 001');
        assert.equal(await page.locator('html').getAttribute('dir'), locale === 'ar' ? 'rtl' : 'ltr');
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        await clickAndNavigate(hit);
        await page.locator('header summary').click();
        await clickAndNavigate(page.locator('[hreflang="' + next + '"]'));
        assert.equal(await page.locator(':focus').getAttribute('id'), 'signtext-2');
        await clickAndNavigate(page.locator('[rel=up]'));
        await clickAndNavigate(page.locator('nav.modes a[href*="page=2"]'));
        assert.equal(await page.locator(':focus').getAttribute('id'), 'signtext-2-' + previous);
        assert.equal(new URL(page.url()).searchParams.get('page'), '2');
      }
      await page.context().close();
    }
  }
});

test('request scans match disjoint owners and overlapping saves before ranking, frequency and paging', async t => {
  const { first, second, right, paths, ids } = await personalRoses(t);
  const cases = [
    [first, 'mine', [1, 5, 7, 9, 11, 13, 15, 17, 19, 21, 23, 25, 27, 29]],
    [second, 'mine', [2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24, 26, 28]],
    [first, 'saved', [1, 2, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]],
    [second, 'saved', [14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29]],
  ];
  const sign = 'M520x520S10000490x490';
  const filters = '&spoken=pt&topic=Garden&sort=asc&list=';
  const search = collection + '/search?';
  for (const [reader, list, expected] of cases) {
    for (const query of ['q=Rose&mode=prefix', 'q=ose&mode=contains', 'type=symbol&q=100&fill=0&rotation=0',
      'type=sign&q=' + sign + '&mode=exact', 'type=sign&q=' + sign + '&mode=structural', 'type=query&q=QS100uu']) {
      const found = [];
      for (const page of ['', '&page=2']) {
        const response = await get(reader, search + query + filters + list + page);
        assert.equal(response.status, 200);
        assert.equal(response.headers.get('cache-control'), 'private, no-store');
        const html = await response.text();
        assert.ok(html.includes('Entries (' + expected.length + ')'));
        found.push(...Array.from(html.matchAll(/<li id="card-([^"]+)"/g), match => match[1]));
      }
      assert.deepEqual(found, expected.map(n => ids[n - 1]), query + ' ' + list);
    }
    const exact = await get(reader, search + 'q=Rose+014&mode=exact' + filters + list);
    assert.ok((await exact.text()).includes('Entries (' + Number(expected.includes(14)) + ')'));
    const report = await get(reader, search + 'type=query&q=QS100uu' + filters + list + '&frequency=base');
    assert.equal(report.headers.get('cache-control'), 'private, no-store');
    const text = (await report.text()).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    assert.ok(text.includes('Spatial S100 ' + expected.length * 2 + ' ' + expected.length));
  }
  const path = paths[0] + '?from=search&type=query&q=QS100uu&list=mine&hit=signtext-2';
  const hit = await get(first, path);
  assert.equal(hit.status, 200);
  await owner.query('UPDATE entries SET owner_id=$1 WHERE id=$2', [right, ids[0]]);
  const denied = await get(first, path);
  assert.equal(denied.status, 404);
  assert.ok(!(await denied.text()).includes(ids[0]));
  const moved = await get(second, path);
  assert.equal(moved.status, 200);
  assert.ok((await moved.text()).includes('rel="bookmark" href="' + paths[0] + '"'));
  await owner.query('UPDATE entries SET deleted_at=now() WHERE id=$1', [ids[0]]);
  for (const [reader, list] of [[second, 'mine'], [first, 'saved']]) {
    const stale = await get(reader, path.replace('mine', list));
    assert.equal(stale.status, 404);
    assert.doesNotMatch(await stale.text(), /Rose 001|Rosa 001/);
  }
});

test('a session closed while waiting for the Saved frequency scan cannot disclose its counts', async t => {
  const [path] = await roses(t, owner, collection, 1);
  const reader = await signIn();
  assert.equal((await submit(await form(reader, path, path))).status, 303);
  const report = collection + '/search?q=Rose&mode=prefix&list=saved&frequency=base&focus=spatial.S100';
  const response = await whileBlocked(() => get(reader, report),
    'UPDATE partner_session_status SET closing_at=now()', 'LOCK saved_entries IN ACCESS EXCLUSIVE MODE');
  assert.equal(response.status, 404);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.doesNotMatch(await response.text(), /Rose|Garden|S100|Jardim/);
});

test('Split rechecks Mine if ownership changes while account controls load', async t => {
  const { first, right, ids, paths } = await personalRoses(t);
  const path = paths[0] + '?from=search&type=symbol&q=100&list=mine&hit=sign-1';
  assert.equal((await get(first, path)).status, 200);
  const changed = await whileBlocked(() => get(first, path),
    { text: 'UPDATE entries SET owner_id=$1 WHERE id=$2', values: [right, ids[0]] },
    'LOCK saved_entries IN ACCESS EXCLUSIVE MODE');
  assert.equal(changed.status, 404);
  assert.doesNotMatch(await changed.text(), /Rosa 001|Rose 001|Garden|sign-1/);
});

test('edits invalidate stale Split hits and frequency origins even when both Entries stay Saved', async t => {
  const { first, ids, paths } = await personalRoses(t);
  const options = 'type=symbol&q=100&list=saved';
  const report = '&frequency=base&returnPage=2&returnSelected=' + ids[13] + '&returnHit=signtext-2&focus=spatial.S100';
  const hit = paths[0] + '?from=search&' + options + '&hit=signtext-2' + report;
  assert.equal((await get(first, hit)).status, 200);
  await owner.query("UPDATE entries SET signtext='M520x520S15a10490x490' WHERE id=$1", [ids[13]]);
  for (const path of [hit, collection + '/search?' + options + report]) {
    const cleaned = await get(first, path);
    assert.equal(cleaned.status, 302);
    assert.doesNotMatch(cleaned.headers.get('location'), /returnSelected|returnHit/);
    assert.equal((await get(first, cleaned.headers.get('location'))).status, 200);
  }
  await owner.query("UPDATE entries SET signtext='M520x520S15a10490x490 M520x520S15a10490x490' WHERE id=$1", [ids[0]]);
  const rejected = await get(first, hit);
  assert.equal(rejected.status, 404);
  assert.doesNotMatch(await rejected.text(), /Rosa 001|Rose 001|signtext-2/);
});

test('Reader refreshes Mine after losing its implicit preview while loading account controls', async t => {
  const { first, ids } = await personalRoses(t);
  const path = collection + '/search?q=Rose&mode=prefix&spoken=en&sort=asc&list=mine&layout=reader';
  const before = await (await get(first, path)).text();
  assert.match(before, /Entries \(15\)/);
  assert.ok(before.includes('id="read-' + ids[0] + '"'));
  const changed = await whileBlocked(() => get(first, path),
    { text: 'UPDATE entries SET deleted_at=now() WHERE id=$1', values: [ids[0]] },
    'LOCK saved_entries IN ACCESS EXCLUSIVE MODE');
  assert.equal(changed.status, 302);
  assert.equal(changed.headers.get('location'), path);
  assert.ok(!(await changed.text()).includes(ids[0]));
  const after = await (await get(first, path)).text();
  assert.match(after, /Entries \(14\)/);
  assert.ok(!after.includes(ids[0]));
  assert.ok(after.includes('id="read-' + ids[2] + '"'));
});
