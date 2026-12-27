import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { Client, Pool } from 'pg';
import express from 'express';
import { clickAndNavigate, enterAndNavigate } from '../support/navigation.js';
import { checkSavedRoses, roses } from '../support/roses.js';
import { startDatabase } from '../support/service.js';
import { grantWebAccess, httpsFixture, login } from '../support/login.js';
import { createApp } from '../dist/app.js';

let owner, origin, db;
const collection = '/en/collections/00000000-0000-4000-8000-000000000001';
const id = '10000000-0000-4000-8000-000000000001';
const entry = collection + '/entries/' + id;
const saved = collection + '?list=saved';
const get = (path, cookie = '') => fetch(origin + path, { headers: { cookie } });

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
  const issuer = await login(listen, '127.0.0.2');
  const app = express();
  origin = await listen('127.0.0.1', app);
  app.use(createApp(db, {
    SIGNPUDDLE_ORIGIN: origin, OIDC_ISSUER: issuer.issuer, OIDC_SITE: 'synthetic.test',
    OIDC_CLIENT_ID: 'synthetic', OIDC_CLIENT_SECRET: 'synthetic-secret',
  }));
});

test('a visitor starts with an empty Saved list and can return to All', async () => {
  const page = await get(saved);
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /Entries \(0\)/);
  assert.match(html, /No saved Entries/);
  assert.ok(html.includes('href="' + collection + '">All'));
  assert.doesNotMatch(html, /Flower/);
});

async function bookmark(path, cookie, target = entry) {
  const page = await get(path, cookie);
  assert.equal(page.status, 200);
  assert.equal(page.headers.get('cache-control'), 'private, no-store');
  const header = page.headers.get('set-cookie');
  if (header) {
    assert.match(header, /^__Host-signpuddle-visit=[\w-]{43}; Path=\/; HttpOnly; Secure; SameSite=Lax$/);
    cookie = header.split(';')[0];
  }
  const action = target + '/bookmark';
  const html = await page.text();
  const form = html.split('<form ').find(text => text.includes('action="' + action + '"'));
  assert.ok(form, 'Expected a visit bookmark form for ' + target);
  const values = Object.fromEntries(Array.from(form.split('</form>')[0].matchAll(/name="(\w+)" value="([^"]*)"/g),
    ([, name, value]) => [name, value.replaceAll('&amp;', '&')]));
  return { action, values, cookie, html };
}

function submit({ action, values, cookie, ip = '192.0.2.50' }, source = origin) {
  return fetch(origin + action, {
    method: 'POST', redirect: 'manual', body: new URLSearchParams(values), headers: { origin: source, cookie, 'x-forwarded-for': ip },
  });
}

test('duplicate adds from Cards save once for this browser and Split can remove', async () => {
  const add = await bookmark(collection);
  assert.match(add.html, /aria-label="Save for this visit" aria-pressed="false" title="Save for this visit"/);
  const { cookie } = add;
  for (const response of await Promise.all([submit(add), submit(add)])) {
    assert.equal(response.status, 303);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    assert.equal(response.headers.get('location'), collection + '#bookmark-' + id);
  }
  const list = await (await get(saved, cookie)).text();
  assert.match(list, /Entries \(1\)/);
  assert.match(list, /aria-label="Remove from this visit" aria-pressed="true" title="Remove from this visit"/);
  assert.match(list, /Flower/);
  assert.doesNotMatch(await (await get(saved)).text(), /Flower/);
  const remove = await bookmark(entry + '?from=browse&list=saved', cookie);
  assert.match(remove.html, /title="Remove from this visit"/);
  assert.match(remove.html, />\s*Saved for this visit\s*<\/button>/);
  assert.match(remove.html, /across devices/);
  assert.ok(remove.html.includes('rel="bookmark" href="' + entry + '"'));
  assert.equal((await submit(remove)).status, 303);
  assert.doesNotMatch(await (await get(saved, cookie)).text(), /Flower/);
});

test('Saved precedes paging, search ranking, sign matching and frequency counts', async t => {
  let cookie;
  await checkSavedRoses(t, owner, collection, {
    scope: 'visit',
    async save(path) {
      const add = await bookmark(path, cookie, path);
      cookie = add.cookie;
      return submit(add);
    },
    removeForm: (path, target) => bookmark(path, cookie, target),
    get: path => get(path, cookie),
  });
  const mine = collection.replace('/en/', '/pt-BR/') + '?list=mine';
  const anonymous = await get(mine, cookie);
  assert.equal(anonymous.status, 422);
  const feedback = await anonymous.text();
  assert.match(feedback, /Entre para ver suas entradas/);
  assert.ok(feedback.includes('/auth/sign-in?returnTo=' + encodeURIComponent(mine)));
  assert.doesNotMatch(feedback, /Flower|Rose 001/);
  for (const query of ['?list=saved&list=saved', '/search?q=Rose&list=other']) {
    assert.equal((await get(collection + query, cookie)).status, 422);
  }
});

test('canceling sign-in returns once to Split and keeps the browser bookmarks separate from an account', async () => {
  const add = await bookmark(entry);
  const { cookie } = add;
  assert.equal((await submit(add)).status, 303);
  const path = entry + '?from=browse&list=saved&layout=reader';
  async function authorize(destination = path) {
    const start = await fetch(origin + '/auth/sign-in?returnTo=' + encodeURIComponent(destination), {
      headers: { cookie }, redirect: 'manual',
    });
    const url = start.headers.get('location');
    assert.doesNotMatch(url, /saved|bookmark|entries|returnTo/);
    const redirect = await fetch(url, { redirect: 'manual' });
    const callback = new URL(redirect.headers.get('location'));
    const binding = cookie + '; ' + start.headers.get('set-cookie').split(';')[0];
    return {
      callback,
      finish: (extra = '') => fetch(callback, { redirect: 'manual', headers: { cookie: binding + extra } }),
    };
  }
  const flow = await authorize();
  flow.callback.searchParams.delete('code');
  flow.callback.searchParams.set('error', 'access_denied');
  const cancel = await flow.finish();
  assert.equal(cancel.status, 303);
  assert.equal(cancel.headers.get('location'), path);
  assert.doesNotMatch(cancel.headers.get('set-cookie'), /signpuddle=|signpuddle-visit/);
  assert.equal((await flow.finish()).status, 400);
  assert.match(await (await get(path, cookie)).text(), /Remove from this visit/);
  assert.match(await (await get(saved, cookie)).text(), /Flower/);

  const selection = saved + '&selected=' + id + '&layout=reader';
  const success = await (await authorize(selection)).finish();
  const session = success.headers.getSetCookie().find(item => item.startsWith('__Host-signpuddle=')).split(';')[0];
  const both = cookie + '; ' + session;
  assert.equal((await get('/auth/session', both)).status, 200);
  const signedIn = await get(success.headers.get('location'), both);
  assert.equal(signedIn.status, 200);
  const detail = await signedIn.text();
  assert.match(detail, /Flower/);
  const back = detail.match(/rel="up" href="([^"]+)"/)[1].replaceAll('&amp;', '&');
  assert.match(await (await get(back, both)).text(), /Flower/);
  assert.match(detail, /Save to account/);
  assert.doesNotMatch(detail, /Remove from this visit|Save for this visit/);
  assert.equal((await get(path, both)).status, 404);
  assert.doesNotMatch(await (await get(saved, both)).text(), /Flower/);
  const remove = await bookmark(entry, cookie);
  assert.equal((await submit({ ...remove, cookie: both })).status, 403);
  const swapped = await authorize();
  swapped.callback.searchParams.delete('code');
  swapped.callback.searchParams.set('error', 'access_denied');
  assert.equal((await swapped.finish('; ' + session)).status, 403);
  assert.equal((await swapped.finish()).status, 400);
  assert.match(await (await get(saved, cookie)).text(), /Flower/);
});

test('cross-origin, substituted, malformed and expired forms cannot change either visit', async () => {
  const first = await bookmark(collection);
  const second = await bookmark(entry);
  assert.notEqual(first.cookie, second.cookie);
  const { values, cookie } = first;
  for (const [form, source] of [
    [first, 'https://elsewhere.example'], [first, 'null'], [{ ...first, cookie: '' }],
    [{ ...first, cookie: second.cookie }], [{ ...first, values: { ...values, change: 'remove' } }],
    [{ ...first, values: { ...values, csrf: 'wrong' } }],
    [{ ...first, values: { ...values, path: 'https://elsewhere.example' } }],
    [{ ...first, action: first.action.replace('000001/bookmark', '000002/bookmark') }],
    [{ ...first, values: [...Object.entries(values), ['change', 'remove']] }],
  ]) {
    const response = await submit(form, source);
    assert.equal(response.status, 403);
    assert.equal(response.headers.get('location'), null);
    assert.doesNotMatch(await response.text(), /Flower|elsewhere|10000000-0000/);
  }
  for (const browser of [first, second]) assert.match(await (await get(saved, browser.cookie)).text(), /Entries \(0\)/);
  assert.equal((await submit(first)).status, 303);
  const remove = await bookmark(entry, cookie);
  assert.equal((await submit({ ...remove, cookie: second.cookie })).status, 403);
  assert.match(await (await get(saved, cookie)).text(), /Flower/);
  await owner.query("UPDATE visit_bookmarks SET expires_at=now() - interval '1 second'");
  assert.equal((await submit(first)).status, 403);
  assert.doesNotMatch(await (await get(saved, cookie)).text(), /Flower/);
  const fresh = await bookmark(collection, cookie);
  assert.notEqual(fresh.cookie, cookie);
  assert.equal((await submit({ ...first, cookie: fresh.cookie })).status, 403);
  assert.match(await (await get(saved, fresh.cookie)).text(), /Entries \(0\)/);
});

test('withdrawal hides saved Entries from lists, search, previews and stale forms', async t => {
  const [target] = await roses(t, owner, collection, 1);
  const add = await bookmark(target, undefined, target);
  const { cookie } = add;
  assert.equal((await submit(add)).status, 303);
  const remove = await bookmark(target, cookie, target);
  const eid = target.split('/').pop();
  const preview = saved + '&layout=reader&selected=' + eid;
  assert.match(await (await get(preview, cookie)).text(), /Rose 001/);
  for (const [hide, restore] of [
    ['UPDATE entries SET deleted_at=now() WHERE topic=\'Garden\'', 'UPDATE entries SET deleted_at=NULL'],
    ['UPDATE collections SET public_level=0 WHERE legacy_sgn=42', 'UPDATE collections SET public_level=1 WHERE legacy_sgn=42'],
    ['UPDATE collections SET archived_at=now() WHERE legacy_sgn=42', 'UPDATE collections SET archived_at=NULL WHERE legacy_sgn=42'],
  ]) {
    await owner.query(hide);
    try {
      for (const path of [saved, collection + '/search?q=Rose&mode=prefix&list=saved', preview, target]) {
        const page = await get(path, cookie);
        const html = await page.text();
        if (page.status === 200) assert.match(html, /Entries \(0\)/);
        else assert.equal(page.status, 404);
        assert.ok(!html.includes(eid));
        assert.doesNotMatch(html, /Rose 001/);
      }
      for (const form of [add, remove]) {
        const denied = await submit(form);
        assert.equal(denied.status, 404);
        assert.doesNotMatch(await denied.text(), /Rose 001/);
      }
    } finally {
      await owner.query(restore);
    }
    assert.match(await (await get(saved, cookie)).text(), /Rose 001/);
  }
});

test('Columns keeps the Saved link in place as a passage loads after bookmarking', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    ignoreHTTPSErrors: true, javaScriptEnabled: false, viewport: { width: 1440, height: 900 },
  });
  page.setDefaultTimeout(4000);
  await page.setExtraHTTPHeaders({ 'x-forwarded-for': '192.0.2.20' });
  const root = origin + collection.replace('/en/', '/ar/');
  const path = root + '/search?q=Flo&mode=prefix&spoken=pt&sort=desc&layout=columns';
  await page.goto(path);
  const passage = Promise.withResolvers();
  await page.route('**/signtext.svg', async route => {
    await passage.promise;
    await route.continue();
  });
  await page.getByRole('button', { name: 'حفظ لهذه الزيارة' }).press('Enter');
  await page.getByRole('button', { name: 'إزالة من هذه الزيارة' }).and(page.locator(':focus')).waitFor();
  const savedLink = page.getByRole('link', { name: 'المحفوظة', exact: true });
  await page.evaluate(() => document.fonts.ready);
  await savedLink.scrollIntoViewIfNeeded();
  const { y } = await savedLink.boundingBox();
  passage.resolve();
  await page.locator('img.signtext').evaluate(image => image.decode());
  await page.waitForURL(path + '#bookmark-' + id);
  assert.equal((await savedLink.boundingBox()).y, y);
});

test('keyboard and touch keep Saved private through localized search, Split, Back and removal', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const other = await browser.newPage({ ignoreHTTPSErrors: true });
  let address = 10;
  for (const javaScriptEnabled of [false, true]) {
    for (const [locale, save, remove, list, empty, expired] of [
      ['en', 'Save for this visit', 'Remove from this visit', 'Saved', 'No saved Entries', 'expired'],
      ['pt-BR', 'Salvar nesta visita', 'Remover desta visita', 'Salvas', 'Nenhuma entrada salva', 'expirou'],
      ['ar', 'حفظ لهذه الزيارة', 'إزالة من هذه الزيارة', 'المحفوظة', 'لا توجد مداخل محفوظة', 'انتهت'],
    ]) {
      const page = await browser.newPage({ javaScriptEnabled, ignoreHTTPSErrors: true, hasTouch: true });
      await page.setExtraHTTPHeaders({ 'x-forwarded-for': '192.0.2.' + address++ });
      page.setDefaultTimeout(4000);
      const root = origin + collection.replace('/en/', '/' + locale + '/');
      const button = name => page.getByRole('button', { name, exact: true });
      const fits = async () => {
        assert.equal(await page.locator('html').getAttribute('dir'), locale === 'ar' ? 'rtl' : 'ltr');
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      };
      for (const [width, height] of [[390, 844], [768, 1024], [1440, 900]]) {
        await page.setViewportSize({ width, height });
        const path = root + '/search?q=Flo&mode=prefix&spoken=pt&sort=desc&layout=columns';
        assert.equal((await page.goto(path)).status(), 200);
        await fits();
        const add = button(save);
        assert.ok(await add.evaluate(el => {
          const button = el.getBoundingClientRect();
          const card = el.closest('li').getBoundingClientRect();
          const inset = document.dir === 'rtl' ? button.left - card.left : card.right - button.right;
          return button.height >= 44 && button.width === button.height && el.scrollWidth <= el.clientWidth
            && inset >= 0 && inset < 10 && button.top - card.top < 10 && !el.innerText.trim();
        }));
        await enterAndNavigate(add);
        await button(remove).waitFor();
        assert.ok(await button(remove).evaluate(el => el === document.activeElement));
        assert.equal(page.url().split('#')[0], path);
        await page.getByRole('link', { name: list, exact: true }).tap();
        const url = path.replace('&layout', '&list=visit&layout');
        await page.waitForURL(url);
        assert.equal(page.url(), url);
        await fits();
        await other.goto(url);
        assert.equal(await other.getByRole('listitem').count(), 0);
        await clickAndNavigate(page.getByRole('link', { name: /Flower/ }));
        const share = await page.locator('[rel=bookmark]').getAttribute('href');
        assert.equal(origin + share, root + '/entries/' + id);
        await page.goBack();
        assert.equal(page.url(), url);
        await clickAndNavigate(page.getByRole('link', { name: /Flower/ }));
        const savedLabel = { en: 'Saved for this visit', 'pt-BR': 'Salva nesta visita', ar: 'تم الحفظ لهذه الزيارة' };
        await button(savedLabel[locale]).press('Enter');
        await page.waitForURL(url + '#visit-removed');
        const status = page.getByRole('status').filter({ hasText: empty });
        assert.ok(await status.isVisible());
        assert.equal(await page.locator(':focus').getAttribute('id'), 'visit-removed');
        await fits();
      }
      await page.goto(root);
      await page.context().clearCookies();
      await clickAndNavigate(button(save));
      const error = page.getByRole('heading', { level: 1 });
      assert.ok((await error.innerText()).includes(expired));
      assert.ok(await error.evaluate(el => el === document.activeElement));
      await fits();
      await page.context().close();
    }
  }
});

test('a concurrent last slot cannot exceed 100 bookmarks or evict earlier choices', async t => {
  const paths = await roses(t, owner, collection, 101);
  let cookie;
  const forms = [];
  for (const [index, path] of paths.entries()) {
    const form = await bookmark(path, cookie, path);
    cookie = form.cookie;
    form.ip = '192.0.2.' + (index < 60 ? 80 : 81);
    if (index < 99) assert.equal((await submit(form)).status, 303);
    else forms.push(form);
  }
  const responses = await Promise.all(forms.map(form => submit(form)));
  assert.deepEqual(responses.map(response => response.status).sort(), [303, 409]);
  assert.match(await responses.find(response => response.status === 409).text(), /100 bookmarks/);
  assert.match(await (await get(saved, cookie)).text(), /Entries \(100\)/);
  assert.match((await bookmark(paths[0], cookie, paths[0])).html, /Remove from this visit/);
  const last = await (await get(saved + '&sort=asc&page=9', cookie)).text();
  assert.ok(last.includes('Rose 100') !== last.includes('Rose 101'));
});

test('removing a selected Reader result keeps the filters and announces removal', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ ignoreHTTPSErrors: true, javaScriptEnabled: false, viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(3000);
  await page.goto(origin + entry);
  await clickAndNavigate(page.getByRole('button', { name: 'Save', exact: true }));
  await page.goto(origin + saved + '&selected=' + id + '&layout=reader#preview');
  await page.getByRole('button', { name: 'Remove from this visit' }).press('Enter');
  await page.waitForURL(origin + saved + '&layout=reader#visit-removed');
  assert.equal(await page.locator(':focus').innerText(), 'Bookmark removed.');
  assert.match(await page.locator('main').innerText(), /No saved Entries/);
});

test('visit form limits and temporary failures give localized feedback without saving', async () => {
  const path = entry.replace('/en/', '/pt-BR/');
  const add = await bookmark(path, undefined, path);
  const large = await submit({ ...add, values: { ...add.values, extra: 'x'.repeat(33000) } });
  assert.equal(large.status, 413);
  assert.match(await large.text(), /O formulário enviado é muito grande/);
  await owner.query('REVOKE UPDATE (entries) ON visit_bookmarks FROM health_probe');
  try {
    const outage = await submit(add);
    assert.equal(outage.status, 503);
    assert.equal(outage.headers.get('cache-control'), 'private, no-store');
    const html = await outage.text();
    assert.match(html, /Serviço indisponível/);
    assert.doesNotMatch(html, /Flower|visit_bookmarks|health_probe/);
  } finally {
    await owner.query('GRANT UPDATE (entries) ON visit_bookmarks TO health_probe');
  }
  assert.match(await (await get(saved, add.cookie)).text(), /Entries \(0\)/);
  assert.equal((await submit(add)).status, 303);
});

test('a phone preview stays open after saving, and empty Saved searches keep recovery links', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ ignoreHTTPSErrors: true, javaScriptEnabled: false, viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(3000);
  await page.goto(origin + collection + '?layout=reader#preview');
  const preview = page.getByRole('complementary');
  await clickAndNavigate(preview.getByRole('button', { name: 'Save for this visit' }));
  assert.equal(page.url(), origin + collection + '?layout=reader#preview');
  assert.ok(await preview.getByRole('button', { name: 'Remove from this visit' }).isVisible());
  await page.goto(origin + collection + '/search?q=missing&mode=prefix&list=saved');
  const status = page.getByRole('status');
  assert.ok(await status.getByRole('link', { name: 'Edit search' }).isVisible());
  assert.equal(await status.getByRole('link', { name: /Browse all entries/i }).getAttribute('href'), collection);
});

test('Saved frequency removal clears only the removed position on Back', async t => {
  const [first, second] = await roses(t, owner, collection, 2);
  const add = await bookmark(first, undefined, first);
  const { cookie } = add;
  assert.equal((await submit(add)).status, 303);
  assert.equal((await submit(await bookmark(second, cookie, second))).status, 303);
  const base = collection + '/search?type=symbol&q=100&list=saved';
  const selected = first.split('/').pop();
  const focus = '&frequency=base&returnPage=1&returnSelected=' + selected + '&returnHit=sign-1&focus=spatial.S100';
  for (const target of [second, first]) {
    const query = base + '&selected=' + target.split('/').pop() + '&hit=sign-1' + focus;
    const remove = await bookmark(query, cookie, target);
    const response = await submit(remove);
    assert.equal(response.status, 303);
    const report = await get(response.headers.get('location'), cookie);
    assert.equal(report.status, 200);
    const back = (await report.text()).match(/href="([^"]+)">Back to search results/)[1].replaceAll('&amp;', '&');
    assert.equal(back, target === first ? base : base + '&selected=' + selected + '&hit=sign-1#sign-1-' + selected);
    assert.equal((await get(back, cookie)).status, 200);
  }
});

test('signing in at a second Saved frequency hit leaves both Back links usable', async t => {
  const [first, second] = await roses(t, owner, collection, 2);
  const add = await bookmark(first, undefined, first);
  const { cookie } = add;
  assert.equal((await submit(add)).status, 303);
  assert.equal((await submit(await bookmark(second, cookie, second))).status, 303);
  const base = collection + '/search?type=symbol&q=100&list=saved';
  const report = base + '&selected=' + second.split('/').pop() + '&hit=sign-1&frequency=base&returnPage=1' +
    '&returnSelected=' + first.split('/').pop() + '&returnHit=sign-1&focus=spatial.S100';
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ ignoreHTTPSErrors: true, javaScriptEnabled: false });
  page.setDefaultTimeout(4000);
  const [name, value] = cookie.split('=');
  await page.context().addCookies([{ name, value, url: origin, secure: true, httpOnly: true }]);
  await page.goto(origin + report);
  await clickAndNavigate(page.getByRole('link', { name: 'Sign in' }));
  assert.equal(page.url().split('?')[0], origin + second);
  await clickAndNavigate(page.locator('[rel=up]'));
  await clickAndNavigate(page.getByRole('link', { name: 'Back to search results' }));
  const visit = base.replace('list=saved', 'list=visit');
  assert.equal(page.url(), origin + visit + '&selected=' + first.split('/').pop() + '&hit=sign-1#sign-1-' + first.split('/').pop());
  assert.equal(await page.locator('.lists [aria-current]').innerText(), 'Saved for this visit');
  assert.equal(await page.getByRole('listitem').count(), 2);
  await clickAndNavigate(page.getByRole('link', { name: 'Saved', exact: true }));
  assert.match(await page.getByRole('status').innerText(), /No saved Entries/);
});

test('a bookmarked search hit follows its current page when another tab removes an earlier Entry', async t => {
  const paths = await roses(t, owner, collection, 13);
  let cookie;
  for (const path of paths) {
    const add = await bookmark(path, cookie, path);
    cookie = add.cookie;
    assert.equal((await submit(add)).status, 303);
  }
  const last = paths.at(-1).split('/').pop();
  const base = collection + '/search?type=query&q=QS100uu&sort=asc&list=visit&selected=' + last;
  const report = '&layout=reader&hit=sign-1&frequency=base&returnPage=2&focus=spatial.S100';
  const path = base + '&page=2' + report;
  assert.match(await (await get(path, cookie)).text(), /Rose 013/);
  assert.equal((await submit(await bookmark(paths[0], cookie, paths[0]))).status, 303);
  const moved = await get(path, cookie);
  assert.equal(moved.url, origin + base + report);
  assert.equal(moved.status, 200);
  assert.ok((await moved.text()).includes('id="sign-1-' + last + '"'));
});
