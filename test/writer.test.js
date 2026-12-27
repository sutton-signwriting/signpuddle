import { decodedWidth, revisionForm } from '../support/media.js';
import { clickAndNavigate, enterAndNavigate, navigate, tapAndNavigate } from '../support/navigation.js';
import { assignmentConfirmation, assignmentFields } from '../support/reassignment.js';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { before, beforeEach, test } from 'node:test';
import express from 'express';
import { Client, Pool } from 'pg';
import { chromium } from 'playwright';
import { createApp } from '../dist/app.js';
import { grantWebAccess, httpsFixture, login } from '../support/login.js';
import { startDatabase } from '../support/service.js';

const collection = '/en/collections/00000000-0000-4000-8000-000000000001';
const entry = collection + '/entries/10000000-0000-4000-8000-000000000001';
const create = collection + '/entries/new';
const sign = 'L520x520S10000490x490';
let listen, db, origin, owner, provider, alternate, serve, withdraw;
let visitor = 0;

before(async t => {
  t.after(() => db.end());
  t.after(() => owner?.end());
  const { ownerUrl, webUrl } = await startDatabase(t);
  execFileSync(process.execPath, ['dist/migrate.js'], { env: { DATABASE_URL: ownerUrl } });
  owner = new Client({ connectionString: ownerUrl });
  await owner.connect();
  await grantWebAccess(owner);
  db = new Pool({ connectionString: webUrl });

  listen = await httpsFixture(t);
  provider = await login(listen, '127.0.0.2');
  alternate = await login(listen, '127.0.0.3');
  const app = express();
  origin = await listen('127.0.0.1', app);
  let service;
  serve = (issuer, options = {}) => {
    service = createApp(db, {
      SIGNPUDDLE_ORIGIN: origin, OIDC_ISSUER: issuer.issuer, OIDC_SITE: 'synthetic.test',
      OIDC_CLIENT_ID: 'synthetic', OIDC_CLIENT_SECRET: 'synthetic-secret', ...options,
    }, id => withdraw(id));
  };
  app.use((req, res) => service(req, res));
});

beforeEach(async () => {
  visitor++;
  for (const key of Object.keys(provider.response)) delete provider.response[key];
  serve(provider);
  withdraw = async () => {};
  // PostgreSQL can abort a cascading fixture reset on a deadlock. Retry only
  // that rolled-back statement, never the test or its application requests.
  const reset = 'TRUNCATE collections, principals CASCADE';
  for (let attempt = 0; ; attempt++) {
    try {
      await owner.query(reset);
      break;
    } catch (error) {
      if (error.code !== '40P01' || attempt >= 2) throw error;
    }
  }
  await owner.query(await readFile('db/demo.sql', 'utf8'));
  await owner.query('UPDATE collections SET registered_level=2 WHERE public_level=1');
});

async function browserPage(t, javaScriptEnabled = false, viewport) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({ ignoreHTTPSErrors: true, javaScriptEnabled, viewport, hasTouch: viewport?.width < 1000 });
  const page = await context.newPage();
  page.setDefaultTimeout(4000);
  await page.goto(origin + collection);
  await clickAndNavigate(page.getByRole('link', { name: 'Sign in' }));
  return page;
}

test('without JS a writer saves unfinished FSW and resumes from My drafts after cancel', async t => {
  const page = await browserPage(t);
  await clickAndNavigate(page.getByText('New Entry', { exact: true }));
  await page.locator('[name=sign]').fill('L520');
  await page.locator('[name=text]').fill('private <draft>');
  await clickAndNavigate(page.getByRole('button', { name: 'Save draft' }));
  assert.equal(page.url(), origin + create);
  await clickAndNavigate(page.getByText('Cancel'));
  assert.equal(page.url(), origin + collection);
  await clickAndNavigate(page.getByText('My drafts'));
  await clickAndNavigate(page.getByRole('link', { name: /Jardim/ }));
  assert.equal(await page.locator('[name=sign]').inputValue(), 'L520');
  assert.equal(await page.locator('[name=text]').inputValue(), 'private <draft>');
});

test('a no-JS writer previews validated FSW, publishes ordered terms and edits the shared Entry', async t => {
  const page = await browserPage(t);
  await page.goto(origin + create);
  const submit = name => clickAndNavigate(page.getByRole('button', { name, exact: true }));
  const fill = (field, value) => page.locator('[name=' + field + ']').fill(value);
  await fill('sign', sign + 'junk');
  await fill('topic', '  Birds & trees  ');
  await fill('terms', 'Arvore\nÁrvore');
  await fill('attribution', 'Synthetic artist');
  await submit('Publish');
  assert.match(await page.getByRole('alert').innerText(), /Invalid/);
  assert.equal(await page.locator("[aria-invalid=true]").getAttribute("name"), "sign");
  assert.equal(await page.getByLabel('Topic').inputValue(), 'Birds & trees');
  await submit('Save draft');
  assert.equal(await page.getByLabel('Topic').inputValue(), 'Birds & trees');
  await fill('sign', sign);
  await fill('signtext', sign + ' S38700463x496');
  await submit('Preview');
  assert.ok(await page.getByText('Birds & trees', { exact: true }).isVisible());
  assert.equal(await page.locator('img[src^="data:"]').count(), 2);
  assert.doesNotMatch(await (await fetch(origin + collection)).text(), /Arvore/);
  await submit('Publish');
  const url = page.url();
  assert.match(url, /entries\/[a-f0-9-]{36}$/);
  const visitor = await page.context().browser().newPage({ ignoreHTTPSErrors: true, javaScriptEnabled: false });
  await visitor.goto(url);
  assert.equal(await visitor.getByRole('heading', { level: 1 }).innerText(), 'Arvore · Árvore');
  assert.ok(await visitor.getByText('Synthetic artist', { exact: true }).isVisible());
  await visitor.close();
  assert.equal(await page.getByRole('link', { name: 'Share Entry' }).getAttribute('href'), new URL(url).pathname);
  await owner.query('UPDATE collections SET registered_level=1 WHERE legacy_sgn=42');
  assert.equal((await page.request.get(url + '/edit')).status(), 200);
  await page.reload();
  await clickAndNavigate(page.getByText('Edit Entry'));
  assert.equal(await page.locator('[name=terms]').inputValue(), 'Arvore\nÁrvore');
  assert.equal(await page.getByLabel('Topic').inputValue(), 'Birds & trees');
  await fill('terms', 'Tree');
  await submit('Publish');
  assert.equal(page.url(), url);
  const edited = await (await fetch(url)).text();
  assert.match(edited, /Tree/);
  assert.match(edited, /Birds &amp; trees/);
  await clickAndNavigate(page.getByText('My drafts'));
  assert.equal(await page.getByText(/Jardim/).count(), 0);
});

const location = res => res.headers.get('location');
const headers = cookie => ({ cookie, 'x-forwarded-for': '192.0.2.' + visitor });
const get = (path, cookie = '') => fetch(origin + path, { headers: headers(cookie), redirect: 'manual' });
const post = (path, cookie, fields, source = origin) => fetch(origin + path, {
  method: 'POST', redirect: 'manual', headers: { ...headers(cookie), origin: source }, body: new URLSearchParams(fields),
});
async function finish(response, previous = '') {
  assert.equal(response.status, 303);
  const redirect = await fetch(location(response), { redirect: 'manual' });
  const cookie = response.headers.get('set-cookie').split(';')[0] + '; ' + previous;
  return fetch(location(redirect), { headers: { cookie }, redirect: 'manual' });
}
async function signIn(sub = randomUUID(), issuer = provider) {
  issuer.response.claims = { sub };
  issuer.response.profile = { sub, site_grants: [] };
  const done = await finish(await get('/auth/sign-in'));
  assert.equal(done.status, 303);
  return done.headers.getSetCookie().find(item => item.startsWith('__Host-signpuddle=')).split(';')[0];
}
async function form(path, cookie) {
  const response = await get(path, cookie);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  const html = await response.text();
  const value = field => new RegExp('name="' + field + '" value="([^"]*)"').exec(html)?.[1];
  return { csrf: value('csrf'), binding: value('binding') };
}

test('a rejected publication identifies the action and explains how to correct the missing writing', async () => {
  const cookie = await signIn();
  const result = await post(create, cookie, {
    ...await form(create, cookie), action: 'publish', terms: 'Fern', detail: 'Private notes',
  });
  assert.equal(result.status, 422);
  const feedback = await result.text();
  assert.ok(feedback.includes('Enter a sign or passage before publishing.'));
  assert.match(feedback, /Private notes/);
  assert.match(await (await get(create, cookie)).text(), /Private notes/);
  assert.doesNotMatch(await (await get(collection)).text(), /Fern|Private notes/);
  assert.equal((await owner.query('SELECT FROM audit_events')).rowCount, 0);
});

test('Split preserves original credit when a second writer changes the attribution', async () => {
  await owner.query('UPDATE collections SET registered_level=3 WHERE legacy_sgn=42');
  const author = await signIn();
  const created = await post(create, author, {
    ...await form(create, author), action: 'publish', sign, attribution: 'First <artist>', terms: 'Oak',
  });
  assert.equal(created.status, 303);
  const path = location(created);
  const editor = await signIn();
  const change = path + '/edit';
  const revised = await post(change, editor, {
    ...await form(change, editor), action: 'publish', sign, attribution: 'Garden team', terms: 'Elm', editCredit: 'Second <writer>',
  });
  assert.equal(revised.status, 303);
  const html = await (await get(path)).text();
  assert.match(html, /Original credit.*First &lt;artist&gt;/s);
  assert.match(html, /Attribution · .*Garden team/);
  assert.deepEqual(html.match(/Revision [0-9]+/g), ['Revision 2', 'Revision 1']);
  assert.match(html, /Revision 2.*Second &lt;writer&gt;.*Terms · Attribution/s);
  assert.match(html, /Revision 1.*Terms · Sign · Attribution/s);
  assert.doesNotMatch(html, /Earlier revisions|entry-create|entry-edit|<writer>|Oak/);
  for (const { id, subject } of (await owner.query('SELECT id, subject FROM principals')).rows) {
    assert.ok(!html.includes(id) && !html.includes(subject));
  }
});

test('failed publication rolls back history and current access protects the entire revision list', async () => {
  const cookie = await signIn();
  await owner.query(`UPDATE collections SET public_level=0, registered_level=0 WHERE legacy_sgn=42;
    INSERT INTO collection_grants(collection_id, principal_id, level, grantor_id, origin)
    SELECT collections.id, p.id, 3, p.id, 'fixture' FROM principals p CROSS JOIN collections WHERE legacy_sgn=42`);
  const change = entry + '/edit';
  const publish = async () => post(change, cookie, {
    ...await form(change, cookie), sign, action: 'publish', editCredit: 'Public editor', text: 'New meaning',
  });
  await owner.query('REVOKE INSERT ON audit_events FROM health_probe');
  try { assert.equal((await publish()).status, 503); }
  finally { await owner.query('GRANT INSERT ON audit_events TO health_probe'); }
  assert.equal((await owner.query('SELECT FROM entry_revisions')).rowCount, 0);
  const before = await (await get(entry, cookie)).text();
  assert.match(before, /Demo author/);
  assert.doesNotMatch(before, /New meaning|Public editor/);
  assert.match(await (await get(change, cookie)).text(), /Public editor/);
  assert.equal((await publish()).status, 303);
  const after = await (await get(entry, cookie)).text();
  assert.match(after, /Original credit.*Demo author.*Revision 2.*Public editor/s);
  assert.deepEqual(after.match(/Revision [0-9]+/g), ['Revision 2']);
  await owner.query('DELETE FROM collection_grants');
  for (const response of [await get(entry, cookie), await post(entry + '/preview', cookie, { field: 'sign', sign })]) {
    assert.equal(response.status, 404);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    assert.doesNotMatch(await response.text(), /New meaning|Demo author|Revision history|Public editor/);
  }
  assert.equal((await owner.query('SELECT FROM entry_revisions')).rowCount, 1);
});

for (const javaScriptEnabled of [false, true]) {
  test('localized Split revision history with JavaScript ' + javaScriptEnabled, async t => {
    await owner.query('UPDATE collections SET registered_level=3 WHERE legacy_sgn=42');
    const page = await browserPage(t, javaScriptEnabled, { width: 390, height: 844 });
    const credit = 'Illustrator'.repeat(16) + ' <فنان>';
    await page.goto(origin + entry + '/edit');
    const byline = page.getByLabel('Public credit for this edit');
    await byline.fill(credit);
    await page.getByRole('textbox', { name: 'Notes', exact: true }).fill('Revised note');
    await enterAndNavigate(page.getByRole('button', { name: 'Preview', exact: true }));
    assert.equal(await byline.inputValue(), credit);
    await page.getByRole('button', { name: 'Publish', exact: true }).tap();
    await page.waitForURL(origin + entry);
    await clickAndNavigate(page.getByRole('link', { name: 'Edit Entry' }));
    assert.equal(await byline.inputValue(), '');
    await page.getByRole('button', { name: 'Publish', exact: true }).press('Enter');
    await page.waitForURL(origin + entry);
    for (const [locale, title, original, fallback, unchanged, notes, gap, missing] of [
      ['en', 'Revision history', 'Original credit', 'Unknown editor', 'No content changes', 'Notes',
        'Earlier revisions are unavailable.', 'Entry not found'],
      ['pt-BR', 'Histórico de revisões', 'Crédito original', 'Editor desconhecido', 'Sem alterações de conteúdo', 'Notas',
        'As revisões anteriores não estão disponíveis.', 'Entrada não encontrada'],
      ['ar', 'سجل المراجعات', 'الإسهام الأصلي', 'المحرر غير معروف', 'لا تغييرات في المحتوى', 'ملاحظات',
        'المراجعات السابقة غير متاحة.', 'المدخل غير موجود'],
    ]) {
      const url = origin + entry.replace('/en/', '/' + locale + '/');
      for (const [width, height] of [[390, 844], [768, 1024], [1440, 900]]) {
        await page.setViewportSize({ width, height });
        await page.goto(url);
        assert.equal(await page.evaluate(() => document.dir), locale === 'ar' ? 'rtl' : 'ltr');
        assert.ok(await page.getByText(original + ' · Demo author').isVisible());
        const history = page.getByText(title, { exact: true });
        await history.press('Enter');
        assert.ok(await history.evaluate(el => document.activeElement === el && getComputedStyle(el).outlineWidth !== '0px'));
        assert.ok((await history.boundingBox()).height >= 44);
        const rows = await page.getByRole('listitem').filter({ hasText: /UTC|غرينتش|GMT/ }).allInnerTexts();
        assert.equal(rows.length, 2);
        assert.ok(rows[0].includes(fallback) && rows[0].includes(unchanged));
        assert.ok(rows[1].includes(credit) && rows[1].includes(notes));
        assert.ok(await page.getByText(gap, { exact: true }).isVisible());
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        await history.tap();
        assert.ok(await page.getByText(gap, { exact: true }).isHidden());
        const denied = await page.goto(url.replace('10000000-', '20000000-'));
        assert.equal(denied.status(), 404);
        assert.equal(await page.locator(':focus').innerText(), missing);
        assert.equal(await history.count(), 0);
        await page.goBack();
        assert.equal(page.url(), url);
        assert.ok(await history.isVisible());
      }
    }
  });
}

test('a blank first attribution keeps the localized fallback after an edit', async () => {
  await owner.query('UPDATE collections SET registered_level=3 WHERE legacy_sgn=42');
  const cookie = await signIn();
  const created = await post(create, cookie, {
    ...await form(create, cookie), action: 'publish', sign, attribution: ' \n\u00a0 ',
  });
  assert.equal(created.status, 303);
  const path = location(created);
  const change = path + '/edit';
  assert.equal((await post(change, cookie, {
    ...await form(change, cookie), action: 'publish', sign, attribution: 'Later attribution',
  })).status, 303);
  const html = await (await get(path.replace('/en/', '/pt-BR/'))).text();
  assert.match(html, /Autoria · .*Later attribution/);
  assert.match(html, /Crédito original · .*Autoria desconhecida/);
});

test('clearing only the public edit credit stays unsaved until explicitly saved', async t => {
  await owner.query('UPDATE collections SET registered_level=3 WHERE legacy_sgn=42');
  const page = await browserPage(t);
  await page.goto(origin + edit);
  const credit = page.getByLabel('Public credit for this edit');
  const submit = name => clickAndNavigate(page.getByRole('button', { name, exact: true }));
  await credit.fill('Previous credit');
  await submit('Save draft');
  assert.equal(await credit.inputValue(), 'Previous credit');
  await credit.fill('');
  await submit('Preview');
  assert.equal(await page.getByRole('status').innerText(), 'Unsaved changes');
  assert.equal(await credit.inputValue(), '');
  await submit('Publish');
  const html = await (await get(entry)).text();
  assert.match(html, /Unknown editor/);
  assert.doesNotMatch(html, /Previous credit/);
});

test('a writer publishes a topic visible on the Entry', async () => {
  const cookie = await signIn();
  const result = await post(create, cookie, {
    ...await form(create, cookie), action: 'publish', sign, topic: 'Garden birds',
  });
  assert.equal(result.status, 303);
  assert.match(await (await get(location(result))).text(), /Garden birds/);
  for (const reader of ['', cookie]) {
    const browse = await (await get(collection + '?topic=Garden+birds', reader)).text();
    assert.match(browse, /Entries \(1\)/);
    assert.ok(browse.includes(location(result)));
    assert.doesNotMatch(browse, /Flower/);
  }
});

test('only an explicit current edit can replace or clear a topic', async () => {
  await owner.query('UPDATE collections SET registered_level=3 WHERE legacy_sgn=42');
  const cookie = await signIn();
  const stale = await form(edit, cookie);
  const submit = async (changes, binding) => post(edit, cookie, {
    ...(binding ?? await form(edit, cookie)), action: 'publish', sign, ...changes,
  });
  const topic = '森'.repeat(100);
  assert.equal((await submit({ topic })).status, 303);
  assert.equal((await submit({ topic: 'Stale topic' }, stale)).status, 409);
  assert.ok((await (await get(entry)).text()).includes(topic));
  assert.equal((await submit({ text: 'New notes' })).status, 303);
  for (const bad of [topic + 'x', 'Two\nlines', 'Bad\0topic']) {
    assert.equal((await submit({ topic: bad })).status, 422);
  }
  const visible = await (await get(entry)).text();
  assert.ok(visible.includes(topic));
  assert.match(visible, /New notes/);
  assert.doesNotMatch(visible, /Stale topic/);
  assert.equal((await submit({ topic: '  ' })).status, 303);
  assert.ok(!(await (await get(entry)).text()).includes(topic));
});

test('revoking private access hides topic choices and blocks a previously opened edit', async () => {
  const cookie = await signIn();
  await owner.query(`
    UPDATE collections SET public_level=0, registered_level=0 WHERE legacy_sgn=42;
    INSERT INTO collection_grants (collection_id,principal_id,level,grantor_id,origin)
      SELECT c.id,p.id,3,p.id,'manual' FROM collections c, principals p WHERE legacy_sgn=42;
    UPDATE entries SET topic='Private plants' WHERE legacy_sid=1
  `);
  const open = await form(edit, cookie);
  assert.match(await (await get(collection, cookie)).text(), /Private plants/);
  await owner.query('DELETE FROM collection_grants');
  const denied = await post(edit, cookie, { ...open, action: 'publish', sign, topic: 'Rejected edit' });
  assert.equal(denied.status, 404);
  assert.doesNotMatch(await denied.text(), /Private plants/);
  const hidden = await get(collection, cookie);
  assert.equal(hidden.status, 404);
  assert.doesNotMatch(await hidden.text(), /Private plants|Rejected edit/);
  await owner.query('UPDATE collections SET public_level=1 WHERE legacy_sgn=42');
  assert.match(await (await get(entry, cookie)).text(), /Private plants/);
});

test('a late form deposits exactly once without a session and only the returning writer can recover it', async t => {
  const page = await browserPage(t);
  await page.goto(origin + create);
  await page.locator('[name=text]').fill('saved copy');
  await clickAndNavigate(page.getByRole('button', { name: 'Save draft' }));
  const binding = await page.locator('[name=binding]').inputValue();
  const csrf = await page.locator('#editor [name=csrf]').inputValue();
  const fields = { binding, csrf, action: 'publish', sign, text: 'late copy' };
  await owner.query("UPDATE partner_sessions SET last_activity=now()-interval '3 hours', signed_in_at=now()-interval '4 hours'");
  await page.context().clearCookies();
  for (const bad of [{ binding: '' }, { binding: randomUUID() }, { csrf: 'invalid' }]) {
    assert.equal((await post(create, '', { ...fields, ...bad })).status, 403);
  }
  assert.equal((await post(create, '', fields, 'https://other.test')).status, 403);
  assert.equal((await post(create.replace('001/', '002/'), '', fields)).status, 403);
  await page.locator('[name=text]').fill(fields.text);
  await page.locator('[name=sign]').fill(sign);
  await clickAndNavigate(page.getByRole('button', { name: 'Publish' }));
  assert.doesNotMatch(await page.content(), /saved copy|late copy/);
  assert.equal((await post(create, '', fields)).status, 403);
  assert.match(await (await get(collection)).text(), /Entries \(1\)/);
  const other = randomUUID();
  provider.response.profile = { sub: other };
  provider.response.claims = { sub: other };
  await clickAndNavigate(page.getByRole('link', { name: 'Sign in' }));
  assert.doesNotMatch(await page.content(), /saved copy|late copy/);
  await page.goto(origin + create);
  assert.doesNotMatch(await page.content(), /saved copy|late copy/);
  serve(alternate);
  await page.goto(origin + '/auth/sign-in?returnTo=' + create);
  assert.doesNotMatch(await page.content(), /saved copy|late copy/);
  serve(provider);
  delete provider.response.claims;
  provider.response.profile = { locale: 'ar', email: 'updated@example.test' };
  await page.goto(origin + '/auth/sign-in?returnTo=' + create);
  assert.equal(await page.locator('[name=text]').inputValue(), 'saved copy');
  assert.match(await page.content(), /late copy/);
  await clickAndNavigate(page.getByRole('button', { name: 'Use this version' }));
  assert.equal(await page.locator('[name=text]').inputValue(), 'late copy');
  assert.equal(await page.getByText('Use this version').count(), 0);
});

const edit = entry + '/edit';
const appointment = { site: 'synthetic.test', scope: 'region', country: 'BR', region: 'BR-SP', role: 'edit' };
test('a site-restricted edit requires both fresh matching authority and current Collection access', async () => {
  await owner.query('UPDATE collections SET registered_level=3, require_site_grant=true WHERE legacy_sgn=42');
  const cookie = await signIn();
  const login = provider.response;
  login.profile.site_grants = [appointment];
  await get('/en/', cookie);
  const submit = async text => post(edit, cookie, { ...await form(edit, cookie), action: 'publish', sign, text });
  for (const grants of [[], [{ ...appointment, role: 'admin' }], [{ ...appointment, region: 'BR-RJ' }]]) {
    login.profile.site_grants = grants;
    assert.equal((await submit('pending')).status, 403);
  }
  login.profile.site_grants = [appointment];
  login.userInfoUnavailable = true;
  assert.equal((await submit('deferred')).status, 503);
  assert.match(await (await get(edit, cookie)).text(), /deferred/);
  login.userInfoUnavailable = false;
  login.invalidToken = true;
  const challenge = await submit('awaiting reauthorization');
  assert.equal(new URL(location(challenge)).searchParams.get('prompt'), 'none');
  assert.doesNotMatch(location(challenge), /awaiting/);
  login.invalidToken = false;
  assert.equal(location(await finish(challenge, cookie)), edit + '?continued=1');
  assert.match(await (await get(edit, cookie)).text(), /awaiting reauthorization/);
  login.onUserInfo = () => owner.query("UPDATE collections SET region='BR-RJ' WHERE legacy_sgn=42");
  assert.equal((await submit('moved')).status, 409);
  await owner.query("UPDATE collections SET region='BR-SP' WHERE legacy_sgn=42");
  login.onUserInfo = () => owner.query('UPDATE collections SET registered_level=1, policy_revision=policy_revision+1 WHERE legacy_sgn=42');
  assert.equal((await submit('demoted')).status, 403);
  assert.match(await (await get(entry)).text(), /A sample passage/);
  assert.equal((await get(edit, cookie)).status, 403);
  await owner.query('UPDATE collections SET registered_level=3 WHERE legacy_sgn=42');
  delete login.onUserInfo;
  assert.match(await (await get(edit, cookie)).text(), /demoted/);
  assert.equal(location(await submit('approved')), entry);
  assert.match(await (await get(entry)).text(), /approved/);
});

test('autosave is visible, serialized with publish, and never extends idle time', async t => {
  const page = await browserPage(t, true);
  await page.goto(origin + create);
  await owner.query("UPDATE partner_sessions SET last_activity=now()-interval '1 hour', signed_in_at=now()-interval '2 hours'");
  await page.locator('[name=sign]').fill(sign);
  await page.getByLabel('Topic').fill('Autosaved topic');
  const status = page.getByRole('status');
  assert.match(await status.innerText(), /Unsaved/);
  await page.getByText('Draft saved', { exact: true }).waitFor();
  assert.equal((await owner.query("SELECT 1 FROM partner_sessions WHERE last_activity<now()-interval '55 minutes'")).rowCount, 1);
  await page.reload();
  assert.equal(await page.locator('[name=sign]').inputValue(), sign);
  assert.equal(await page.getByLabel('Topic').inputValue(), 'Autosaved topic');
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await page.route('**/entries/new', async route => {
    if (route.request().resourceType() === 'fetch') await gate;
    await route.continue();
  });
  await page.locator('[name=text]').fill('in flight');
  await page.getByText('Saving…', { exact: true }).waitFor();
  await page.locator('[name=text]').fill('last change');
  await page.getByLabel('Topic').fill('Final topic');
  await page.getByRole('button', { name: 'Publish' }).click();
  assert.equal(await page.locator('[name=text]').isEditable(), false);
  assert.equal(await page.getByLabel('Topic').isEditable(), false);
  release();
  await page.waitForURL(/entries\/[a-f0-9-]{36}$/);
  const published = await (await fetch(page.url())).text();
  assert.match(published, /last change/);
  assert.match(published, /Final topic/);
});

test('conflicting tabs keep both versions and require explicit discard of the selected revision', async t => {
  const page = await browserPage(t);
  await page.goto(origin + create);
  const second = await page.context().newPage();
  second.setDefaultTimeout(3000);
  await second.goto(origin + create);
  await page.locator('[name=text]').fill('first tab');
  await clickAndNavigate(page.getByRole('button', { name: 'Save draft' }));
  await second.locator('[name=text]').fill('other tab');
  await second.locator('[name=sign]').fill(sign);
  const response = second.waitForResponse(r => r.request().method() === 'POST');
  await clickAndNavigate(second.getByRole('button', { name: 'Publish' }));
  assert.equal((await response).status(), 409);
  await clickAndNavigate(second.getByRole('link', { name: 'Resume draft' }));
  assert.equal(await second.locator('[name=text]').inputValue(), 'first tab');
  assert.match(await second.content(), /other tab/);
  await clickAndNavigate(second.getByRole('button', { name: 'Use this version' }));
  await page.getByLabel('Confirm discard').check();
  await clickAndNavigate(page.getByRole('button', { name: 'Discard draft' }));
  assert.match(await page.content(), /draft or Entry changed/);
  await second.getByRole('button', { name: 'Discard draft' }).click();
  assert.equal(await second.locator('[name=text]').inputValue(), 'other tab');
  await second.getByLabel('Confirm discard').check();
  await clickAndNavigate(second.getByRole('button', { name: 'Discard draft' }));
  assert.equal(second.url(), origin + collection);
  await second.goto(origin + create);
  assert.equal(await second.locator('[name=text]').inputValue(), '');
});

test('deletion requires manage, recent sign-in, confirmation, current revision and withdrawal', async t => {
  const page = await browserPage(t);
  const path = entry + '/delete';
  assert.equal((await page.request.get(origin + path)).status(), 403);
  await owner.query(`INSERT INTO collection_grants (collection_id,principal_id,level,grantor_id,origin)
    SELECT c.id,p.id,4,p.id,'manual' FROM collections c, principals p WHERE legacy_sgn=42`);
  await page.goto(origin + entry);
  await clickAndNavigate(page.getByRole('link', { name: 'Delete Entry' }));
  assert.match(await page.getByRole('main').innerText(), /Current revision 1/);
  const review = page.getByRole('main');
  assert.match(await review.innerText(), /Jardim/);
  assert.match(await review.innerText(), /Flor · Flower/);
  assert.match(await review.innerText(), /attachments.*search.*downloads/i);
  assert.match(await review.innerText(), /A sample passage/);
  assert.match(await review.innerText(), /Left and right lanes/);
  for (const name of ['Sign', 'Passage']) {
    assert.ok(await decodedWidth(review.getByRole('img', { name, exact: true })) > 0);
  }
  assert.equal(await review.getByRole('checkbox').count(), 0);
  await clickAndNavigate(page.getByRole('button', { name: 'Confirm recent sign-in' }));
  await page.waitForURL(origin + path);
  assert.equal((await get(entry)).status, 200);
  assert.equal(await page.getByLabel('Confirm deletion').isChecked(), false);
  const cookie = (await page.context().cookies(origin)).map(c => c.name + '=' + c.value).join('; ');
  const data = { ...revisionForm(await page.content()), action: 'delete' };
  let withdrawals = 0;
  withdraw = async () => { withdrawals++; };
  const confirmed = { ...data, confirm: 'yes' };
  assert.equal((await post(path, cookie, confirmed, 'https://other.test')).status, 403);
  assert.equal((await post(path, cookie, { ...confirmed, csrf: 'invalid' })).status, 403);
  const missing = await post(path, cookie, data);
  assert.equal(missing.status, 422);
  assert.match(await missing.text(), /Review the Entry and confirm deletion/);
  assert.equal((await post(edit, cookie, {
    ...await form(edit, cookie), action: 'publish', sign, terms: 'Rose', text: 'New publication',
  })).status, 303);
  const conflict = await post(path, cookie, confirmed);
  assert.equal(conflict.status, 409);
  const feedback = await conflict.text();
  assert.match(feedback, /Nothing was deleted/);
  assert.ok(feedback.includes('href="' + entry + '"'));
  assert.doesNotMatch(feedback, /draft|New publication|name="revision"/i);
  assert.match(await readPage(entry, cookie), /New publication/);
  assert.equal((await post(path, cookie, { ...confirmed, revision: '2' })).status, 409);
  assert.equal(withdrawals, 0);
  assert.match(await readPage(entry, cookie), /New publication/);
  withdraw = async () => { throw Error(); };
  const failed = await post(path, cookie, { ...confirmed, ...revisionForm(await readPage(path, cookie)) });
  assert.equal(failed.status, 503);
  assert.ok((await failed.text()).includes('href="' + path + '"'));
  assert.equal((await get(entry)).status, 200);
  let withdrawn;
  withdraw = async id => { withdrawn = id; };
  await page.reload();
  await page.getByLabel('Confirm deletion').check();
  await clickAndNavigate(page.getByRole('button', { name: 'Delete Entry' }));
  assert.equal(page.url(), origin + collection);
  assert.equal(withdrawn, collection.split('/').at(-1));
  for (const url of [entry, entry + '/sign.svg', edit, path]) assert.equal((await get(url, cookie)).status, 404);
  assert.match(await (await get(collection)).text(), /Entries \(0\)/);
  assert.equal((await owner.query('SELECT 1 FROM entries WHERE legacy_sid=1 AND deleted_at IS NOT NULL AND revision=3')).rowCount, 1);
});

test('only the reviewed Entry, policy and sign-in can authorize deletion', async () => {
  const manager = await signIn();
  await owner.query(`UPDATE partner_sessions SET recent_auth_time=now();
    INSERT INTO collection_grants(collection_id,principal_id,level,grantor_id,origin)
    SELECT c.id,p.id,4,p.id,'manual' FROM collections c, principals p WHERE legacy_sgn=42`);
  const { rows: [other] } = await owner.query(`INSERT INTO entries(collection_id,sign)
    SELECT collection_id,sign FROM entries RETURNING id`);
  const path = entry + '/delete';
  const otherPath = collection + '/entries/' + other.id + '/delete';
  const fields = { ...revisionForm(await readPage(path, manager)), action: 'delete', confirm: 'yes' };
  let withdrawals = 0;
  withdraw = async () => { withdrawals++; };
  const denied = async (url, data) => {
    const response = await post(url, manager, data);
    assert.equal(response.status, 409);
    assert.doesNotMatch(await response.text(), /Flower|Jardim|name="review"/);
  };
  await denied(otherPath, fields);
  await denied(path, { ...fields, review: '' });
  await owner.query('UPDATE partner_sessions SET authorization_revision=authorization_revision+1');
  await denied(path, fields);
  const refreshed = { ...fields, ...revisionForm(await readPage(path, manager)) };
  await owner.query('UPDATE collections SET policy_revision=policy_revision+1');
  await denied(path, refreshed);
  assert.equal(withdrawals, 0);
  assert.equal((await owner.query('SELECT FROM active_entries WHERE revision=1')).rowCount, 2);
  assert.equal((await owner.query('SELECT FROM audit_events')).rowCount, 0);
});

test('deletion checks fresh regional Manage and reloads policy and permissions after the Collection lock', async () => {
  const cookie = await signIn();
  const path = entry + '/delete';
  await owner.query(`UPDATE partner_sessions SET recent_auth_time=now();
    UPDATE collections SET registered_level=1, require_site_grant=true WHERE legacy_sgn=42;
    INSERT INTO collection_grants(collection_id,principal_id,level,grantor_id,origin)
    SELECT collection_id,p.id,4,p.id,'manual' FROM entries, principals p`);
  const manage = { ...appointment, role: 'manage' };
  provider.response.profile.site_grants = [manage];
  const fields = revisionForm(await readPage(path, cookie));
  const remove = () => post(path, cookie, { ...fields, action: 'delete', confirm: 'yes' });
  let withdrawals = 0;
  withdraw = async () => { withdrawals++; };
  for (const grants of [[], [appointment], [{ ...manage, region: 'BR-RJ' }]]) {
    provider.response.profile.site_grants = grants;
    const denied = await remove();
    assert.equal(denied.status, 403);
    assert.doesNotMatch(await denied.text(), /Flower|Jardim|name="revision"/);
  }
  provider.response.profile.site_grants = [manage];
  for (const [change, status] of [
    ['UPDATE collections SET policy_revision=policy_revision+1', 409],
    ['UPDATE collection_grants SET level=3', 403],
  ]) {
    provider.response.onUserInfo = () => owner.query('BEGIN; SELECT FROM collections FOR UPDATE');
    const pending = remove();
    try {
      await waitForBlockedWriter();
      await owner.query(change);
    } finally {
      delete provider.response.onUserInfo;
      await owner.query('COMMIT');
    }
    const response = await pending;
    assert.equal(response.status, status);
    assert.doesNotMatch(await response.text(), /Flower|Jardim|name="revision"/);
  }
  assert.doesNotMatch(await readPage(entry, cookie), /Delete Entry/);
  await owner.query('DELETE FROM collection_grants; UPDATE collections SET public_level=0,registered_level=0');
  const hidden = await remove();
  assert.equal(hidden.status, 404);
  assert.doesNotMatch(await hidden.text(), /Flower|Jardim|Current Entry|name="revision"/);
  assert.equal(withdrawals, 0);
  assert.equal((await owner.query('SELECT FROM active_entries WHERE revision=1')).rowCount, 1);
  assert.equal((await owner.query('SELECT FROM audit_events')).rowCount, 0);
});

test('only the deleting session consumes completion on a GET for the same managed Collection', async () => {
  const other = await signIn();
  const manager = await signIn();
  const another = collection.slice(0, -1) + '2';
  await owner.query(`UPDATE partner_sessions SET recent_auth_time=now();
    INSERT INTO collection_grants(collection_id,principal_id,level,grantor_id,origin)
    SELECT c.id,p.id,4,p.id,'manual' FROM collections c, principals p WHERE public_level=1`);
  const path = entry + '/delete';
  const response = await post(path, manager, {
    ...revisionForm(await readPage(path, manager)), action: 'delete', confirm: 'yes',
  });
  assert.equal(response.status, 303);
  const notice = response.headers.getSetCookie().find(value => value.startsWith('__Host-signpuddle-deleted=')).split(';')[0];
  const read = (url, session, method = 'GET') => fetch(origin + url, {
    method, headers: headers(session + '; ' + notice),
  });
  await owner.query('UPDATE collection_grants SET level=3');
  const demoted = await read(collection, manager);
  await owner.query('UPDATE collection_grants SET level=4');
  for (const denied of [demoted, await read(collection, other), await read(another, manager),
    await read(collection, manager, 'HEAD')]) {
    assert.equal(denied.status, 200);
    assert.doesNotMatch(await denied.text(), /Entry deleted/);
    assert.doesNotMatch(denied.headers.get('set-cookie') ?? '', /signpuddle-deleted/);
  }
  const completed = await read(collection, manager);
  assert.match(await completed.text(), /Entry deleted/);
  assert.match(completed.headers.get('set-cookie'), /signpuddle-deleted=;/);
});

test('deleted work disappears from word and symbol search, Saved, Mine and My drafts', async t => {
  const page = await browserPage(t);
  await owner.query(`UPDATE partner_sessions SET recent_auth_time=now();
    UPDATE entries SET owner_id=(SELECT id FROM principals);
    INSERT INTO collection_grants(collection_id,principal_id,level,grantor_id,origin)
    SELECT collection_id,p.id,4,p.id,'manual' FROM entries, principals p`);
  await page.goto(origin + entry);
  await clickAndNavigate(page.getByRole('button', { name: 'Save to account' }));
  await page.getByRole('button', { name: 'Remove from account' }).waitFor();
  await page.goto(origin + edit);
  await clickAndNavigate(page.getByRole('button', { name: 'Save draft' }));
  const read = async path => {
    const response = await page.request.get(origin + path);
    assert.equal(response.status(), 200);
    return response.text();
  };
  const paths = [collection, collection + '?list=saved', collection + '?list=mine',
    collection + '/search?q=Flo&mode=prefix', collection + '/search?type=symbol&q=100'];
  for (const path of paths) assert.ok((await read(path)).includes(entry), path);
  assert.ok((await read('/en/drafts')).includes(edit));
  await page.goto(origin + entry + '/delete');
  await page.getByLabel('Confirm deletion').check();
  await clickAndNavigate(page.getByRole('button', { name: 'Delete Entry' }));
  await page.getByRole('status').filter({ hasText: 'Entry deleted.' }).waitFor();
  for (const path of paths) {
    const html = await read(path);
    assert.ok(!html.includes(entry), path);
    assert.doesNotMatch(html, /Flower|A sample passage/);
  }
  assert.match(await read(collection + '?list=saved'), /No saved Entries/);
  assert.match(await read(collection + '?list=mine'), /None of your Entries/);
  assert.match(await read('/en/drafts'), /You have no drafts available/);
});

for (const javaScriptEnabled of [false, true]) {
  test('localized deletion, cancellation and revision recovery with JavaScript ' + javaScriptEnabled, async t => {
    const page = await browserPage(t, javaScriptEnabled, { width: 390, height: 844 });
    await owner.query(`INSERT INTO collection_grants(collection_id,principal_id,level,grantor_id,origin)
      SELECT c.id,p.id,4,p.id,'manual' FROM collections c, principals p WHERE legacy_sgn=42;
      UPDATE partner_sessions SET recent_auth_time=now()`);
    const link = name => page.getByRole('link', { name, exact: true });
    const focused = locator => locator.and(page.locator(':focus')).waitFor();
    const fits = async () => assert.ok(await page.evaluate(async () => {
      await document.fonts.ready;
      return document.documentElement.scrollWidth <= innerWidth;
    }), page.url());
    for (const labels of [
      { locale: 'en', remove: 'Delete Entry', confirm: 'Confirm deletion', cancel: 'Cancel', current: 'Current Entry',
        conflict: 'Nothing was deleted', done: 'Entry deleted.', consequence: 'future downloads' },
      { locale: 'pt-BR', remove: 'Excluir entrada', confirm: 'Confirmar exclusão', cancel: 'Cancelar', current: 'Entrada atual',
        conflict: 'Nada foi excluído', done: 'Entrada excluída.', consequence: 'próximos downloads' },
      { locale: 'ar', remove: 'حذف المدخل', confirm: 'تأكيد الحذف', cancel: 'إلغاء', current: 'المدخل الحالي',
        conflict: 'لم يُحذف شيء', done: 'حُذف المدخل.', consequence: 'التنزيلات المستقبلية' },
    ]) {
      const { locale, remove, confirm, cancel, current, conflict, done, consequence } = labels;
      const root = origin + collection.replace('/en/', '/' + locale + '/');
      for (const [width, height] of [[390, 844], [768, 1024], [1440, 900]]) {
        await page.setViewportSize({ width, height });
        const { rows: [row] } = await owner.query(`INSERT INTO entries(collection_id,sign)
          SELECT id,$1 FROM collections WHERE legacy_sgn=42 RETURNING id,entry_reference`, [sign]);
        const term = 'Magnolia'.repeat(24);
        await owner.query('INSERT INTO terms(entry_id,ordinal,term) VALUES($1,1,$2)', [row.id, term]);
        const url = root + '/entries/' + row.id;
        await page.goto(url + '/delete');
        await focused(page.getByRole('heading', { name: remove, exact: true }));
        assert.equal(await page.evaluate(() => document.dir), locale === 'ar' ? 'rtl' : 'ltr');
        assert.ok(await page.getByText('#' + row.entry_reference, { exact: true }).isVisible());
        assert.ok(await page.getByText(term, { exact: true }).isVisible());
        assert.ok(await page.getByText(consequence).isVisible());
        await page.locator('header summary').click();
        assert.equal(await link('English').getAttribute('href'), collection + '/entries/' + row.id + '/delete');
        await fits();
        if (width === 390) {
          await link(cancel).tap();
          await page.waitForURL(url);
          assert.equal(page.url(), url);
          await page.goBack();
          assert.equal(page.url(), url + '/delete');
        }
        const checkbox = page.getByRole('checkbox', { name: confirm });
        const submit = page.getByRole('button', { name: remove });
        await submit.click();
        await focused(checkbox);
        await page.keyboard.press('Space');
        await page.keyboard.press('Tab');
        await focused(submit);
        await owner.query("UPDATE entries SET revision=2,text='Revised' WHERE id=$1", [row.id]);
        await navigate(page, () => page.keyboard.press('Enter'));
        await focused(page.getByRole('heading', { name: conflict }));
        await fits();
        await clickAndNavigate(link(current));
        assert.equal(page.url(), url);
        assert.ok(await page.getByText('Revised', { exact: true }).isVisible());
        await clickAndNavigate(link(remove));
        assert.equal(await checkbox.isChecked(), false);
        await checkbox.check();
        await clickAndNavigate(submit);
        assert.equal(page.url(), root);
        const notice = page.getByRole('status').filter({ hasText: done });
        await focused(notice);
        await fits();
        assert.equal((await page.request.get(url)).status(), 404);
        await page.reload();
        assert.equal(await notice.count(), 0);
      }
    }
  });
}

test('an Entry Owner with View can resume, recover and reconcile before publishing', async t => {
  const page = await browserPage(t);
  await owner.query(`UPDATE collections SET registered_level=1 WHERE legacy_sgn=42;
    UPDATE entries SET owner_id=(SELECT id FROM principals)`);
  await page.goto(origin + edit);
  await page.locator('[name=text]').fill('my version');
  await clickAndNavigate(page.getByRole('button', { name: 'Save draft' }));
  await clickAndNavigate(page.getByText('My drafts'));
  await clickAndNavigate(page.getByRole('link', { name: /Jardim/ }));
  assert.equal(await page.getByLabel('Description').inputValue(), 'my version');
  await owner.query(`UPDATE entries SET text='concurrent edit', revision=revision+1;
    UPDATE terms SET term='Pine', language=NULL`);
  await clickAndNavigate(page.getByRole('button', { name: 'Publish' }));
  assert.match(await page.content(), /draft or Entry changed/);
  assert.match(await (await get(entry)).text(), /concurrent edit/);
  await clickAndNavigate(page.getByRole('link', { name: 'Resume draft' }));
  assert.match(await page.getByRole('alert').innerText(), /review the current Entry/i);
  await clickAndNavigate(page.getByRole('button', { name: 'Use this version' }));
  assert.equal(await page.getByRole('button', { name: 'Publish' }).count(), 0);
  await page.getByRole('radio', { name: 'Keep draft my version' }).check();
  await page.getByRole('radio', { name: /Keep draft Flor Flower/ }).check();
  await clickAndNavigate(page.getByRole('button', { name: 'Save and review draft' }));
  assert.match(await (await get(entry)).text(), /concurrent edit/);
  assert.equal(await page.getByLabel('Description').inputValue(), 'my version');
  await clickAndNavigate(page.getByRole('button', { name: 'Publish' }));
  assert.match(await (await get(entry)).text(), /my version/);
  assert.deepEqual((await owner.query('SELECT term, language FROM terms ORDER BY ordinal')).rows,
    [{ term: 'Flor', language: 'pt' }, { term: 'Flower', language: 'en' }]);
});

async function waitForBlockedWriter() {
  for (let wait = 0; ; wait++) {
    if ((await owner.query('SELECT 1 FROM pg_stat_activity WHERE pg_backend_pid()=ANY(pg_blocking_pids(pid))')).rowCount) break;
    assert.ok(wait < 150);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

test('expiry behind the publish lock rolls back the Entry and retains the chosen draft after sign-in', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 60000 });
  await owner.query('UPDATE collections SET registered_level=3, require_site_grant=true WHERE legacy_sgn=42');
  const sub = randomUUID();
  const cookie = await signIn(sub);
  provider.response.profile.site_grants = [appointment];
  const fields = { ...await form(edit, cookie), action: 'publish', sign, text: 'kept through expiry' };
  const locked = Promise.withResolvers();
  provider.response.onUserInfo = async () => {
    await owner.query('BEGIN');
    await owner.query('SELECT id FROM entries FOR UPDATE');
    locked.resolve();
  };
  const response = post(edit, cookie, fields);
  try {
    await locked.promise;
    await waitForBlockedWriter();
    t.mock.timers.tick(8 * 3600_000);
  } finally {
    delete provider.response.onUserInfo;
    await owner.query('ROLLBACK');
  }
  assert.equal((await response).status, 401);
  assert.equal((await get(edit, cookie)).status, 401);
  assert.match(await (await get(entry)).text(), /A sample passage/);
  const fresh = await signIn(sub);
  assert.match(await (await get(edit, fresh)).text(), /kept through expiry/);
});

test('an expired token prompts silent authorization only after preserving a late submission', async () => {
  const cookie = await signIn();
  const fields = { ...await form(create, cookie), action: 'publish', sign, text: 'private pending text', topic: 'Early\u2028work' };
  await owner.query("UPDATE partner_sessions SET access_expires_at=now()-interval '1 second'");
  const challenge = await post(create, cookie, fields);
  assert.equal(new URL(location(challenge)).searchParams.get('prompt'), 'none');
  assert.doesNotMatch(location(challenge), /private|pending/);
  const returned = await finish(challenge, cookie);
  assert.equal(location(returned), create + '?continued=1');
  const recovered = await (await get(location(returned), cookie)).text();
  assert.match(recovered, /private pending text/);
  assert.ok(recovered.includes(fields.topic));
  assert.equal((await post(create, cookie, fields)).status, 403);
  assert.match(await (await get(collection)).text(), /Entries \(1\)/);
});

test('draft scope, binding expiry and size limits are enforced before accepting work', async () => {
  const cookie = await signIn();
  const data = { ...await form(create, cookie), action: 'save', text: 'private' };
  assert.equal((await post(create, cookie, { ...data, text: 'a'.repeat(8001) })).status, 422);
  assert.equal((await post(create, cookie, { ...data, text: 'a'.repeat(132000) })).status, 413);
  assert.equal((await post(create, cookie, { ...data, csrf: randomUUID() })).status, 403);
  assert.equal((await post(create, cookie, data, 'https://elsewhere.test')).status, 403);
  await owner.query('UPDATE collections SET registered_level=3 WHERE public_level=1');
  assert.equal((await get(edit.replace('001/', '002/'), cookie)).status, 404);
  assert.equal((await post(edit, cookie, data)).status, 403);
  await owner.query("UPDATE draft_recoveries SET expires_at=now()-interval '1 second'");
  assert.equal((await post(create, cookie, data)).status, 403);
  assert.doesNotMatch(await (await get(create, cookie)).text(), /private/);
});

test('a later save during UserInfo cannot be consumed by an earlier publish', async () => {
  await owner.query('UPDATE collections SET registered_level=3, require_site_grant=true WHERE legacy_sgn=42');
  const cookie = await signIn();
  provider.response.profile.site_grants = [appointment];
  provider.response.onUserInfo = async () => {
    const saved = await post(edit, cookie, { ...await form(edit, cookie), action: 'save', sign, text: 'newest copy' });
    assert.equal(saved.status, 303);
  };
  const result = await post(edit, cookie, { ...await form(edit, cookie), action: 'publish', sign, text: 'first copy' });
  assert.equal(result.status, 409);
  assert.match(await (await get(entry)).text(), /A sample passage/);
  assert.match(await (await get(edit, cookie)).text(), /newest copy/);
});

test('a missing Entry stays missing for a writer without edit or manage access', async () => {
  const cookie = await signIn();
  for (const action of ['/edit', '/delete']) {
    assert.equal((await get(entry + action, cookie)).status, 403);
    const missing = collection + '/entries/' + randomUUID() + action;
    assert.equal((await get(missing, cookie)).status, 404);
  }
});

test('a rotated browser session can only deposit an older form for the original writer', async () => {
  const sub = randomUUID();
  const first = await signIn(sub);
  const fields = { ...await form(create, first), action: 'publish', sign, text: 'before account switch' };
  const other = await signIn();
  const late = await post(create, other, fields);
  assert.equal(late.status, 401);
  assert.doesNotMatch(await late.text(), /before account switch/);
  assert.doesNotMatch(await (await get(create, other)).text(), /before account switch/);
  assert.equal((await post(create, first, fields)).status, 403);
  const next = await signIn(sub);
  assert.match(await (await get(create, next)).text(), /before account switch/);
  assert.match(await (await get(collection)).text(), /Entries \(1\)/);
});

test('recovery forms follow autosaves and the reconciled draft remains editable before publication', async t => {
  await owner.query('UPDATE collections SET registered_level=3 WHERE legacy_sgn=42');
  const page = await browserPage(t, true);
  await page.goto(origin + edit);
  const binding = await page.locator('[name=binding]').inputValue();
  const csrf = await page.locator('#editor [name=csrf]').inputValue();
  assert.equal((await post(edit, '', { binding, csrf, sign, action: 'save', text: 'recovered work', editCredit: 'Recovered credit' })).status, 401);
  await page.reload();
  const gate = Promise.withResolvers();
  await page.route('**/edit', async route => {
    if (route.request().resourceType() === 'fetch') await gate.promise;
    await route.continue();
  });
  const restore = page.getByRole('button', { name: 'Use this version' });
  const compare = page.getByRole('region', { name: 'Compare drafts' });
  const credit = page.getByLabel('Public credit for this edit');
  await credit.fill('Autosaved credit');
  await page.locator('[name=text]').fill('different work');
  await page.getByText('Saving…', { exact: true }).waitFor();
  try {
    assert.ok(await restore.isDisabled());
  } finally {
    gate.resolve();
  }
  await page.getByText('Draft saved', { exact: true }).waitFor();
  assert.ok(await compare.getByText('Draft revision 1').isVisible());
  assert.ok(await compare.getByText('different work').isVisible());
  assert.ok(await compare.getByText('Autosaved credit').isVisible());
  assert.ok(await compare.getByText('Recovered credit').isVisible());
  await compare.getByLabel('Confirm discard').check();
  await page.getByLabel('Notes').fill('Latest <private> note');
  assert.ok(await compare.getByRole('button', { name: 'Discard this version' }).isDisabled());
  await page.getByLabel('Topic').fill('  Field notes  ');
  await page.getByText('Draft saved', { exact: true }).waitFor();
  assert.equal(await compare.getByText('Field notes', { exact: true }).textContent(), 'Field notes');
  assert.ok(await compare.getByText('Draft revision 2').isVisible());
  assert.ok(await compare.getByText('Latest <private> note').isVisible());
  assert.ok(!await compare.getByLabel('Confirm discard').isChecked());
  await clickAndNavigate(restore);
  assert.deepEqual((await owner.query("SELECT revision, payload->>'text' AS text FROM drafts")).rows,
    [{ revision: 3, text: 'recovered work' }]);
  assert.equal(await page.locator('[name=text]').inputValue(), 'recovered work');
  await owner.query('UPDATE entries SET revision=revision+1');
  await page.reload();
  for (const radio of await page.getByRole('radio', { name: /^Keep draft/ }).all()) await radio.check();
  await clickAndNavigate(page.getByRole('button', { name: 'Save and review draft' }));
  assert.equal(await page.locator('[name=text]').inputValue(), 'recovered work');
  assert.equal(await credit.inputValue(), 'Recovered credit');
  assert.doesNotMatch(await (await get(entry)).text(), /Recovered credit|Autosaved credit/);
  await page.locator('[name=text]').fill('combined work');
  assert.match(await page.getByRole('status').innerText(), /Unsaved/);
  await clickAndNavigate(page.getByRole('button', { name: 'Save draft' }));
  assert.equal(await page.locator('[name=text]').inputValue(), 'combined work');
});

test('editing text preserves multiline and literal backslash terms and their language tags', async t => {
  await owner.query('UPDATE collections SET registered_level=3 WHERE legacy_sgn=42');
  const term = 'Two lines\nwith a literal \\n';
  await owner.query("UPDATE terms SET term=$1 WHERE language='pt'", [term]);
  const page = await browserPage(t);
  await page.goto(origin + edit);
  assert.equal(await page.getByLabel('Terms (one per line)').inputValue(), 'Two lines\\nwith a literal \\\\n\nFlower');
  await page.getByLabel('Description').fill('updated text');
  await page.getByLabel('Notes').fill('Unpublished <notes>');
  await clickAndNavigate(page.getByRole('button', { name: 'Preview' }));
  const preview = page.getByRole('region', { name: 'Preview', exact: true });
  assert.equal(await preview.getByRole('heading', { name: /Two lines/ }).textContent(), term + ' · Flower');
  assert.equal(await preview.getByText(term).getAttribute('lang'), 'pt');
  assert.equal(await preview.getByText('Flower').getAttribute('lang'), 'en');
  for (const value of ['updated text', 'Unpublished <notes>', 'Demonstration', 'Demo author']) {
    assert.ok(await preview.getByText(value, { exact: true }).isVisible());
  }
  assert.doesNotMatch(await (await get(entry)).text(), /updated text|Unpublished/);
  assert.equal((await owner.query('SELECT FROM drafts')).rowCount, 0);
  await clickAndNavigate(page.getByRole('button', { name: 'Publish' }));
  assert.equal(page.url(), origin + entry);
  assert.equal(await page.locator("h1").textContent(), term + " · Flower");
  assert.deepEqual((await owner.query('SELECT term, language FROM terms ORDER BY ordinal')).rows,
    [{ term, language: 'pt' }, { term: 'Flower', language: 'en' }]);
});

test('rate-limited recovery requests return a localized private error', async () => {
  const path = create.replace('/en/', '/pt/');
  let response;
  for (let n = 0; n < 91; n++) {
    response = await post(path, '', {});
    if (response.status === 429) break;
  }
  assert.equal(response.status, 429);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.match(await response.text(), /lang="pt"/);
});

test('Login requiring interaction and subsequent application expiry preserve both copies through restart', async () => {
  const sub = randomUUID();
  const cookie = await signIn(sub);
  const saved = { ...await form(create, cookie), action: 'save', text: 'before expiry' };
  assert.equal((await post(create, cookie, saved)).status, 303);
  const late = { ...await form(create, cookie), action: 'publish', sign, text: 'after expiry' };
  await owner.query("UPDATE partner_sessions SET access_expires_at=now()-interval '1 second'");
  const challenge = await post(create, cookie, late);
  const url = new URL(location(challenge));
  const callback = '/auth/callback?' + new URLSearchParams({
    state: url.searchParams.get('state'), iss: provider.issuer, error: 'login_required',
  });
  const binding = challenge.headers.get('set-cookie').split(';')[0];
  const denied = await get(callback, binding + '; ' + cookie);
  assert.equal(location(denied), '/auth/session?locale=en&continued=1&failed=1');
  assert.doesNotMatch(await (await get(location(denied), cookie)).text(), /before expiry|after expiry/);
  await owner.query("UPDATE partner_sessions SET signed_in_at=now()-interval '9 hours'");
  assert.equal((await get(create, cookie)).status, 401);
  serve(provider);
  const fresh = await signIn(sub);
  assert.match(await (await get('/en/drafts', fresh)).text(), /Jardim/);
  const editor = await (await get(create, fresh)).text();
  assert.match(editor, /before expiry/);
  assert.match(editor, /after expiry/);
  assert.match(await (await get(collection)).text(), /Entries \(1\)/);
});

function submitEditor(page, name) {
  return navigate(page, () => editorButton(page)(name));
}

function editorButton(page) {
  return name => page.getByRole('button', { name, exact: true }).last().click();
}

test('SignMaker keeps edits private until accepted and ignores window messages', async t => {
  const page = await browserPage(t, true);
  await page.goto(origin + create);
  const field = page.locator('[name=sign]');
  const button = editorButton(page);
  await button('SignMaker');
  await page.evaluate(() => window.postMessage({ signmaker: 'save', fsw: 'M520x520S10000490x490' }, location.origin));
  await button('Cancel');
  assert.equal(await field.inputValue(), '');
  await button('SignMaker');
  await button('Add symbol');
  await page.getByRole('combobox', { name: 'Fill', exact: true }).selectOption('1');
  await page.getByRole('combobox', { name: 'Rotation', exact: true }).selectOption('2');
  await button('Add to sequence');
  await page.locator('fsw-spatial svg').first().waitFor();
  await button('Accept');
  await page.locator('#maker').waitFor({ state: 'hidden' });
  assert.match(await field.inputValue(), /^AS10012M\d{3}x\d{3}S10012490x490$/);
  const accepted = await field.inputValue();
  await button('SignMaker');
  await button('Add symbol');
  await button('Cancel');
  assert.equal(await field.inputValue(), accepted);
  // An in-flight autosave can defer the form submission until after click returns.
  await submitEditor(page, 'Save draft');
  await page.reload();
  assert.equal(await field.inputValue(), accepted);
});

test('SignText reuses the draft sign, edits one lane, reorders punctuation and resumes after sign-in', async t => {
  const page = await browserPage(t, true);
  await page.goto(origin + create);
  const button = editorButton(page);
  const passage = page.locator('[name=signtext]');
  await page.locator('[name=sign]').fill(sign);
  await button('SignText');
  await button('Use current sign');
  await page.locator('#passage fsw-sign svg').waitFor();
  await button('Punctuation');
  await button('Move up');
  await button('Edit');
  await page.locator('#lane').selectOption('R');
  await page.locator('#maker [data-accept]').click();
  await page.locator('#maker').waitFor({ state: 'hidden' });
  await button('Accept');
  await page.locator('#passage').waitFor({ state: 'hidden' });
  const expected = 'S38700463x496 R520x520S10000490x490';
  assert.equal(await passage.inputValue(), expected);
  await page.getByText('Draft saved', { exact: true }).waitFor();
  await page.context().clearCookies();
  await page.goto(origin + collection);
  await clickAndNavigate(page.getByRole('link', { name: 'Sign in' }));
  await page.goto(origin + create);
  assert.equal(await passage.inputValue(), expected);
  await button('SignText');
  await button('Remove');
  await button('Cancel');
  assert.equal(await passage.inputValue(), expected);
  await submitEditor(page, 'Publish');
  await page.locator('#signtext').waitFor();
  assert.equal(await page.locator('#signtext p[dir=ltr]').innerText(), expected);
});

test('Collection tools preview FSW without JavaScript and reject invalid or private editor requests', async t => {
  const page = await browserPage(t);
  await clickAndNavigate(page.getByRole('link', { name: 'SignMaker' }));
  await page.locator('[name=value]').fill(sign);
  await clickAndNavigate(page.getByRole('button', { name: 'Preview' }));
  assert.equal(await page.locator('output').innerText(), sign);
  await clickAndNavigate(page.getByRole('button', { name: 'Search by sign' }));
  assert.equal(await page.locator('[name=q]').inputValue(), sign);
  await page.goto(origin + create);
  await page.locator('[name=sign]').fill(sign);
  await page.locator('[name=signtext]').fill('S38700463x496 R520x520S10000490x490');
  await clickAndNavigate(page.getByRole('button', { name: 'Publish' }));
  assert.equal(await page.locator('#signtext p[dir=ltr]').innerText(), 'S38700463x496 R520x520S10000490x490');

  const converted = await page.request.post(origin + collection + '/tools/signmaker', {
    form: { value: '𝠀񀀒𝠂𝤚𝤚񀀁𝣼𝣼', encoding: 'SWU' },
  });
  await page.setContent(await converted.text());
  assert.equal(await page.locator('textarea[name=value]').inputValue(), 'AS10011L520x520S10000490x490');

  const form = { value: sign + 'junk', encoding: 'FSW' };
  for (const [tool, field] of [['signmaker', 'sign'], ['signtext', 'signtext']]) {
    const url = origin + collection + '/tools/' + tool;
    const invalid = await page.request.post(origin + '/validate-fsw', { form: { ...form, field } });
    assert.equal(invalid.status(), 422);
    assert.deepEqual(await invalid.json(), { fsw: null });
    const hidden = await page.request.post(url.replace('001/tools', '003/tools'), { form });
    assert.equal(hidden.status(), 404);
  }
});

test('dragging from the palette transfers a sign to search without submitting the draft', async t => {
  const page = await browserPage(t, true);
  const violations = [];
  page.on('console', msg => {
    if (msg.text().includes('Content Security Policy')) violations.push(msg.text().slice(0, 200));
  });
  const localized = collection.replace('/en/', '/pt/');
  await page.goto(origin + localized + '/entries/new');
  await page.getByRole('button', { name: 'SignMaker' }).click();
  await page.getByRole('button', { name: 'Início', exact: true }).first().waitFor();
  const palette = page.locator('fsw-palette-symbol').first();
  await palette.locator('svg').first().waitFor();
  await palette.dragTo(page.locator('fsw-signbox'));
  await page.locator('#spatials strong').waitFor();
  const popup = page.waitForEvent('popup');
  await page.getByRole('button', { name: 'Pesquisar por sinal' }).click();
  const search = await popup;
  await search.waitForURL(origin + localized + '/search?type=sign');
  assert.equal(search.url(), origin + localized + '/search?type=sign');
  assert.match(await search.locator('[name=q]').inputValue(), /^M\d{3}x\d{3}S10000/);
  assert.equal(await page.locator('[name=sign]').inputValue(), '');
  assert.deepEqual(violations.slice(0, 1), []);
});

test('a writer can correct an overflowing symbol and keep the original signbox', async t => {
  const page = await browserPage(t, true);
  await page.goto(origin + create);
  const field = page.locator('[name=sign]');
  await field.fill(sign);
  await page.getByRole('button', { name: 'SignMaker' }).click();
  const x = page.getByRole('spinbutton', { name: 'X' });
  await x.fill('749');
  await x.press('Tab');
  await page.getByRole('button', { name: 'Accept' }).click();
  await page.locator('#maker [role=alert]').waitFor();
  assert.equal(await field.inputValue(), sign);
  await x.fill('490');
  await x.press('Tab');
  await page.getByRole('button', { name: 'Accept' }).click();
  await page.locator('#maker').waitFor({ state: 'hidden' });
  assert.equal(await field.inputValue(), sign);
});

test('Accept after losing private Collection access leaves a recoverable draft for the original writer', async t => {
  const page = await browserPage(t, true);
  await owner.query('UPDATE collections SET public_level=0, registered_level=0 WHERE legacy_sgn=42');
  await owner.query(`INSERT INTO collection_grants (collection_id,principal_id,level,grantor_id,origin)
    SELECT c.id,p.id,2,p.id,'manual' FROM collections c, principals p WHERE legacy_sgn=42`);
  await page.goto(origin + create);
  await page.getByRole('button', { name: 'SignMaker' }).click();
  await page.getByRole('button', { name: 'Add symbol' }).click();
  await page.context().clearCookies();
  await page.getByRole('button', { name: 'Accept' }).click();
  await page.getByText(/Autosave stopped/).waitFor();
  await page.goto(origin + '/auth/sign-in?returnTo=' + create);
  await clickAndNavigate(page.getByRole('button', { name: 'Use this version' }));
  assert.equal(await page.locator('[name=sign]').inputValue(), 'M505x520S10000490x490');
});

test('removing the last sign clears the optional draft passage only on Accept', async t => {
  const page = await browserPage(t, true);
  await page.goto(origin + create);
  const passage = page.locator('[name=signtext]');
  await passage.fill(sign);
  const button = editorButton(page);
  await button('SignText');
  await button('Remove');
  assert.ok(await page.getByRole('button', { name: 'Insert sign' }).evaluate(el => el === document.activeElement));
  assert.equal(await passage.inputValue(), sign);
  await button('Accept');
  await page.locator('#passage').waitFor({ state: 'hidden' });
  assert.equal(await passage.inputValue(), '');
});

test('Login receives only completed UTC days of interactive new signs at creation geography', async t => {
  const { reportActivity } = await import('../dist/activity.js');
  const receiver = express();
  const received = [];
  receiver.post('/api/activity-telemetry', express.json(), (req, res) => {
    received.push([req.headers.authorization, req.body]);
    res.sendStatus(204);
  });
  const issuer = await listen('127.0.0.2', receiver);
  const registration = { issuer, site: 'synthetic.test', token: 'a'.repeat(64) };
  const cookie = await signIn();
  await owner.query("ALTER TABLE entries ALTER created_at SET DEFAULT '2020-01-02 00:59:59+01'");
  t.after(() => owner.query('ALTER TABLE entries ALTER created_at SET DEFAULT now()'));
  const fields = { ...await form(create, cookie), action: 'publish', sign, signtext: sign };
  const created = await post(create, cookie, fields);
  assert.equal(created.status, 303);
  await post(create, cookie, fields);
  await owner.query("UPDATE collections SET registered_level=3 WHERE legacy_sgn=42");
  const edit = location(created) + '/edit';
  assert.equal((await post(edit, cookie, { ...await form(edit, cookie), action: 'publish', sign })).status, 303);
  assert.equal((await post(create, cookie, { ...await form(create, cookie), action: 'publish', signtext: sign })).status, 303);
  await owner.query("UPDATE collections SET country='US',region=NULL WHERE legacy_sgn=42");
  await owner.query("ALTER TABLE entries ALTER created_at SET DEFAULT '2020-01-02 00:00:00Z'");
  assert.equal((await post(create, cookie, { ...await form(create, cookie), action: 'publish', sign })).status, 303);
  const run = date => reportActivity(db, registration, () => new Date(date));
  await run('2020-01-02');
  const expected = (date, geographicCode) => ['Bearer ' + registration.token,
    { date, geographicCode, site: registration.site, metric: 'new_signs', count: 1 }];
  assert.deepEqual(received, [expected('2020-01-01', 'BR'), expected('2020-01-01', 'BR-SP')]);
  await run('2020-01-05');
  assert.deepEqual(received.slice(2), [expected('2020-01-02', 'US')]);
});

test('a preview cannot reuse a private submission discarded while it waited for the Collection', async () => {
  const cookie = await signIn();
  const request = { ...await form(create, cookie), action: 'preview', sign, text: 'discarded version' };
  await owner.query('BEGIN');
  const lock = await owner.query('SELECT id FROM collections WHERE legacy_sgn=42 FOR UPDATE');
  const response = post(create, cookie, request);
  try {
    await waitForBlockedWriter();
    const removed = await owner.query('DELETE FROM draft_recoveries WHERE collection_id=$1 AND consumed_at IS NOT NULL',
      [lock.rows[0].id]);
    assert.equal(removed.rowCount, 1);
    await owner.query('COMMIT');
  } catch (error) {
    await owner.query('ROLLBACK');
    throw error;
  }
  const result = await response;
  assert.equal(result.status, 409);
  assert.doesNotMatch(await result.text(), /discarded version/);
  assert.equal((await owner.query('SELECT FROM draft_recoveries')).rowCount, 0);
});

test('writer sign-in links return to the canonical form and recheck current access', async () => {
  for (const [path, status] of [['/en/drafts', 200], [create, 200], [edit, 403], [entry + '/delete', 403]]) {
    const response = await get(path.replace('/0000', '/%30000') + '?binding=private');
    assert.equal(response.status, 401);
    const link = /href="(\/auth\/sign-in\?returnTo=[^"]+)"/.exec(await response.text())[1];
    assert.equal(link, '/auth/sign-in?returnTo=' + encodeURIComponent(path));
    const result = await finish(await get(link));
    assert.equal(location(result), path);
    const cookie = result.headers.getSetCookie().find(item => item.startsWith('__Host-signpuddle=')).split(';')[0];
    const resumed = await get(location(result), cookie);
    assert.equal(resumed.status, status);
    if (path === create) assert.ok((await resumed.text()).includes('action="' + path + '"'));
  }
});

test('a writer can correct a pasted topic and publish retained fields across languages and screen sizes', async t => {
  for (const javaScriptEnabled of [false, true]) {
    for (const [width, height] of [[390, 844], [768, 1024], [1440, 900]]) {
      const page = await browserPage(t, javaScriptEnabled, { width, height });
      for (const [locale, label, publish, hint] of [
        ['en', 'Topic', 'Publish', /single line/],
        ['pt-BR', 'Tema', 'Publicar', /uma linha/],
        ['ar', 'الموضوع', 'نشر', /سطر واحد/],
      ]) {
        const path = origin + collection.replace('/en/', '/' + locale + '/');
        await page.goto(path + '/entries/new');
        const topic = page.getByLabel(label, { exact: true });
        const value = label + ' ' + width + ' ' + javaScriptEnabled;
        await page.locator('[name=sign]').fill(sign);
        await page.locator('[name=terms]').fill('Palmeira');
        const submitted = page.waitForResponse(r => r.request().method() === 'POST' && r.url() === path + '/entries/new');
        await topic.fill('Plants\u2028Trees');
        const button = page.getByRole('button', { name: publish, exact: true });
        if (!javaScriptEnabled) await enterAndNavigate(button);
        assert.equal((await submitted).status(), 422);
        const message = page.getByRole(javaScriptEnabled ? 'status' : 'alert');
        await message.filter({ hasText: hint }).waitFor();
        assert.equal(await topic.inputValue(), 'Plants\u2028Trees');
        assert.equal(await page.locator(':focus').getAttribute('name'), 'topic');
        assert.equal(await page.locator('[name=terms]').inputValue(), 'Palmeira');
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        await topic.fill(value);
        if (javaScriptEnabled && width === 390) {
          const saved = await page.waitForResponse(r => r.request().resourceType() === 'fetch' && r.url() === path + '/entries/new');
          assert.equal(saved.status(), 200);
        }
        if (width < 1000) await button.tap();
        else await button.press('Enter');
        await page.waitForURL(/entries\/[a-f0-9-]{36}$/);
        assert.ok(await page.getByText(value, { exact: true }).isVisible());
        await page.goto(path + '?' + new URLSearchParams({ topic: value }));
        await page.locator('.result-filters summary').press('Enter');
        assert.equal(await page.getByRole('combobox', { name: label, exact: true }).inputValue(), value);
        assert.equal(await page.getByRole('listitem').count(), 1);
        assert.match(await page.getByRole('listitem').innerText(), /Palmeira/);
      }
      await page.context().close();
    }
  }
});

for (const javaScriptEnabled of [false, true]) {
  test('localized passage authoring, correction and cancel with JavaScript ' + javaScriptEnabled, async t => {
    await owner.query('UPDATE collections SET registered_level=3 WHERE legacy_sgn=43');
    const ocean = collection.replace(/1$/, '2');
    for (const [width, height] of [[390, 844], [768, 1024], [1440, 900]]) {
      const page = await browserPage(t, javaScriptEnabled, { width, height });
      const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
      const button = name => page.getByRole('button', { name, exact: true });
      for (const { locale, passage, notes, preview, publish, edit, cancel, hint } of [
        { locale: 'en', passage: 'Passage', notes: 'Notes', preview: 'Preview', publish: 'Publish',
          edit: 'Edit Entry', cancel: 'Cancel', hint: 'Invalid SignWriting' },
        { locale: 'pt-BR', passage: 'Passagem', notes: 'Notas', preview: 'Pré-visualizar', publish: 'Publicar',
          edit: 'Editar entrada', cancel: 'Cancelar', hint: 'SignWriting inválido' },
        { locale: 'ar', passage: 'مقطع', notes: 'ملاحظات', preview: 'معاينة', publish: 'نشر',
          edit: 'تعديل المدخل', cancel: 'إلغاء', hint: 'غير صالحة' },
      ]) {
        const path = origin + ocean.replace('/en/', '/' + locale + '/') + '/entries/new';
        await page.goto(origin + ocean + '/entries/new');
        if (locale !== 'en') {
          const name = locale === 'ar' ? 'العربية' : 'Português (Brasil)';
          await page.locator('header summary').click();
          await clickAndNavigate(button(name));
        }
        assert.equal(page.url(), path);
        assert.equal(await page.evaluate(() => document.dir), locale === 'ar' ? 'rtl' : 'ltr');
        const field = page.getByRole('textbox', { name: passage + ' (FSW)' });
        const note = page.getByRole('textbox', { name: notes, exact: true });
        const value = notes.repeat(32) + ' <&>';
        await note.fill(value);
        await field.fill(sign + ' junk');
        assert.equal(await field.evaluate(input => getComputedStyle(input).direction), 'ltr');
        const action = width === 768 ? publish : preview;
        await enterAndNavigate(button(action));
        const alert = page.getByRole('alert').filter({ hasText: hint });
        await alert.waitFor();
        assert.ok((await alert.innerText()).includes(action));
        assert.equal(await page.getByRole('button', { name: action, description: new RegExp(hint) }).count(), 1);
        assert.ok(await field.evaluate(input => input === document.activeElement));
        const box = await alert.boundingBox();
        assert.ok(box.y >= 0 && box.y + box.height <= height);
        assert.equal(await field.inputValue(), sign + ' junk');
        assert.equal(await note.inputValue(), value);
        assert.ok(await fits());
        await field.fill(sign + ' S38700463x496');
        await enterAndNavigate(button(preview));
        const panel = page.getByRole('region', { name: preview, exact: true });
        assert.ok(await panel.getByText(value, { exact: true }).isVisible());
        assert.equal(await page.locator(':focus').innerText(), preview);
        assert.equal(page.url(), path);
        assert.ok(await fits());
        if (width < 1000) await button(publish).tap();
        else await button(publish).press('Enter');
        await page.waitForURL(/entries\/[a-f0-9-]{36}$/);
        const published = page.url();
        assert.ok(await page.getByText(value, { exact: true }).isVisible());
        await clickAndNavigate(page.getByRole('link', { name: edit, exact: true }));
        assert.equal(await note.inputValue(), value);
        await note.fill('Canceled change');
        await page.getByRole('link', { name: cancel, exact: true }).press('Enter');
        await page.waitForURL(published);
        assert.ok(await page.getByText(value, { exact: true }).isVisible());
        assert.equal(await page.getByText('Canceled change').count(), 0);
        await page.goBack();
        assert.equal(page.url(), published + '/edit');
        assert.ok(await fits());
      }
      await page.context().close();
    }
  });
}

test('two writers publish one revision at a time with current search, credit and independent drafts', async () => {
  const author = randomUUID();
  const editor = randomUUID();
  const first = await signIn(author);
  const creation = { ...await form(create, first), action: 'publish', sign, terms: 'Cedar', attribution: 'Studio' };
  const result = await post(create, first, creation);
  assert.equal(result.status, 303);
  const path = location(result);
  const target = path + '/edit';
  const id = path.split('/').at(-1);
  const found = async query => {
    const response = await get(collection + '/search?' + query);
    assert.equal(response.status, 200);
    return (await response.text()).includes(path);
  };
  assert.ok(await found('q=cedar'));
  assert.ok(await found('type=query&q=QS10000490x490V0'));
  assert.equal((await post(create, first, creation)).status, 403);
  assert.equal((await get(target, first)).status, 200);
  await owner.query('UPDATE collections SET registered_level=3 WHERE legacy_sgn=42');
  const save = async (cookie, text) => {
    const saved = await post(target, cookie, { ...await form(target, cookie), action: 'save', sign, text });
    assert.equal(saved.status, 303);
    return form(target, cookie);
  };
  const pending = await save(first, 'Original private draft');
  const second = await signIn(editor);
  const revision = await save(second, 'Another draft');
  const updated = await post(target, second, {
    ...revision, action: 'publish', terms: 'Pine\r\nWood', signtext: 'R520x520S10011490x490',
    detail: 'Editorial note', source: 'Field guide', text: 'An evergreen', attribution: 'Studio',
  });
  assert.equal(updated.status, 303);
  assert.equal(location(updated), path);
  const stale = await post(target, first, { ...pending, action: 'publish', sign, terms: 'Spruce' });
  assert.equal(stale.status, 409);
  assert.doesNotMatch(await stale.text(), /Editorial note|Another draft/);
  const split = await (await get(path)).text();
  for (const value of ['Editorial note', 'Field guide', 'Studio', 'An evergreen', 'Wood']) assert.ok(split.includes(value));
  assert.doesNotMatch(split, /Cedar|Spruce|private draft|Another draft/);
  assert.ok(await found('q=pine'));
  assert.match(await readPage(collection + '?list=mine', first), /Pine/);
  assert.match(await readPage(collection + '?list=mine', second), /None of your Entries/);
  assert.ok(await found('type=query&q=QS10011490x490V0'));
  assert.ok(!await found('q=cedar'));
  assert.ok(!await found('q=spruce'));
  assert.ok(!await found('type=query&q=QS10000490x490V0'));
  assert.match(await (await get(target, first)).text(), /Original private draft/);
  assert.doesNotMatch(await (await get(target, second)).text(), /Original private draft|Spruce/);
  assert.deepEqual((await owner.query(`
    SELECT creator.subject AS author, editor.subject AS editor, e.owner_id=e.created_by AS retained, e.revision, c.content_revision
    FROM entries e JOIN principals creator ON creator.id=e.created_by
      JOIN principals editor ON editor.id=e.updated_by JOIN collections c ON c.id=e.collection_id
    WHERE e.id=$1`, [id])).rows, [{ author, editor, retained: true, revision: 2, content_revision: 3 }]);
  assert.deepEqual((await owner.query(`
    SELECT action, revision, subject, new_policy->>'entry_id' AS id
    FROM audit_events JOIN principals ON actor_id=principals.id ORDER BY revision`)).rows, [
    { action: 'entry-create', revision: 1, subject: author, id },
    { action: 'entry-edit', revision: 2, subject: editor, id },
  ]);
  assert.deepEqual((await owner.query('SELECT entry_id, metric FROM activity_events')).rows,
    [{ entry_id: id, metric: 'new_signs' }]);
  assert.deepEqual((await owner.query(`
    SELECT subject, entry_id, revision, payload->>'text' AS text FROM drafts JOIN principals ON owner_id=principals.id`)).rows,
    [{ subject: author, entry_id: id, revision: 1, text: 'Original private draft' }]);
});

test('ordinary form line endings count once toward the description limit', async () => {
  const cookie = await signIn();
  const text = 'x'.repeat(7998) + '\r\ny';
  const response = await post(create, cookie, { ...await form(create, cookie), action: 'publish', sign, text });
  assert.equal(response.status, 303);
  assert.ok((await (await get(location(response))).text()).includes('x'.repeat(7998) + '\ny'));
});

test('terms must fit when reopened for editing and feedback preserves the attempted action', async t => {
  const page = await browserPage(t);
  await page.goto(origin + create);
  await page.getByLabel('Sign (FSW)').fill(sign);
  const terms = page.getByRole('textbox', { name: 'Terms (one per line)' });
  for (const value of ['x'.repeat(257), Array(16).fill('a'.repeat(254) + '\\').join('\n')]) {
    await terms.fill(value);
    for (const name of ['Preview', 'Publish']) {
      await clickAndNavigate(page.getByRole('button', { name, exact: true }));
      assert.equal(await terms.inputValue(), value);
      assert.equal(await page.getByRole('button', { name, description: /4,096/ }).count(), 1);
    }
  }
  await page.getByLabel('Topic').fill('Two\u2028lines');
  await clickAndNavigate(page.getByRole('button', { name: 'Save draft' }));
  assert.match(await page.getByRole('alert').innerText(), /Save draft/);
  assert.equal(await page.getByLabel('Topic').inputValue(), 'Two\u2028lines');
  assert.equal((await owner.query('SELECT FROM audit_events')).rowCount, 0);
});

test('changing language keeps unsaved corrections and never repeats publication without JavaScript', async t => {
  const page = await browserPage(t);
  await page.goto(origin + create);
  const field = page.locator('[name=sign]');
  await page.getByLabel('Notes').fill('Private author notes');
  await field.fill('L520');
  await clickAndNavigate(page.getByRole('button', { name: 'Preview', exact: true }));
  await page.locator('header summary').click();
  await clickAndNavigate(page.getByText('العربية', { exact: true }));
  assert.equal(page.url(), origin + create.replace('/en/', '/ar/'));
  assert.equal(await field.inputValue(), 'L520');
  assert.equal(await page.getByRole('textbox', { name: 'ملاحظات' }).inputValue(), 'Private author notes');
  assert.match(await page.getByRole('alert').innerText(), /معاينة/);
  assert.equal((await owner.query('SELECT FROM drafts')).rowCount, 0);
  await clickAndNavigate(page.getByRole('button', { name: 'نشر', exact: true }));
  await field.fill(sign);
  await page.locator('header summary').click();
  await clickAndNavigate(page.getByText('English', { exact: true }));
  assert.equal(page.url(), origin + create);
  assert.equal(await field.inputValue(), sign);
  await enterAndNavigate(page.getByLabel('Topic'));
  await page.getByRole('region', { name: 'Preview', exact: true }).waitFor();
  await page.locator('header summary').click();
  await clickAndNavigate(page.getByRole('button', { name: 'Português (Brasil)' }));
  const translated = page.getByRole('region', { name: 'Pré-visualizar', exact: true });
  assert.ok(await translated.getByText('Private author notes').isVisible());
  assert.equal(page.url(), origin + create.replace('/en/', '/pt-BR/'));
  assert.equal((await owner.query('SELECT FROM audit_events')).rowCount, 0);
  assert.deepEqual((await owner.query("SELECT payload->>'sign' AS sign FROM drafts")).rows, [{ sign: 'L520' }]);
});

test('language and preview report whether the displayed work still matches the saved draft', async t => {
  const page = await browserPage(t);
  await page.goto(origin + create);
  const submit = name => clickAndNavigate(page.getByRole('button', { name, exact: true }));
  await page.getByLabel('Sign (FSW)').fill(sign);
  await page.getByLabel('Notes').fill('Saved notes');
  await submit('Save draft');
  await page.locator('header summary').click();
  await submit('Português (Brasil)');
  assert.equal(await page.getByRole('status').innerText(), 'Rascunho salvo');
  await submit('Pré-visualizar');
  assert.equal(await page.getByRole('status').innerText(), 'Rascunho salvo');
  await page.getByRole('textbox', { name: 'Notas' }).fill('New notes');
  await page.locator('header summary').click();
  await submit('English');
  assert.equal(await page.getByRole('status').innerText(), 'Unsaved changes');
  assert.equal(await page.getByRole('textbox', { name: 'Notes' }).inputValue(), 'New notes');
  await page.goto(origin + create);
  assert.equal(await page.getByRole('textbox', { name: 'Notes' }).inputValue(), 'Saved notes');
});

test('My drafts distinguishes a saved new Entry from a late edit and hides both after revocation', async () => {
  await owner.query('UPDATE collections SET registered_level=3 WHERE legacy_sgn=42');
  const cookie = await signIn();
  const drafts = async () => {
    const list = await get('/en/drafts', cookie);
    assert.equal(list.status, 200);
    assert.equal(list.headers.get('cache-control'), 'private, no-store');
    return list.text();
  };
  assert.match(await drafts(), /You have no drafts available.*href="\/en\/">Browse Collections/s);
  const save = async text => post(create, cookie, { ...await form(create, cookie), action: 'save', text });
  assert.equal((await save('First private text')).status, 303);
  assert.equal((await save('Second private text')).status, 303);
  const late = { ...await form(edit, cookie), action: 'save', text: 'Late private text' };
  assert.equal((await post(edit, '', late)).status, 401);
  const list = await drafts();
  assert.match(list, /Draft revision 2/);
  assert.match(list, /New Entry/);
  assert.match(list, /Edit Entry/);
  assert.match(list, /Recovered work/);
  assert.doesNotMatch(list, /private text/);
  await owner.query('UPDATE collections SET registered_level=1 WHERE legacy_sgn=42');
  assert.doesNotMatch(await drafts(), /Jardim|Recovered work|Draft revision/);
  for (const target of [create, edit]) {
    const denied = await get(target, cookie);
    assert.equal(denied.status, 403);
    assert.doesNotMatch(await denied.text(), /private text/);
  }
});

for (const javaScriptEnabled of [false, true]) {
  test('localized comparison and confirmed discard with JavaScript ' + javaScriptEnabled, async t => {
    for (const [width, height] of [[390, 844], [768, 1024], [1440, 900]]) {
      serve(provider);
      const page = await browserPage(t, javaScriptEnabled, { width, height });
      const second = await page.context().newPage();
      second.setDefaultTimeout(4000);
      const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
      for (const labels of [
        { locale: 'en', drafts: 'My drafts', empty: 'You have no drafts available.', save: 'Save draft',
          notes: 'Notes', compare: 'Compare drafts', revision: 'Draft revision', confirm: 'Confirm discard',
          discard: 'Discard this version', remove: 'Discard draft', cancel: 'Cancel' },
        { locale: 'pt-BR', drafts: 'Meus rascunhos', empty: 'Não há rascunhos disponíveis.', save: 'Salvar rascunho',
          notes: 'Notas', compare: 'Comparar rascunhos', revision: 'Revisão do rascunho', confirm: 'Confirmar descarte',
          discard: 'Descartar esta versão', remove: 'Descartar rascunho', cancel: 'Cancelar' },
        { locale: 'ar', drafts: 'مسوداتي', empty: 'لا توجد مسودات متاحة.', save: 'حفظ المسودة',
          notes: 'ملاحظات', compare: 'مقارنة المسودات', revision: 'مراجعة المسودة', confirm: 'تأكيد التجاهل',
          discard: 'تجاهل هذه النسخة', remove: 'تجاهل المسودة', cancel: 'إلغاء' },
      ]) {
        const path = origin + create.replace('/en/', '/' + labels.locale + '/');
        const list = origin + '/' + labels.locale + '/drafts';
        const notes = tab => tab.getByRole('textbox', { name: labels.notes, exact: true });
        const save = tab => enterAndNavigate(tab.getByRole('button', { name: labels.save, exact: true }));
        const first = 'One\n' + labels.notes.repeat(45) + ' <&>';
        const other = 'Two\n' + labels.notes.repeat(45) + ' <&>';
        await page.goto(list);
        assert.ok(await page.getByText(labels.empty).isVisible());
        const heading = page.locator('h1');
        assert.ok(await heading.evaluate(el => el.matches(':focus') && el.offsetWidth < el.parentElement.clientWidth));
        await page.locator('main a').first().focus();
        await heading.click();
        assert.equal(await heading.evaluate(el => getComputedStyle(el).outlineStyle), 'none');
        await page.keyboard.press('Tab');
        assert.equal(await page.locator('main a:focus').getAttribute('href'), '/' + labels.locale + '/');
        assert.equal(await page.locator('main a:focus').evaluate(el => getComputedStyle(el).outlineStyle), 'solid');
        await page.goto(path);
        await second.goto(path);
        await notes(page).fill(first);
        await save(page);
        await notes(second).fill(other);
        await save(second);
        await enterAndNavigate(page.getByRole('link', { name: labels.cancel, exact: true }));
        await page.getByRole('link', { name: labels.drafts }).press('Enter');
        await page.waitForURL(list);
        await page.getByText(labels.revision + ' 1', { exact: true }).waitFor();
        assert.ok(await fits());
        const resume = page.getByRole('link', { name: /Jardim/ });
        if (width < 1000) await resume.tap();
        else await resume.press('Enter');
        await page.waitForURL(path);
        assert.equal(await page.evaluate(() => document.dir), labels.locale === 'ar' ? 'rtl' : 'ltr');
        await page.getByRole('heading', { name: labels.compare }).and(page.locator(':focus')).waitFor();
        const compare = page.getByRole('region', { name: labels.compare });
        for (const text of [first, other]) assert.equal(await compare.getByText(text, { exact: true }).textContent(), text);
        assert.ok(await fits());
        const discard = compare.getByRole('button', { name: labels.discard });
        await discard.press('Enter');
        assert.ok(await compare.getByRole('checkbox', { name: labels.confirm }).evaluate(box => box === document.activeElement));
        await page.keyboard.press('Space');
        await enterAndNavigate(discard);
        assert.equal(await compare.count(), 0);
        assert.equal(await notes(page).inputValue(), first);
        assert.deepEqual((await owner.query("SELECT revision, payload->>'detail' AS notes FROM drafts")).rows,
          [{ revision: 1, notes: first }]);
        await page.getByRole('checkbox', { name: labels.confirm }).check();
        await enterAndNavigate(page.getByRole('button', { name: labels.remove, exact: true }));
        await page.goto(list);
        assert.ok(await page.getByText(labels.empty).isVisible());
      }
      await page.context().close();
    }
  });
}

test('a lost autosave response stops a waiting Publish and keeps later changes available to copy', async t => {
  const page = await browserPage(t, true, { width: 390, height: 844 });
  const path = origin + create.replace('/en/', '/pt-BR/');
  await page.goto(path);
  const gate = Promise.withResolvers();
  await page.route('**/entries/new', async route => {
    if (route.request().resourceType() !== 'fetch') return route.continue();
    await route.fetch();
    await gate.promise;
    await route.abort();
  });
  const notes = page.getByLabel('Notas', { exact: true });
  const publish = page.getByRole('button', { name: 'Publicar', exact: true });
  await page.locator('[name=sign]').fill(sign);
  await notes.fill('Only this was saved');
  await page.getByText('Salvando…', { exact: true }).waitFor();
  await notes.fill('Typed while waiting');
  await publish.press('Enter');
  gate.resolve();
  const status = page.getByRole('status').filter({ hasText: /O salvamento automático parou/ });
  await status.waitFor();
  assert.ok(await publish.isDisabled());
  assert.equal(await notes.inputValue(), 'Typed while waiting');
  assert.ok(await notes.isEditable());
  const resume = page.getByRole('link', { name: 'Retomar rascunho' });
  assert.ok(await resume.evaluate(link => link === document.activeElement));
  const box = await status.boundingBox();
  assert.ok(box.y >= 0 && box.y + box.height <= 844);
  const popup = page.waitForEvent('popup');
  await resume.press('Enter');
  const reopened = await popup;
  await reopened.waitForURL(path);
  reopened.setDefaultTimeout(2000);
  assert.equal(await reopened.getByRole('textbox', { name: 'Notas', exact: true }).inputValue(), 'Only this was saved');
  assert.equal(await notes.inputValue(), 'Typed while waiting');
  assert.deepEqual((await owner.query("SELECT revision, payload->>'detail' AS notes FROM drafts")).rows,
    [{ revision: 1, notes: 'Only this was saved' }]);
  assert.equal((await owner.query('SELECT FROM audit_events')).rowCount, 0);
  assert.doesNotMatch(JSON.stringify(await page.context().storageState({ indexedDB: true })), /Typed while|Only this/);
});

async function logoutWhileBlocked(cookie, csrf, lock, request) {
  await owner.query('BEGIN');
  let blocked;
  let logout;
  try {
    await owner.query(lock);
    blocked = request();
    await waitForBlockedWriter();
    logout = await post('/auth/sign-out', cookie, { csrf });
    assert.equal(logout.status, 303);
  } finally {
    await owner.query('ROLLBACK');
  }
  return { logout, result: await blocked };
}

test('logout while My drafts waits hides the list until the same principal signs in again', async () => {
  const sub = randomUUID();
  const cookie = await signIn(sub);
  const saved = { ...await form(create, cookie), action: 'save', text: 'Original draft' };
  assert.equal((await post(create, cookie, saved)).status, 303);
  const { result } = await logoutWhileBlocked(cookie, saved.csrf, 'LOCK drafts IN ACCESS EXCLUSIVE MODE',
    () => get('/en/drafts', cookie));
  assert.equal(result.status, 401);
  assert.doesNotMatch(await result.text(), /Jardim|Original draft|Draft revision/);
  const fresh = await signIn(sub);
  assert.match(await (await get('/en/drafts', fresh)).text(), /Draft revision 1/);
  assert.match(await (await get(create, fresh)).text(), /Original draft/);
});

test('logout during autosave preserves one bounded late copy for the original issuer after restart', async () => {
  const sub = randomUUID();
  const cookie = await signIn(sub);
  const saved = { ...await form(create, cookie), action: 'save', text: 'Earlier', detail: 'First note' };
  assert.equal((await post(create, cookie, saved)).status, 303);
  const pending = { ...await form(create, cookie), action: 'autosave', text: 'Later', detail: 'Second note', sign: 'L520' };
  const { logout, result: denied } = await logoutWhileBlocked(cookie, pending.csrf, 'SELECT id FROM drafts FOR UPDATE',
    () => post(create, cookie, pending));
  assert.doesNotMatch(location(logout), /Earlier|Later|Second note|L520/);
  assert.equal(denied.status, 401);
  assert.doesNotMatch(await denied.text(), /Earlier|Later|Second note|L520/);
  assert.equal((await post(create, '', pending)).status, 403);
  serve(alternate);
  const other = await signIn(sub, alternate);
  const list = await get('/en/drafts', other);
  assert.equal(list.status, 200);
  const empty = await list.text();
  assert.match(empty, /You have no drafts available/);
  assert.doesNotMatch(empty, /Jardim/);
  const editor = await get(create, other);
  assert.equal(editor.status, 200);
  const blank = await editor.text();
  assert.match(blank, /Save draft/);
  assert.doesNotMatch(blank, /Earlier|Later|Second note|L520|Recovered work/);
  serve(provider);
  const fresh = await signIn(sub);
  const work = await (await get(create, fresh)).text();
  assert.match(work, /First note/);
  assert.match(work, /Second note/);
  assert.deepEqual((await owner.query("SELECT revision, payload->>'text' AS text FROM drafts")).rows,
    [{ revision: 1, text: 'Earlier' }]);
  assert.deepEqual((await owner.query(`
    SELECT draft_revision, payload->>'text' AS text, payload->>'sign' AS sign
    FROM draft_recoveries WHERE consumed_at IS NOT NULL`)).rows, [{ draft_revision: 1, text: 'Later', sign: 'L520' }]);
});

test('an older edit with no topic keeps the published topic in both saved and recovered copies', async t => {
  await owner.query(`
    UPDATE collections SET registered_level=3 WHERE legacy_sgn=42;
    UPDATE entries SET topic='Garden birds'
  `);
  const page = await browserPage(t);
  await page.goto(origin + edit);
  const cookie = (await page.context().cookies(origin)).map(c => c.name + '=' + c.value).join('; ');
  const older = { ...await form(edit, cookie), action: 'save', sign, text: 'Earlier notes' };
  const competing = { ...await form(edit, cookie), action: 'save', sign, text: 'Other notes' };
  assert.equal((await post(edit, cookie, older)).status, 303);
  await page.reload();
  assert.equal(await page.getByLabel('Topic').inputValue(), 'Garden birds');
  assert.equal(await page.getByRole('status').innerText(), 'Draft saved');
  assert.equal((await post(edit, cookie, competing)).status, 409);
  await page.reload();
  const compare = page.getByRole('region', { name: 'Compare drafts' });
  assert.equal(await compare.getByText('Garden birds', { exact: true }).count(), 2);
  assert.equal(await page.getByRole('status').innerText(), 'Draft saved');
});

const privateEdit = {
  sign, terms: 'Oak\nGrove', detail: 'Private note\nLine two', text: 'A tree', source: 'Shared source',
};
const newerEdit = {
  sign: 'R520x520S10011490x490', terms: 'Pine\nWood', detail: 'Published note\nLine two',
  text: 'A tree', source: 'Shared source',
};

async function saveBeforePublication(first, second, draft = privateEdit, publication = newerEdit) {
  assert.equal((await post(edit, first, { ...await form(edit, first), action: 'save', ...draft })).status, 303);
  assert.equal((await post(edit, second, { ...await form(edit, second), action: 'publish', ...publication })).status, 303);
}

async function competingEdits(draft = privateEdit) {
  await owner.query('UPDATE collections SET registered_level=3 WHERE legacy_sgn=42');
  const first = await signIn();
  const second = await signIn();
  await saveBeforePublication(first, second, draft);
  return { first, second };
}

test('a stale draft compares the current publication with the private fields and identifies both revisions', async () => {
  const { first, second } = await competingEdits();
  const response = await get(edit, first);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  const comparison = await response.text();
  assert.ok(comparison.includes('Published revision 2'));
  for (const value of ['Draft revision 1', 'Based on revision 1', ...Object.values(privateEdit), ...Object.values(newerEdit)]) {
    assert.ok(comparison.includes(value), value);
  }
  assert.doesNotMatch(await (await get(edit, second)).text(), /Private note|Oak/);
});

async function comparisonForm(cookie) {
  const response = await get(edit, cookie);
  assert.equal(response.status, 200);
  const html = await response.text();
  const value = field => new RegExp('name="' + field + '" value="([^"]*)"').exec(html)?.[1];
  return {
    action: 'reconcile', csrf: value('csrf'), draft: value('draft'), revision: value('revision'),
    base: value('base'), draftBase: value('draftBase'),
    'keep-terms': 'draft', 'keep-sign': 'published', 'keep-detail': 'published',
  };
}

test('choosing published notes and SignWriting with draft terms changes only the review draft', async () => {
  const { first } = await competingEdits();
  const choices = await comparisonForm(first);
  const result = await post(edit, first, choices);
  assert.equal(result.status, 303);
  assert.equal(location(result), edit);
  const reviewed = { ...privateEdit, sign: newerEdit.sign, detail: newerEdit.detail, topic: '', attribution: '', signtext: '' };
  assert.deepEqual((await owner.query('SELECT revision, base_revision, payload FROM drafts')).rows,
    [{ revision: 2, base_revision: 2, payload: reviewed }]);
  const review = await (await get(edit, first)).text();
  for (const value of Object.values(reviewed)) assert.ok(review.includes(value));
  assert.doesNotMatch(review, /Private note|Pine/);
  assert.match(await (await get(entry)).text(), /Pine/);
  const replay = await post(edit, first, choices);
  assert.equal(replay.status, 409);
  assert.doesNotMatch(await replay.text(), /Published note|Private note|Oak|Pine/);
  assert.deepEqual((await owner.query('SELECT revision, base_revision, payload FROM drafts')).rows,
    [{ revision: 2, base_revision: 2, payload: reviewed }]);
  assert.deepEqual((await owner.query('SELECT revision, detail FROM entries')).rows, [{ revision: 2, detail: newerEdit.detail }]);
  const published = await post(edit, first, { ...await form(edit, first), ...reviewed, action: 'publish' });
  assert.equal(published.status, 303);
  assert.equal(location(published), entry);
  assert.deepEqual((await owner.query('SELECT revision, detail, sign FROM entries')).rows,
    [{ revision: 3, detail: newerEdit.detail, sign: newerEdit.sign }]);
  const visible = await (await get(entry)).text();
  assert.match(visible, /Oak/);
  assert.doesNotMatch(visible, /Private note|Pine/);
  assert.equal((await owner.query('SELECT FROM drafts')).rowCount, 0);
});

test('tampered or incomplete decisions cannot replace a stale draft or inject field values', async () => {
  const { first } = await competingEdits();
  const choices = await comparisonForm(first);
  const missing = { ...choices };
  delete missing['keep-detail'];
  for (const form of [
    missing, { ...choices, 'keep-detail': 'both' }, { ...choices, 'keep-source': 'published' },
    { ...choices, detail: 'Injected note' },
  ]) {
    const rejected = await post(edit, first, form);
    assert.equal(rejected.status, 422);
    assert.doesNotMatch(await rejected.text(), /Private note|Published note|Injected note/);
  }
  for (const drift of [{ draftBase: '2' }, { base: '1' }, { draft: randomUUID() }, { revision: '2' }]) {
    const rejected = await post(edit, first, { ...choices, ...drift });
    assert.equal(rejected.status, 409);
    assert.doesNotMatch(await rejected.text(), /Private note|Published note|Pine|Oak/);
  }
  assert.deepEqual((await owner.query("SELECT revision, base_revision, payload->>'detail' AS note FROM drafts")).rows,
    [{ revision: 1, base_revision: 1, note: privateEdit.detail }]);
  assert.equal((await owner.query('SELECT FROM draft_recoveries WHERE consumed_at IS NOT NULL')).rowCount, 0);
  assert.deepEqual((await owner.query('SELECT revision, detail FROM entries')).rows, [{ revision: 2, detail: newerEdit.detail }]);
});

test('reconciliation rechecks the locked Entry and hides both versions after access is revoked', async () => {
  const { first } = await competingEdits();
  const choices = await comparisonForm(first);
  async function behindLock(change, fields, status) {
    await owner.query('BEGIN');
    let pending;
    try {
      await owner.query(change);
      pending = post(edit, first, fields);
      await waitForBlockedWriter();
      await owner.query('COMMIT');
    } catch (error) {
      await owner.query('ROLLBACK');
      throw error;
    }
    const response = await pending;
    assert.equal(response.status, status);
    assert.doesNotMatch(await response.text(), /Private note|Published note|Third note|Pine|Oak/);
  }
  await behindLock("UPDATE entries SET revision=3, detail='Third note'", choices, 409);
  const next = await comparisonForm(first);
  assert.equal(next.base, '3');
  await behindLock('UPDATE collections SET public_level=0, registered_level=0 WHERE legacy_sgn=42', next, 404);
  const hidden = await get(edit, first);
  assert.equal(hidden.status, 404);
  assert.doesNotMatch(await hidden.text(), /Private note|Third note|Pine|Oak/);
  assert.deepEqual((await owner.query('SELECT revision, detail FROM entries')).rows, [{ revision: 3, detail: 'Third note' }]);
  assert.deepEqual((await owner.query("SELECT revision, base_revision, payload->>'detail' AS note FROM drafts")).rows,
    [{ revision: 1, base_revision: 1, note: privateEdit.detail }]);
});

test('logout at the draft lock leaves the stale comparison private and resumable', async () => {
  const { first } = await competingEdits();
  const choices = await comparisonForm(first);
  const { rows: [{ subject }] } = await owner.query('SELECT subject FROM principals JOIN drafts ON principals.id=owner_id');
  const { result } = await logoutWhileBlocked(first, choices.csrf, 'SELECT id FROM drafts FOR UPDATE',
    () => post(edit, first, choices));
  assert.equal(result.status, 401);
  assert.doesNotMatch(await result.text(), /Private note|Published note|Pine|Oak/);
  const fresh = await signIn(subject);
  const retry = await comparisonForm(fresh);
  assert.equal(retry.revision, '1');
  assert.equal(retry.draftBase, '1');
  assert.match(await (await get(edit, fresh)).text(), /Private note/);
  assert.deepEqual((await owner.query('SELECT revision, detail FROM entries')).rows, [{ revision: 2, detail: newerEdit.detail }]);
});

for (const change of ['another publication', 'autosave']) {
  test(change + ' during review rejects Publish and retains both newer work and late input', async () => {
    const { first, second } = await competingEdits();
    const choices = { ...await comparisonForm(first), 'keep-detail': 'draft' };
    assert.equal((await post(edit, first, choices)).status, 303);
    const pending = { ...await form(edit, first), ...privateEdit, sign: newerEdit.sign, action: 'publish', detail: 'Late note' };
    const other = change === 'autosave' ? first : second;
    const action = change === 'autosave' ? 'autosave' : 'publish';
    const changed = await post(edit, other, {
      ...await form(edit, other), ...newerEdit, detail: 'Third note', action,
    });
    assert.equal(changed.status, change === 'autosave' ? 200 : 303);
    const denied = await post(edit, first, pending);
    assert.equal(denied.status, 409);
    assert.doesNotMatch(await denied.text(), /Third note|Late note|Private note/);
    const resumed = await (await get(edit, first)).text();
    assert.match(resumed, /Third note/);
    assert.match(resumed, /Late note/);
    assert.deepEqual((await owner.query('SELECT revision, detail FROM entries')).rows, change === 'autosave'
      ? [{ revision: 2, detail: newerEdit.detail }] : [{ revision: 3, detail: 'Third note' }]);
    assert.deepEqual((await owner.query("SELECT revision, base_revision, payload->>'detail' AS note FROM drafts")).rows,
      [{ revision: change === 'autosave' ? 3 : 2, base_revision: 2, note: change === 'autosave' ? 'Third note' : privateEdit.detail }]);
    assert.deepEqual((await owner.query(`SELECT draft_revision, base_revision, payload->>'detail' AS note
      FROM draft_recoveries WHERE consumed_at IS NOT NULL`)).rows, [{ draft_revision: 2, base_revision: 2, note: 'Late note' }]);
  });
}

for (const javaScriptEnabled of [false, true]) {
  test('localized reconciliation and separate publication with JavaScript ' + javaScriptEnabled, async t => {
    await owner.query('UPDATE collections SET registered_level=3 WHERE legacy_sgn=42');
    let revision = 1;
    for (const [width, height] of [[390, 844], [768, 1024], [1440, 900]]) {
      serve(provider);
      const page = await browserPage(t, javaScriptEnabled, { width, height });
      const first = (await page.context().cookies(origin)).map(c => c.name + '=' + c.value).join('; ');
      const second = await signIn();
      const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
      for (const labels of [
        { locale: 'en', revision: 'Published revision', draft: 'Keep draft', published: 'Keep published',
          save: 'Save and review draft', saved: 'Draft saved', notes: 'Notes', publish: 'Publish' },
        { locale: 'pt-BR', revision: 'Revisão publicada', draft: 'Manter rascunho', published: 'Manter publicação',
          save: 'Salvar e revisar rascunho', saved: 'Rascunho salvo', notes: 'Notas', publish: 'Publicar' },
        { locale: 'ar', revision: 'المراجعة المنشورة', draft: 'الاحتفاظ بالمسودة', published: 'الاحتفاظ بالمنشور',
          save: 'حفظ المسودة ومراجعتها', saved: 'حُفظت المسودة', notes: 'ملاحظات', publish: 'نشر' },
      ]) {
        const path = origin + edit.replace('/en/', '/' + labels.locale + '/');
        const detail = labels.notes.repeat(45) + '\n<&>';
        const draft = { ...privateEdit, detail, signtext: sign, topic: 'Old topic', attribution: 'Draft author' };
        const published = { ...newerEdit, topic: 'New topic', attribution: 'Other author' };
        await saveBeforePublication(first, second, draft, published);
        revision++;
        await page.goto(path);
        const alert = page.getByRole('alert');
        await alert.and(page.locator(':focus')).waitFor();
        const box = await alert.boundingBox();
        assert.ok(box.y >= 0 && box.y + box.height <= height);
        assert.ok(await page.getByText(labels.revision + ' ' + revision).isVisible());
        assert.equal(await page.evaluate(() => document.dir), labels.locale === 'ar' ? 'rtl' : 'ltr');
        assert.ok(await fits());
        const button = name => page.getByRole('button', { name, exact: true });
        assert.equal(await button(labels.publish).count(), 0);
        await button(labels.save).press('Enter');
        const radio = name => page.getByRole('radio', { name });
        assert.ok(await radio(labels.published + ' Pine').evaluate(input => input === document.activeElement));
        assert.equal(await page.getByRole('radio', { checked: true }).count(), 0);
        for (const value of ['Pine', 'New topic', newerEdit.sign, 'Other author']) {
          await radio(labels.published + ' ' + value).press('Space');
        }
        assert.equal(await page.getByText(newerEdit.sign, { exact: true }).evaluate(el => getComputedStyle(el).direction), 'ltr');
        const passage = radio(labels.draft + ' ' + sign).last();
        await passage.press('Space');
        const note = radio(labels.draft + ' ' + labels.notes);
        if (width < 1000) await note.tap();
        else await note.press('Space');
        await enterAndNavigate(button(labels.save));
        await page.getByText(labels.saved, { exact: true }).waitFor();
        assert.equal(await page.getByRole('textbox', { name: labels.notes, exact: true }).inputValue(), detail);
        assert.equal(await page.locator('[name=signtext]').inputValue(), sign);
        assert.equal(await page.locator('[name=sign]').inputValue(), newerEdit.sign);
        assert.equal(await page.locator('[name=terms]').inputValue(), 'Pine\nWood');
        assert.ok(await fits());
        assert.deepEqual((await owner.query('SELECT revision, detail FROM entries')).rows, [{ revision, detail: newerEdit.detail }]);
        await page.goBack();
        assert.equal(await button(labels.save).count(), 0);
        assert.equal(await page.getByRole('textbox', { name: labels.notes, exact: true }).inputValue(), detail);
        assert.deepEqual((await owner.query("SELECT revision, payload->>'detail' AS note FROM drafts")).rows,
          [{ revision: 2, note: detail }]);
        assert.deepEqual((await owner.query('SELECT revision, detail FROM entries')).rows, [{ revision, detail: newerEdit.detail }]);
        await button(labels.publish).press('Enter');
        await page.waitForURL(path.slice(0, -5));
        revision++;
        assert.deepEqual((await owner.query('SELECT revision, detail, topic, attribution FROM entries')).rows,
          [{ revision, detail, topic: 'New topic', attribution: 'Other author' }]);
        assert.equal((await owner.query('SELECT FROM drafts')).rowCount, 0);
      }
      await page.context().close();
    }
  });
}

test('switching language carries partial choices only for the same compared revisions', async t => {
  await owner.query('UPDATE collections SET registered_level=3 WHERE legacy_sgn=42');
  const page = await browserPage(t);
  const first = (await page.context().cookies(origin)).map(c => c.name + '=' + c.value).join('; ');
  const second = await signIn();
  await saveBeforePublication(first, second);
  await page.goto(origin + edit);
  await page.getByRole('radio', { name: /Keep draft Private note/ }).check();
  await page.locator('header summary').click();
  await clickAndNavigate(page.getByText('Português (Brasil)', { exact: true }));
  assert.equal(await page.getByRole('radio', { checked: true }).count(), 1);
  assert.ok(await page.getByRole('radio', { name: /Manter rascunho Private note/ }).isChecked());
  assert.equal(page.url(), origin + edit.replace('/en/', '/pt-BR/'));
  assert.equal((await post(edit, second, { ...await form(edit, second), ...newerEdit, detail: 'Third note', action: 'publish' })).status, 303);
  await page.locator('header summary').click();
  await clickAndNavigate(page.getByText('English', { exact: true }));
  assert.match(await page.getByRole('heading').innerText(), /draft or Entry changed/);
  await clickAndNavigate(page.getByRole('link', { name: 'Resume draft' }));
  assert.equal(await page.getByRole('radio', { checked: true }).count(), 0);
  assert.ok(await page.getByRole('radio', { name: /Keep published Third note/ }).isVisible());
  assert.deepEqual((await owner.query('SELECT revision, base_revision FROM drafts')).rows, [{ revision: 1, base_revision: 1 }]);
});

test('unfinished SignWriting can be kept for correction but cannot publish from review', async () => {
  const unfinished = { ...privateEdit, sign: 'L520' };
  const { first } = await competingEdits(unfinished);
  const choices = { ...await comparisonForm(first), 'keep-sign': 'draft', 'keep-detail': 'draft' };
  assert.equal((await post(edit, first, choices)).status, 303);
  const review = await (await get(edit, first)).text();
  assert.match(review, /L520/);
  assert.match(review, /Private note/);
  const rejected = await post(edit, first, { ...await form(edit, first), ...unfinished, action: 'publish' });
  assert.equal(rejected.status, 422);
  assert.match(await rejected.text(), /Invalid/);
  assert.deepEqual((await owner.query("SELECT base_revision, payload->>'sign' AS sign, payload->>'detail' AS note FROM drafts")).rows,
    [{ base_revision: 2, sign: 'L520', note: privateEdit.detail }]);
  assert.deepEqual((await owner.query('SELECT revision, sign, detail FROM entries')).rows,
    [{ revision: 2, sign: newerEdit.sign, detail: newerEdit.detail }]);
});

test('a language change detects stale choices before the final session check after a lock wait', async () => {
  const { first, second } = await competingEdits();
  const choices = { ...await comparisonForm(first), action: 'compare' };
  assert.equal((await post(edit, second, {
    ...await form(edit, second), ...newerEdit, action: 'publish', detail: 'Next publication',
  })).status, 303);
  const { result } = await logoutWhileBlocked(first, choices.csrf, 'SELECT id FROM drafts FOR UPDATE',
    () => post(edit.replace('/en/', '/pt-BR/'), first, choices));
  assert.equal(result.status, 409);
  assert.doesNotMatch(await result.text(), /Private note|Next publication|Pine|Oak/);
  assert.deepEqual((await owner.query("SELECT revision, base_revision, payload->>'detail' AS note FROM drafts")).rows,
    [{ revision: 1, base_revision: 1, note: privateEdit.detail }]);
  assert.deepEqual((await owner.query('SELECT revision, detail FROM entries')).rows, [{ revision: 3, detail: 'Next publication' }]);
});

test('a failed reconciliation retries only the choices against the same revisions without JavaScript', async t => {
  await owner.query('UPDATE collections SET registered_level=3 WHERE legacy_sgn=42');
  const page = await browserPage(t);
  const first = (await page.context().cookies(origin)).map(c => c.name + '=' + c.value).join('; ');
  await saveBeforePublication(first, await signIn());
  await page.goto(origin + edit);
  for (const name of [/Keep published Pine/, /Keep draft L520/, /Keep draft Private note/]) {
    await page.getByRole('radio', { name }).check();
  }
  const save = page.getByRole('button', { name: 'Save and review draft' });
  await owner.query('REVOKE UPDATE ON drafts FROM health_probe');
  try {
    const response = page.waitForResponse(r => r.url() === origin + edit && r.request().method() === 'POST');
    await clickAndNavigate(save);
    assert.equal((await response).status(), 503);
  } finally {
    await owner.query('GRANT UPDATE ON drafts TO health_probe');
  }
  assert.doesNotMatch(await page.content(), /Private note|Published note|Pine|Oak/);
  await clickAndNavigate(page.getByRole('button', { name: 'Resume draft' }));
  assert.equal(await page.getByRole('radio', { checked: true }).count(), 3);
  assert.ok(await page.getByRole('radio', { name: /Keep published Pine/ }).isChecked());
  assert.ok(await page.getByRole('radio', { name: /Keep draft Private note/ }).isChecked());
  assert.deepEqual((await owner.query('SELECT revision, base_revision FROM drafts')).rows, [{ revision: 1, base_revision: 1 }]);
  assert.deepEqual((await owner.query('SELECT revision, detail FROM entries')).rows, [{ revision: 2, detail: newerEdit.detail }]);
});

test('choosing draft terms preserves each original language through replacement, review and publish', async t => {
  await owner.query("UPDATE collections SET registered_level=3 WHERE legacy_sgn=42; UPDATE terms SET term='Flor'");
  const page = await browserPage(t);
  const first = (await page.context().cookies(origin)).map(c => c.name + '=' + c.value).join('; ');
  await saveBeforePublication(first, await signIn(), { ...privateEdit, terms: 'Flor\nFlor' });
  await page.goto(origin + edit);
  await page.getByRole('radio', { name: 'Keep draft Flor Flor' }).check();
  await page.getByRole('radio', { name: /Keep published R520/ }).check();
  await page.getByRole('radio', { name: /Keep published Published note/ }).check();
  await clickAndNavigate(page.getByRole('button', { name: 'Save and review draft' }));
  await clickAndNavigate(page.getByRole('button', { name: 'Preview' }));
  const preview = page.getByRole('region', { name: 'Preview', exact: true });
  assert.deepEqual(await preview.getByText('Flor', { exact: true }).evaluateAll(terms => terms.map(term => term.lang)), ['pt', 'en']);
  await clickAndNavigate(page.getByRole('button', { name: 'Publish', exact: true }));
  assert.equal(page.url(), origin + entry);
  assert.deepEqual((await owner.query('SELECT term, language FROM terms ORDER BY ordinal')).rows,
    [{ term: 'Flor', language: 'pt' }, { term: 'Flor', language: 'en' }]);
});

test('published terms selected for review retain their tags if another publication intervenes', async () => {
  await owner.query('UPDATE collections SET registered_level=3 WHERE legacy_sgn=42');
  const first = await signIn();
  const second = await signIn();
  const selected = { ...newerEdit, terms: 'Flor\nFlower' };
  await saveBeforePublication(first, second, privateEdit, selected);
  const choices = { ...await comparisonForm(first), 'keep-terms': 'published' };
  assert.equal((await post(edit, first, choices)).status, 303);
  assert.equal((await post(edit, second, { ...await form(edit, second), ...newerEdit, action: 'publish' })).status, 303);
  const again = await comparisonForm(first);
  delete again['keep-detail'];
  delete again['keep-sign'];
  assert.equal((await post(edit, first, again)).status, 303);
  assert.equal((await post(edit, first, { ...await form(edit, first), ...selected, action: 'publish' })).status, 303);
  assert.deepEqual((await owner.query('SELECT term, language FROM terms ORDER BY ordinal')).rows,
    [{ term: 'Flor', language: 'pt' }, { term: 'Flower', language: 'en' }]);
});

test('the same spellings with lost language tags require an explicit choice', async t => {
  await owner.query('UPDATE collections SET registered_level=3 WHERE legacy_sgn=42');
  const page = await browserPage(t);
  const first = (await page.context().cookies(origin)).map(c => c.name + '=' + c.value).join('; ');
  const second = await signIn();
  const original = { ...privateEdit, terms: 'Flor\nFlower' };
  await saveBeforePublication(first, second, original);
  assert.equal((await post(edit, second, { ...await form(edit, second), ...original, action: 'publish' })).status, 303);
  await page.goto(origin + edit);
  assert.equal(await page.getByRole('radio').count(), 2);
  await page.getByRole('radio', { name: /Keep draft Flor Flower.*pt.*en/ }).check();
  assert.ok(await page.getByRole('radio', { name: /Keep published Flor Flower.*—.*—/ }).isVisible());
  await clickAndNavigate(page.getByRole('button', { name: 'Save and review draft' }));
  await clickAndNavigate(page.getByRole('button', { name: 'Publish', exact: true }));
  assert.deepEqual((await owner.query('SELECT term, language FROM terms ORDER BY ordinal')).rows,
    [{ term: 'Flor', language: 'pt' }, { term: 'Flower', language: 'en' }]);
});

test('choosing a known untagged draft cannot inherit newly imported tags', async () => {
  await owner.query("UPDATE collections SET registered_level=3 WHERE legacy_sgn=42; UPDATE terms SET language=NULL");
  const first = await signIn();
  const original = { ...privateEdit, terms: 'Flor\nFlower' };
  assert.equal((await post(edit, first, { ...await form(edit, first), ...original, action: 'save' })).status, 303);
  await owner.query("UPDATE terms SET language='pt'; UPDATE entries SET revision=2");
  const formData = await comparisonForm(first);
  const selection = { ...formData, 'keep-text': 'draft', 'keep-signtext': 'draft',
    'keep-detail': 'draft', 'keep-source': 'draft', 'keep-attribution': 'draft' };
  assert.equal((await post(edit, first, selection)).status, 303);
  assert.equal((await post(edit, first, { ...await form(edit, first), ...original, action: 'publish' })).status, 303);
  assert.deepEqual((await owner.query('SELECT term, language FROM terms ORDER BY ordinal')).rows,
    [{ term: 'Flor', language: null }, { term: 'Flower', language: null }]);
});

test('SignMaker keeps invalid FSW focused for correction before preview', async t => {
  const page = await browserPage(t);
  await page.goto(origin + collection + '/tools/signmaker');
  const input = page.locator('textarea[name=value]');
  await input.fill('unfinished');
  await submitEditor(page, 'Preview');
  assert.equal(await input.inputValue(), 'unfinished');
  assert.ok(await input.evaluate(el => el === document.activeElement && el.ariaInvalid === 'true'));
});

test('Entry SignMaker keeps SWU on cancel and returns only the accepted sign without submitting', async t => {
  const page = await browserPage(t, true, { width: 390, height: 844 });
  await page.goto(origin + entry);
  const field = page.locator('[name=sign]');
  const encoding = page.locator('[name=signEncoding]');
  const passage = page.locator('[name=signtext]');
  const swu = '𝠀񀀒𝠂𝤚𝤚񀀁𝣼𝣼';
  await encoding.selectOption('SWU');
  await field.fill(swu);
  await passage.fill('unsent notes');
  const launch = page.getByRole('button', { name: 'SignMaker' });
  await launch.tap();
  const dialog = page.getByRole('dialog');
  await dialog.locator('#lane').selectOption('R');
  await page.keyboard.press('Escape');
  assert.equal(await field.inputValue(), swu);
  assert.equal(await encoding.inputValue(), 'SWU');
  assert.ok(await launch.evaluate(el => el === document.activeElement));
  await launch.press('Enter');
  await dialog.locator('#lane').selectOption('R');
  await dialog.getByRole('spinbutton', { name: 'X' }).fill('749');
  await page.keyboard.press('Tab');
  await editorButton(page)('Accept');
  const error = dialog.getByRole('alert');
  await error.waitFor();
  assert.ok(await error.evaluate(el => el === document.activeElement && el.textContent.includes('Invalid')));
  await dialog.getByRole('spinbutton', { name: 'X' }).fill('490');
  await page.keyboard.press('Tab');
  await editorButton(page)('Accept');
  await dialog.waitFor({ state: 'hidden' });
  assert.ok(await launch.evaluate(el => el === document.activeElement));
  assert.equal(await field.inputValue(), 'AS10011R520x520S10000490x490');
  assert.equal(await encoding.inputValue(), 'FSW');
  assert.equal(await passage.inputValue(), 'unsent notes');
  assert.equal(page.url(), origin + entry);
  await page.reload();
  assert.equal(await field.inputValue(), 'AS10011L520x520S10000490x490');
});

async function assertDialogFits(dialog, width, height, actions) {
  assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth));
  for (const name of actions) {
    const box = await dialog.getByRole('button', { name, exact: true }).boundingBox();
    assert.ok(box.x >= 0 && box.x + box.width <= width && box.y >= 0 && box.y + box.height <= height);
  }
}

test('localized SignMaker previews an edited Entry seed and hands it to Customize privately', async t => {
  const edited = 'AS10011R520x520S10000490x490';
  for (const javaScriptEnabled of [false, true]) {
    for (const [width, height] of [[390, 844], [768, 1024], [1440, 900]]) {
      const page = await browserPage(t, javaScriptEnabled, { width, height });
      for (const [locale, preview, customize, accept, cancel] of [
        ['en', 'Preview', 'Customize', 'Accept', 'Cancel'],
        ['pt-BR', 'Pré-visualizar', 'Personalizar', 'Aceitar', 'Cancelar'],
        ['ar', 'معاينة', 'تخصيص', 'قبول', 'إلغاء'],
      ]) {
        const root = origin + collection.replace('/en/', '/' + locale + '/') + '/tools/';
        const path = root + 'signmaker?entry=' + entry.split('/').pop();
        await page.goto(path);
        const field = page.locator('textarea[name=value]');
        assert.equal(await field.inputValue(), 'AS10011L520x520S10000490x490');
        assert.equal(await field.evaluate(el => getComputedStyle(el).direction), 'ltr');
        if (javaScriptEnabled) {
          const launch = page.getByRole('button', { name: 'SignMaker' });
          await launch.press('Enter');
          const dialog = page.getByRole('dialog');
          await dialog.locator('#lane').selectOption('R');
          await assertDialogFits(dialog, width, height, [cancel, accept]);
          await editorButton(page)(accept);
          await dialog.waitFor({ state: 'hidden' });
          assert.ok(await launch.evaluate(el => el === document.activeElement));
        } else {
          await field.fill(edited);
        }
        assert.equal(page.url(), path);
        assert.equal(await field.inputValue(), edited);
        await submitEditor(page, preview);
        assert.equal(await page.locator('output').innerText(), edited);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        await page.goBack();
        assert.equal(page.url(), path);
        assert.equal(await field.inputValue(), edited);
        await submitEditor(page, preview);
        await submitEditor(page, customize);
        assert.equal(page.url(), root + 'customize');
        assert.equal(await page.locator('textarea').inputValue(), edited);
      }
      await page.context().close();
    }
  }
});

test('when SignMaker cannot load the writer keeps the sign and unrelated unsent text', async t => {
  const page = await browserPage(t, true);
  await page.route('**/assets/signmaker.js', route => route.abort());
  await page.goto(origin + create);
  await page.locator('[name=text]').fill('unsent');
  const field = page.locator('[name=sign]');
  await field.fill(sign);
  await editorButton(page)('SignMaker');
  const error = page.getByText('Service unavailable', { exact: true });
  await error.waitFor();
  assert.ok(await error.evaluate(el => el === document.activeElement));
  assert.equal(await field.inputValue(), sign);
  assert.equal(await page.locator('[name=text]').inputValue(), 'unsent');
  await field.fill('unfinished');
  assert.ok(await error.isHidden());
  assert.equal(page.url(), origin + create);
});

test('correcting standalone FSW clears the error and retires outdated preview actions', async t => {
  const page = await browserPage(t, true);
  await page.goto(origin + collection + '/tools/signmaker');
  const field = page.locator('textarea[name=value]');
  await field.fill('unfinished');
  await submitEditor(page, 'Preview');
  const error = page.getByText(/Invalid SignWriting/);
  await error.waitFor();
  await field.fill(sign);
  assert.ok(await error.isHidden());
  assert.equal(await page.getByRole('alert').filter({ visible: true }).count(), 0);
  await submitEditor(page, 'Preview');
  const customize = page.getByRole('button', { name: 'Customize' });
  await customize.waitFor();
  await editorButton(page)('SignMaker');
  await page.locator('#lane').selectOption('R');
  await editorButton(page)('Accept');
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  assert.ok(await customize.isHidden());
  assert.ok(await page.getByRole('button', { name: 'Search by sign' }).isHidden());
  await submitEditor(page, 'Preview');
  assert.equal(await page.locator('output').innerText(), 'R520x520S10000490x490');
});

test('late SignMaker validation cannot interrupt corrections to Entry notation or encoding', async t => {
  const page = await browserPage(t, true);
  await page.goto(origin + entry);
  const launch = page.getByRole('button', { name: 'SignMaker' });
  const field = page.locator('[name=sign]');
  const encoding = page.locator('[name=signEncoding]');
  for (const valid of [true, false]) {
    await encoding.selectOption('FSW');
    await field.fill(valid ? sign : 'unfinished');
    const pending = Promise.withResolvers();
    await page.route('**/validate-fsw', pending.resolve, { times: 1 });
    await launch.click();
    const route = await pending.promise;
    if (valid) await encoding.selectOption('SWU');
    else await field.fill(sign);
    await field.focus();
    await route.continue();
    await page.getByRole('button', { name: 'SignMaker', disabled: false }).waitFor();
    assert.ok(await page.getByRole('dialog').isHidden());
    assert.ok(await page.getByText(/Invalid SignWriting/).isHidden());
    assert.ok(await field.evaluate(el => el === document.activeElement));
    assert.equal(await field.inputValue(), sign);
  }
});

test('delayed SignMaker validation preserves a coordinate still being typed', async t => {
  const page = await browserPage(t, true);
  await page.goto(origin + create);
  const field = page.locator('[name=sign]');
  await field.fill(sign);
  await editorButton(page)('SignMaker');
  const x = page.getByRole('spinbutton', { name: 'X' });
  for (const submitted of ['749', '490']) {
    await x.fill(submitted);
    await x.press('Tab');
    const pending = Promise.withResolvers();
    await page.route('**/validate-fsw', pending.resolve, { times: 1 });
    await editorButton(page)('Accept');
    const route = await pending.promise;
    await x.fill('480');
    await route.continue();
    await page.getByRole('button', { name: 'Accept', disabled: false }).waitFor();
    assert.ok(await x.evaluate(el => el === document.activeElement));
    assert.ok(await page.getByText(/Invalid SignWriting/).isHidden());
    assert.equal(await field.inputValue(), sign);
  }
  await editorButton(page)('Accept');
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  assert.equal(await field.inputValue(), 'L520x520S10000480x490');
});

test('Entry SignText cancels one sign or the entire passage and restores keyboard focus', async t => {
  const page = await browserPage(t, true, { width: 390, height: 844 });
  await page.goto(origin + entry);
  const field = page.locator('[name=signtext]');
  const original = sign + ' S38700463x496';
  await field.fill(original);
  const launch = page.getByRole('button', { name: 'SignText' });
  const dialog = page.getByRole('dialog', { name: 'SignText' });
  const editSign = dialog.getByRole('button', { name: 'Edit', exact: true });
  const focused = locator => locator.evaluate(el => el === document.activeElement);
  await launch.press('Enter');
  assert.ok(await focused(dialog.getByRole('heading')));
  await editSign.press('Enter');
  await page.locator('#lane').selectOption('R');
  await page.keyboard.press('Escape');
  assert.ok(await focused(editSign));
  await dialog.locator('[data-accept]').press('Enter');
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(await field.inputValue(), original);
  await launch.press('Enter');
  await editSign.press('Enter');
  await page.locator('#lane').selectOption('R');
  await page.locator('#maker [data-accept]').press('Enter');
  await page.locator('#maker').waitFor({ state: 'hidden' });
  assert.ok(await focused(editSign));
  assert.equal(await dialog.getByRole('combobox', { name: 'Lane' }).inputValue(), 'R');
  assert.equal(await field.inputValue(), original);
  await dialog.locator('[data-cancel]').press('Enter');
  assert.ok(await focused(launch));
  assert.equal(await field.inputValue(), original);
  assert.equal(page.url(), origin + entry);
});

for (const javaScriptEnabled of [false, true]) {
  test('localized SignText corrects FSW and previews in ColumnMaker with JavaScript ' + javaScriptEnabled, async t => {
    const seed = sign + ' R520x520S10011490x490 S38700463x496';
    const long = Array(8).fill(seed).join(' ');
    const edited = 'M' + long.slice(1);
    for (const [width, height] of [[390, 844], [768, 1024], [1440, 900]]) {
      const page = await browserPage(t, javaScriptEnabled, { width, height });
      for (const [locale, preview, columns, accept, cancel] of [
        ['en', 'Preview', 'ColumnMaker', 'Accept', 'Cancel'],
        ['pt-BR', 'Pré-visualizar', 'ColumnMaker', 'Aceitar', 'Cancelar'],
        ['ar', 'معاينة', 'صانع الأعمدة', 'قبول', 'إلغاء'],
      ]) {
        const root = origin + collection.replace('/en/', '/' + locale + '/') + '/tools/';
        const path = root + 'signtext?entry=' + entry.split('/').pop();
        await page.goto(path);
        const field = page.locator('textarea[name=value]');
        assert.equal(await field.inputValue(), seed);
        assert.equal(await field.evaluate(el => getComputedStyle(el).direction), 'ltr');
        await page.goto(root + 'signtext');
        assert.equal(await field.inputValue(), '');
        await field.fill('unfinished');
        await submitEditor(page, preview);
        assert.ok(await field.evaluate(el => el === document.activeElement && el.ariaInvalid === 'true'));
        assert.equal(await field.inputValue(), 'unfinished');
        assert.ok(await page.getByRole('alert').filter({ hasText: /\S/ }).innerText());
        await page.goBack();
        assert.equal(await field.inputValue(), 'unfinished');
        await page.goto(path);
        if (javaScriptEnabled) {
          await field.fill(long);
          const launch = page.getByRole('button', { name: 'SignText' });
          if (width === 390) await launch.tap();
          else await launch.press('Enter');
          const dialog = page.getByRole('dialog');
          await dialog.getByRole('combobox').first().focus();
          await dialog.getByRole('combobox').first().selectOption('M');
          assert.ok(await dialog.getByRole('combobox').first().evaluate(el => el === document.activeElement));
          await assertDialogFits(dialog, width, height, [cancel, accept]);
          await editorButton(page)(accept);
          await dialog.waitFor({ state: 'hidden' });
          assert.ok(await launch.evaluate(el => el === document.activeElement));
        } else {
          await field.fill(edited);
        }
        assert.equal(await field.inputValue(), edited);
        await submitEditor(page, preview);
        assert.equal(await page.locator('output').innerText(), edited);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        await page.goBack();
        assert.equal(page.url(), path);
        assert.equal(await field.inputValue(), edited);
        await submitEditor(page, preview);
        const handoff = page.waitForResponse(r => r.url() === root + 'columnmaker' && r.request().method() === 'POST');
        await submitEditor(page, columns);
        assert.equal((await handoff).headers()['cache-control'], 'private, no-store');
        assert.equal(await page.locator('textarea').inputValue(), edited);
      }
      await page.context().close();
    }
  });
}

test('SignText keeps nested insertion private and recovers the last draft after access returns', async t => {
  const page = await browserPage(t, true);
  await page.goto(origin + create);
  const field = page.locator('[name=signtext]');
  const button = editorButton(page);
  await field.fill(sign);
  await page.getByText('Draft saved', { exact: true }).waitFor();
  const writes = [];
  page.on('request', req => {
    if (req.method() === 'POST' && req.url() === origin + create) writes.push(req.postData());
  });
  await button('SignText');
  await button('Insert sign');
  await button('Add symbol');
  await page.locator('#maker [data-accept]').click();
  await page.locator('#maker').waitFor({ state: 'hidden' });
  await button('Punctuation');
  await page.getByRole('combobox', { name: 'Punctuation' }).selectOption('S38800');
  await button('Move up');
  await button('Remove');
  assert.ok(await page.getByRole('combobox', { name: 'Punctuation' }).evaluate(el => el === document.activeElement));
  assert.equal(await field.inputValue(), sign);
  assert.deepEqual(writes, []);
  await owner.query('UPDATE collections SET registered_level=1 WHERE legacy_sgn=42');
  const autosave = Promise.withResolvers();
  await page.route(origin + create, async route => {
    const response = await route.fetch();
    autosave.resolve(response);
    await route.fulfill({ response });
  }, { times: 1 });
  await button('Accept');
  await page.getByText(/Autosave stopped/).waitFor();
  const rejected = await autosave.promise;
  assert.equal(rejected.status(), 403);
  assert.doesNotMatch(await rejected.text(), /S38800|L520/);
  assert.equal(await field.inputValue(), sign + ' S38800463x496');
  assert.equal(writes.length, 1);
  assert.equal(new URLSearchParams(writes[0]).get('action'), 'autosave');
  const denied = await page.request.get(origin + create);
  assert.equal(denied.status(), 403);
  assert.doesNotMatch(await denied.text(), /S38800|L520/);
  await owner.query('UPDATE collections SET registered_level=2 WHERE legacy_sgn=42');
  await page.reload();
  assert.equal(await field.inputValue(), sign);
  assert.deepEqual((await owner.query('SELECT revision FROM entries')).rows, [{ revision: 1 }]);
});

test('SignText asset failure leaves plain FSW and the unrelated sign available', async t => {
  const page = await browserPage(t, true);
  await page.route('**/assets/symbols.json', route => route.abort());
  await page.goto(origin + entry);
  const passage = page.locator('[name=signtext]');
  await passage.fill(sign);
  await editorButton(page)('SignText');
  const error = page.getByText('Service unavailable', { exact: true });
  await error.waitFor();
  assert.ok(await error.evaluate(el => el === document.activeElement));
  assert.equal(await passage.inputValue(), sign);
  assert.equal(await page.locator('[name=sign]').inputValue(), 'AS10011L520x520S10000490x490');
  await passage.fill(sign + ' S38700463x496');
  assert.ok(await error.isHidden());
  assert.equal(page.url(), origin + entry);
});

test('a delayed passage Accept cannot close SignText during a nested edit', async t => {
  const page = await browserPage(t, true);
  await page.goto(origin + entry);
  const field = page.locator('[name=signtext]');
  await field.fill(sign);
  await editorButton(page)('SignText');
  const dialog = page.getByRole('dialog', { name: 'SignText' });
  await dialog.getByRole('combobox').selectOption('R');
  const pending = Promise.withResolvers();
  await page.route('**/validate-fsw', pending.resolve, { times: 1 });
  await editorButton(page)('Accept');
  const route = await pending.promise;
  assert.ok(await page.getByRole('button', { name: 'Use current sign' }).isDisabled());
  await editorButton(page)('Edit');
  await route.continue();
  await page.locator('#passage [data-accept]:enabled').waitFor({ state: 'attached' });
  assert.equal(await field.inputValue(), sign);
  await page.keyboard.press('Escape');
  await dialog.getByRole('button', { name: 'Accept' }).click();
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(await field.inputValue(), 'R520x520S10000490x490');
});

test('SignText focuses failed sign reuse and clears feedback when the passage changes', async t => {
  const page = await browserPage(t, true);
  await page.goto(origin + entry);
  await page.locator('[name=sign]').fill('unfinished');
  const field = page.locator('[name=signtext]');
  await field.fill(sign);
  const button = editorButton(page);
  await button('SignText');
  await button('Use current sign');
  const error = page.getByText(/Invalid SignWriting/);
  await error.waitFor();
  assert.ok(await error.evaluate(el => el === document.activeElement));
  await button('Punctuation');
  assert.ok(await error.isHidden());
  assert.ok(await page.getByRole('button', { name: 'Move down' }).first().isEnabled());
  await button('Move up');
  assert.ok(await page.getByRole('combobox', { name: 'Punctuation' }).evaluate(el => el === document.activeElement));
  await button('Accept');
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  assert.equal(await field.inputValue(), 'S38700463x496 ' + sign);
  assert.equal(await page.locator('[name=sign]').inputValue(), 'unfinished');
});

test('delayed sign reuse keeps the nested sign visible and ignores a discarded passage', async t => {
  const page = await browserPage(t, true);
  await page.goto(origin + entry);
  const field = page.locator('[name=signtext]');
  const source = page.locator('[name=sign]');
  await field.fill(sign);
  const button = editorButton(page);
  const reuseLater = async () => {
    await page.getByRole('dialog').waitFor();
    const pending = Promise.withResolvers();
    await page.route('**/validate-fsw', pending.resolve, { times: 1 });
    await button('Use current sign');
    return pending.promise;
  };
  for (const input of [sign, 'unfinished']) {
    await source.fill(input);
    await button('SignText');
    const route = await reuseLater();
    await button('Cancel');
    await button('SignText');
    await page.getByRole('dialog').waitFor();
    const response = page.waitForResponse(r => r.url().endsWith('/validate-fsw'));
    await route.continue();
    await response;
    await page.getByRole('dialog').getByRole('heading').focus();
    assert.ok(await page.getByText(/Invalid SignWriting/).isHidden());
    await button('Accept');
    await page.getByRole('dialog').waitFor({ state: 'hidden' });
    assert.equal(await field.inputValue(), sign);
  }
  await source.fill(sign);
  await button('SignText');
  const route = await reuseLater();
  assert.ok(await page.getByRole('button', { name: 'Accept' }).isDisabled());
  await button('Edit');
  await route.continue();
  await page.locator('#passage select').nth(1).waitFor({ state: 'attached' });
  await page.locator('#lane').selectOption('R');
  await page.locator('#maker [data-accept]').click();
  await page.locator('#maker').waitFor({ state: 'hidden' });
  assert.ok(await page.getByRole('button', { name: 'Edit', exact: true }).first().evaluate(el => el === document.activeElement));
  assert.equal(await page.getByRole('combobox', { name: 'Lane' }).first().inputValue(), 'R');
  await button('Accept');
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  assert.equal(await field.inputValue(), 'R520x520S10000490x490 ' + sign);
});

test('adding punctuation reveals the new token at the end of a long passage', async t => {
  const page = await browserPage(t, true, { width: 390, height: 844 });
  await page.goto(origin + collection + '/tools/signtext');
  const field = page.locator('textarea[name=value]');
  const long = Array(18).fill(sign).join(' ');
  await field.fill(long);
  // Append as soon as the dialog opens, before the sign images finish rendering.
  const passage = page.locator('#passage');
  await passage.evaluate(dialog => dialog.addEventListener('focusin', () => {
    dialog.querySelector('#punctuate').click();
  }, { once: true }));
  await editorButton(page)('SignText');
  await passage.getByRole('img').nth(18).waitFor();
  const added = page.getByRole('combobox', { name: 'Punctuation' });
  assert.ok(await added.evaluate(el => {
    const { x, y } = el.getBoundingClientRect();
    return document.elementFromPoint(x + 5, y + 5) === el;
  }));
  await editorButton(page)('Accept');
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  assert.equal(await field.inputValue(), long + ' S38700463x496');
});

async function readPage(path, cookie) {
  const response = await get(path, cookie);
  assert.equal(response.status, 200);
  return response.text();
}

test('Mine filters before counting, paging, ranking and matching SignWriting', async () => {
  const cookie = await signIn();
  await owner.query(`UPDATE collections SET registered_level=1 WHERE legacy_sgn=42;
    WITH plants AS (
      INSERT INTO entries (collection_id, sign, owner_id, topic, deleted_at, text)
      SELECT collection_id, sign, CASE WHEN n>0 THEN p.id END, 'Trees', CASE WHEN n=14 THEN now() END, 'Tree ' || lpad((n+1)::text, 2, '0')
      FROM entries CROSS JOIN principals p CROSS JOIN generate_series(0,14) n
      RETURNING id, text
    )
    INSERT INTO terms (entry_id, ordinal, term) SELECT id, 1, text FROM plants`);
  const mine = collection + '?list=mine';
  assert.doesNotMatch(await readPage(collection), /list=mine/);
  const read = path => readPage(path, cookie);
  for (const path of [mine, collection + '/search?q=Tree&mode=prefix&list=mine',
    collection + '/search?type=symbol&q=100&list=mine']) {
    const sorted = path + '&topic=Trees&sort=asc';
    const first = await read(sorted);
    assert.match(first, /Entries \(13\)/);
    assert.match(first, /list=mine&amp;page=2/);
    assert.doesNotMatch(first, /Tree 01|Tree 14|Tree 15|Flower/);
    const last = await read(sorted + '&page=2');
    assert.match(last, /Tree 14/);
    assert.doesNotMatch(last, /Tree 13|Tree 15/);
  }
  const report = await read(collection + '/search?type=symbol&q=100&list=mine&frequency=base&returnPage=1');
  assert.match(report.replace(/<[^>]*>/g, ' '), /S100\s+13\s+13\b/);
  assert.equal((await get(mine + '&list=saved', cookie)).status, 422);
});

test('View follows current ownership despite forged attribution, creator, last editor and target changes', async () => {
  const firstSubject = randomUUID();
  const secondSubject = randomUUID();
  const first = await signIn(firstSubject);
  const second = await signIn(secondSubject);
  const { rows: [other] } = await owner.query('SELECT id FROM principals WHERE subject=$1', [secondSubject]);
  const created = await post(create, first, {
    ...await form(create, first), action: 'publish', sign, attribution: secondSubject, terms: 'Elm', owner_id: other.id,
  });
  assert.equal(created.status, 303);
  const path = location(created);
  const target = path + '/edit';
  const mine = collection + '?list=mine';
  await owner.query('UPDATE collections SET registered_level=1 WHERE legacy_sgn=42');
  assert.match(await (await get(mine, first)).text(), /Elm/);
  assert.match(await readPage(mine, second), /None of your Entries/);
  const split = await readPage(path, second);
  assert.match(split, /Elm/);
  assert.doesNotMatch(split, /Edit Entry/);
  for (const [url, cookie] of [[target, second], [edit, first], [create, first], [path + '/delete', first]]) {
    const denied = await get(url, cookie);
    assert.equal(denied.status, 403);
    assert.doesNotMatch(await denied.text(), new RegExp('Elm|Flower|' + secondSubject));
  }
  const data = { ...await form(target, first), action: 'save', sign, text: 'First secret', attribution: firstSubject };
  const misplaced = target.replace(collection, collection.replace(/1$/, '2'));
  assert.equal((await get(misplaced, first)).status, 404);
  assert.equal((await post(misplaced, first, data)).status, 403);
  assert.equal((await post(edit, first, data)).status, 403);
  assert.equal((await post(target, first, data)).status, 303);
  serve(alternate);
  const unrelated = await signIn(firstSubject, alternate);
  assert.match(await readPage(mine, unrelated), /None of your Entries/);
  assert.match(await readPage('/en/drafts', unrelated), /You have no drafts available/);
  const denied = await get(target, unrelated);
  assert.equal(denied.status, 403);
  assert.doesNotMatch(await denied.text(), /First secret/);
  serve(provider);
  await owner.query('UPDATE entries SET owner_id=$1 WHERE created_by IS NOT NULL', [other.id]);
  assert.match(await readPage(mine, first), /None of your Entries/);
  assert.match(await (await get(mine, second)).text(), /Elm/);
  assert.match(await readPage('/en/drafts', first), /You have no drafts available/);
  assert.equal((await get(target, first)).status, 403);
  assert.doesNotMatch(await readPage(target, second), /First secret/);
  const { rows: [draft] } = await owner.query('SELECT id, revision, base_revision FROM drafts');
  const controls = await form(target, second);
  assert.equal((await post(target, second, {
    csrf: controls.csrf, action: 'discard', confirm: 'yes', draft: draft.id, revision: draft.revision, base: draft.base_revision,
  })).status, 409);
  assert.equal((await post(target, second, {
    ...controls, action: 'publish', sign, terms: 'Oak', attribution: firstSubject, owner_id: firstSubject,
  })).status, 303);
  assert.equal((await get(target, first)).status, 403);
  assert.match(await (await get(mine, second)).text(), /Oak/);
  assert.deepEqual((await owner.query(`SELECT revision, owner_id=updated_by AS edited, created_by<>owner_id AS transferred
    FROM entries WHERE created_by IS NOT NULL`)).rows, [{ revision: 2, edited: true, transferred: true }]);
  assert.deepEqual((await owner.query("SELECT payload->>'text' AS text FROM drafts")).rows, [{ text: 'First secret' }]);
});

test('private View revocation hides Mine and drafts and blocks a bound owner edit', async () => {
  const cookie = await signIn();
  await owner.query(`UPDATE collections SET registered_level=0, public_level=0 WHERE legacy_sgn=42;
    UPDATE entries SET owner_id=(SELECT id FROM principals);
    INSERT INTO collection_grants (collection_id,principal_id,level,grantor_id,origin)
      SELECT collection_id,owner_id,1,owner_id,'fixture' FROM entries`);
  const mine = collection + '?list=mine';
  assert.match(await (await get(mine, cookie)).text(), /Flower/);
  assert.equal((await post(edit, cookie, { ...await form(edit, cookie), action: 'autosave', text: 'Unfinished' })).status, 200);
  const data = { ...await form(edit, cookie), action: 'publish', sign, terms: 'Revoked' };
  await owner.query('DELETE FROM collection_grants');
  for (const response of [await post(edit, cookie, data), await get(mine, cookie), await get(edit, cookie),
    await get(collection + '/search?q=Flo&mode=prefix&list=mine', cookie)]) {
    assert.equal(response.status, 404);
    assert.doesNotMatch(await response.text(), /Jardim|Flower|Unfinished|Revoked/);
  }
  assert.match(await readPage('/en/drafts', cookie), /You have no drafts available/);
  assert.deepEqual((await owner.query("SELECT revision, payload->>'text' AS text FROM drafts")).rows,
    [{ revision: 1, text: 'Unfinished' }]);
  assert.equal((await owner.query('SELECT revision FROM entries')).rows[0].revision, 1);
});

test('an Entry Owner with View needs a fresh matching Edit Site Grant to publish', async () => {
  const cookie = await signIn();
  await owner.query(`UPDATE collections SET registered_level=1, require_site_grant=true WHERE legacy_sgn=42;
    UPDATE entries SET owner_id=(SELECT id FROM principals)`);
  const submit = async text => post(edit, cookie, { ...await form(edit, cookie), action: 'publish', sign, text });
  provider.response.profile.site_grants = [appointment];
  await get('/en/', cookie);
  for (const grants of [[], [{ ...appointment, role: 'add' }], [{ ...appointment, region: 'BR-RJ' }]]) {
    provider.response.profile.site_grants = grants;
    assert.equal((await submit('Private draft')).status, 403);
    assert.doesNotMatch(await readPage(entry), /Private draft/);
    assert.match(await (await get(edit, cookie)).text(), /Private draft/);
  }
  provider.response.profile.site_grants = [appointment];
  provider.response.onUserInfo = () => owner.query('UPDATE collections SET policy_revision=policy_revision+1 WHERE legacy_sgn=42');
  assert.equal((await submit('Stale policy')).status, 409);
  assert.match(await readPage(edit, cookie), /Stale policy/);
  delete provider.response.onUserInfo;
  assert.equal(location(await submit('Approved')), entry);
  assert.match(await (await get(entry)).text(), /Approved/);
  assert.deepEqual((await owner.query('SELECT revision FROM entry_revisions')).rows, [{ revision: 2 }]);
});

test('a missing Edit Site Grant denies publication before waiting on the owned Entry', async () => {
  const cookie = await signIn();
  await owner.query(`UPDATE collections SET registered_level=1, require_site_grant=true WHERE legacy_sgn=42;
    UPDATE entries SET owner_id=(SELECT id FROM principals)`);
  const data = { ...await form(edit, cookie), action: 'publish', sign, text: 'Held privately' };
  const timeout = Promise.withResolvers();
  provider.response.onUserInfo = async () => {
    await owner.query('BEGIN; SELECT id FROM entries FOR UPDATE');
    setTimeout(timeout.resolve, 2000).unref();
  };
  const pending = post(edit, cookie, data);
  try {
    const response = await Promise.race([pending, timeout.promise]);
    assert.equal(response?.status, 403);
  } finally {
    await owner.query('ROLLBACK');
    await pending;
    delete provider.response.onUserInfo;
  }
  assert.match(await readPage(edit, cookie), /Held privately/);
  assert.doesNotMatch(await readPage(entry), /Held privately/);
});

for (const action of ['autosave', 'publish']) {
  test('ownership lost while waiting for the Entry lock blocks ' + action, async () => {
    const cookie = await signIn();
    await owner.query(`UPDATE collections SET registered_level=1, require_site_grant=true WHERE legacy_sgn=42;
      UPDATE entries SET owner_id=(SELECT id FROM principals)`);
    provider.response.profile.site_grants = [appointment];
    const fields = { ...await form(edit, cookie), action, sign, text: 'Waiting draft' };
    const lock = async () => {
      await owner.query('BEGIN');
      await owner.query('UPDATE entries SET owner_id=NULL');
    };
    // Publish saves first. Take the lock only when its separate UserInfo check begins.
    if (action === 'publish') provider.response.onUserInfo = lock;
    else await lock();
    const pending = post(edit, cookie, fields);
    try {
      await waitForBlockedWriter();
    } finally {
      await owner.query('COMMIT');
      delete provider.response.onUserInfo;
    }
    const denied = await pending;
    assert.equal(denied.status, 403);
    assert.doesNotMatch(await denied.text(), /Waiting draft|Flower/);
    assert.match(await readPage('/en/drafts', cookie), /You have no drafts available/);
    assert.match(await readPage(collection + '?list=mine', cookie), /None of your Entries/);
    assert.deepEqual((await owner.query('SELECT revision, text FROM entries')).rows, [{ revision: 1, text: 'A sample passage' }]);
    assert.deepEqual((await owner.query("SELECT revision, payload->>'text' AS text FROM drafts")).rows,
      action === 'publish' ? [{ revision: 1, text: 'Waiting draft' }] : []);
    assert.equal((await owner.query('SELECT FROM audit_events')).rowCount, 0);
  });
}

for (const javaScriptEnabled of [false, true]) {
  test('localized Mine and View-only owner edits with JavaScript ' + javaScriptEnabled, async t => {
    const page = await browserPage(t, javaScriptEnabled, { width: 390, height: 844 });
    const term = 'Magnolia'.repeat(20);
    await owner.query(`UPDATE collections SET registered_level=1 WHERE legacy_sgn=42;
      UPDATE entries SET owner_id=(SELECT id FROM principals)`);
    await owner.query('UPDATE terms SET term=$1 WHERE ordinal=1', [term]);
    const fits = async () => assert.ok(await page.evaluate(async () => {
      await document.fonts.ready;
      return document.documentElement.scrollWidth <= innerWidth;
    }));
    const link = name => page.getByRole('link', { name, exact: true });
    for (const [locale, mine, editLabel, save, saved, publish, invalid] of [
      ['en', 'Mine', 'Edit Entry', 'Save draft', 'Draft saved', 'Publish', 'Invalid SignWriting'],
      ['pt-BR', 'Minhas', 'Editar entrada', 'Salvar rascunho', 'Rascunho salvo', 'Publicar', 'SignWriting inválido'],
      ['ar', 'مداخلي', 'تعديل المدخل', 'حفظ المسودة', 'حُفظت المسودة', 'نشر', 'غير صالحة'],
    ]) {
      const root = origin + collection.replace('/en/', '/' + locale + '/');
      for (const [width, height] of [[390, 844], [768, 1024], [1440, 900]]) {
        await page.setViewportSize({ width, height });
        await page.goto(root);
        assert.equal(await page.evaluate(() => document.dir), locale === 'ar' ? 'rtl' : 'ltr');
        await link(mine).focus();
        assert.ok(await link(mine).evaluate(el => document.activeElement === el && el.offsetHeight >= 44));
        await enterAndNavigate(link(mine));
        assert.equal(await link(mine).getAttribute('aria-current'), 'page');
        await fits();
        const card = page.getByRole('link', { name: /Magnolia/ });
        await tapAndNavigate(card);
        await link(editLabel).waitFor();
        await fits();
        await page.goBack();
        assert.equal(page.url(), root + '?list=mine');
        await enterAndNavigate(card);
        await enterAndNavigate(link(editLabel));
        const field = page.locator('[name=sign]');
        await field.fill('unfinished');
        const submit = name => enterAndNavigate(page.getByRole('button', { name, exact: true }));
        await submit(publish);
        assert.ok(await page.getByRole('alert').filter({ hasText: invalid }).isVisible());
        assert.ok(await field.evaluate(el => document.activeElement === el));
        await fits();
        await field.fill(sign);
        const note = locale + '-' + width;
        await page.locator('[name=detail]').fill(note);
        await submit(save);
        assert.equal(await page.getByRole('status').innerText(), saved);
        await submit(publish);
        await page.getByText(note, { exact: true }).waitFor();
        await fits();
      }
    }
  });
}

const reassign = entry + '/reassign';

async function assignmentFixture(level = 4) {
  const subjects = [randomUUID(), randomUUID(), randomUUID()];
  const previous = await signIn(subjects[0]);
  const recipient = await signIn(subjects[1]);
  const manager = await signIn(subjects[2]);
  const { rows } = await owner.query('SELECT id,subject FROM principals');
  const [first, second, third] = subjects.map(subject => rows.find(row => row.subject === subject).id);
  const ids = { previous: first, recipient: second, manager: third };
  await owner.query('UPDATE collections SET registered_level=1 WHERE legacy_sgn=42');
  await owner.query('UPDATE entries SET owner_id=$1', [ids.previous]);
  await owner.query(`INSERT INTO collection_grants(collection_id,principal_id,level,grantor_id,origin)
    SELECT collection_id,$1,$2,$1,'manual' FROM entries`, [ids.manager, level]);
  return { previous, recipient, manager, ids };
}

test('reassignment requires Manage and recent sign-in before showing the current Entry Owner', async () => {
  const { previous, manager, ids } = await assignmentFixture();
  assert.match(await readPage(entry, manager), /Reassign Entry/);
  assert.doesNotMatch(await readPage(entry, previous), /Reassign Entry/);
  const denied = await get(reassign, previous);
  assert.equal(denied.status, 403);
  assert.doesNotMatch(await denied.text(), new RegExp('Flower|' + ids.previous));
  const prompt = await readPage(reassign, manager);
  assert.doesNotMatch(prompt, new RegExp(ids.previous));
  const { csrf } = await form(reassign, manager);
  const step = await post(reassign, manager, { csrf, action: 'confirm' });
  assert.equal(new URL(location(step)).searchParams.get('max_age'), '900');
  assert.equal(location(await finish(step, manager)), reassign);
  const page = await readPage(reassign, manager);
  assert.match(page, /Flower/);
  assert.match(page, /Jardim/);
  assert.match(page, new RegExp(ids.previous));
  assert.match(page, /recipient still needs.*Collection/);
});

async function reviewAssignment(manager, account) {
  const { csrf } = await form(reassign, manager);
  const response = await post(reassign, manager, { csrf, action: 'review', account });
  assert.equal(response.status, 200);
  return assignmentConfirmation(await response.text(), account);
}

async function retryAssignment(response, manager, account, contributor) {
  const html = await response.text();
  assert.doesNotMatch(html, /Confirm reassignment/);
  const value = assignmentFields(html);
  assert.equal(value('account'), account);
  assert.equal(value('action'), 'review');
  const body = { csrf: value('csrf'), action: value('action'), account };
  if (contributor) {
    assert.equal(value('contributor'), contributor);
    body.contributor = contributor;
  }
  const retry = await post(contributor ? contributions : reassign, manager, body);
  assert.equal(retry.status, 200);
  const review = await retry.text();
  if (contributor) assert.match(review, /Entries \(3\)/);
  return assignmentConfirmation(review, account, contributor);
}

test('reassignment moves Mine and View-only editing while preserving credit, grants and the previous owner’s draft', async () => {
  const { previous, recipient, manager, ids } = await assignmentFixture();
  await owner.query('UPDATE partner_sessions SET recent_auth_time=now()');
  const mine = collection + '?list=mine';
  assert.match(await readPage(mine, previous), /Flower/);
  assert.equal((await post(edit, previous, {
    ...await form(edit, previous), action: 'save', sign, text: 'Private draft',
  })).status, 303);
  const obsolete = await form(edit, previous);
  const confirmation = await reviewAssignment(manager, ids.recipient);
  assert.match(await readPage(mine, previous), /Flower/);
  assert.doesNotMatch(await readPage(mine, recipient), /Flower/);
  const response = await post(reassign, manager, confirmation);
  assert.equal(response.status, 303);
  assert.equal(location(response), entry);
  assert.doesNotMatch(await readPage(mine, previous), /Flower/);
  assert.match(await readPage(mine, recipient), /Flower/);
  assert.doesNotMatch(await readPage(entry, previous), /Edit Entry/);
  assert.match(await readPage(entry, recipient), /Edit Entry/);
  assert.doesNotMatch(await readPage(edit, recipient), /Private draft/);
  assert.equal((await post(edit, previous, { ...obsolete, action: 'publish', sign, text: 'Obsolete' })).status, 403);
  assert.deepEqual((await owner.query("SELECT owner_id,payload->>'text' AS text FROM drafts")).rows,
    [{ owner_id: ids.previous, text: 'Private draft' }]);
  assert.deepEqual((await owner.query('SELECT owner_id,revision,original_credit,attribution,text FROM entries')).rows,
    [{ owner_id: ids.recipient, revision: 1, original_credit: 'Demo author', attribution: 'Demo author', text: 'A sample passage' }]);
  assert.deepEqual((await owner.query('SELECT principal_id,level FROM collection_grants')).rows,
    [{ principal_id: ids.manager, level: 4 }]);
  const entry_id = entry.split('/').at(-1);
  assert.deepEqual((await owner.query('SELECT actor_id,collection_id,action,revision,old_policy,new_policy FROM audit_events')).rows,
    [{ actor_id: ids.manager, collection_id: collection.split('/').at(-1), action: 'entry-reassign', revision: 1,
      old_policy: { entry_id, owner_id: ids.previous }, new_policy: { entry_id, owner_id: ids.recipient } }]);
});

test('reassignment binds the recipient, Entry, policy, owner and revision to one explicit manager review', async () => {
  const { manager, ids } = await assignmentFixture(5);
  await owner.query('UPDATE partner_sessions SET recent_auth_time=now()');
  const { rows: [foreign] } = await owner.query(`INSERT INTO principals(issuer,subject)
    SELECT $1,subject FROM principals WHERE id=$2 RETURNING id`, [alternate.issuer, ids.recipient]);
  const { rows: [other] } = await owner.query(`INSERT INTO entries(collection_id,sign,owner_id)
    SELECT collection_id,sign,owner_id FROM entries RETURNING id`);
  const { csrf } = await form(reassign, manager);
  for (const account of [ids.previous, foreign.id, randomUUID(), 'Demo author']) {
    const invalid = await post(reassign, manager, { csrf, account, action: 'review' });
    assert.equal(invalid.status, 422);
    assert.doesNotMatch(await invalid.text(), /Confirm reassignment/);
  }
  const confirmation = await reviewAssignment(manager, ids.recipient);
  assert.equal((await post(reassign, manager, { ...confirmation, review: '' })).status, 422);
  assert.equal((await post(reassign, manager, { ...confirmation, csrf: '' })).status, 403);
  assert.equal((await post(reassign, manager, confirmation, alternate.issuer)).status, 403);
  assert.equal((await post(reassign, manager, { ...confirmation, account: ids.manager })).status, 409);
  assert.equal((await post(collection + '/entries/' + other.id + '/reassign', manager, confirmation)).status, 409);
  const owners = async () => (await owner.query('SELECT owner_id FROM entries')).rows.map(row => row.owner_id);
  assert.deepEqual(await owners(), [ids.previous, ids.previous]);
  for (const [change, expected] of [
    ['UPDATE collections SET policy_revision=policy_revision+1', ids.previous],
    ['UPDATE entries SET revision=revision+1', ids.previous],
    ['UPDATE entries SET owner_id=NULL', null],
  ]) {
    const review = await reviewAssignment(manager, ids.recipient);
    await owner.query(change);
    assert.equal((await post(reassign, manager, review)).status, 409);
    assert.deepEqual(await owners(), [expected, expected]);
  }
  await owner.query('UPDATE entries SET owner_id=$1', [ids.previous]);
  assert.equal((await owner.query('SELECT FROM audit_events')).rowCount, 0);
  const approved = await reviewAssignment(manager, ids.recipient);
  await owner.query("ALTER TABLE audit_events ADD CONSTRAINT fail_assignment CHECK (action <> 'entry-reassign')");
  let failure;
  try {
    failure = await post(reassign, manager, approved);
    assert.equal(failure.status, 503);
  } finally {
    await owner.query('ALTER TABLE audit_events DROP CONSTRAINT fail_assignment');
  }
  assert.equal((await owner.query('SELECT FROM entries WHERE owner_id=$1', [ids.previous])).rowCount, 2);
  assert.equal((await owner.query('SELECT FROM audit_events')).rowCount, 0);
  const retried = await retryAssignment(failure, manager, ids.recipient);
  assert.equal((await post(reassign, manager, retried)).status, 303);
  assert.equal((await post(reassign, manager, approved)).status, 409);
  assert.equal((await post(reassign, manager, await reviewAssignment(manager, ids.previous))).status, 303);
  assert.equal((await post(reassign, manager, approved)).status, 409);
  assert.equal((await owner.query('SELECT FROM entries WHERE owner_id=$1', [ids.previous])).rowCount, 2);
  assert.equal((await owner.query("SELECT FROM audit_events WHERE action='entry-reassign'")).rowCount, 2);
});

test('reassignment rechecks Site Grants and Manage after review and keeps hidden targets private', async () => {
  const { recipient, manager, ids } = await assignmentFixture();
  await owner.query(`UPDATE partner_sessions SET recent_auth_time=now();
    UPDATE collections SET require_site_grant=true, public_level=0,registered_level=0 WHERE legacy_sgn=42`);
  const manage = { ...appointment, role: 'manage' };
  provider.response.profile.site_grants = [manage];
  const confirmation = await reviewAssignment(manager, ids.recipient);
  for (const grants of [[], [appointment], [{ ...manage, region: 'BR-RJ' }]]) {
    provider.response.profile.site_grants = grants;
    const response = await post(reassign, manager, confirmation);
    assert.equal(response.status, 403);
    assert.doesNotMatch(await response.text(), new RegExp('Flower|' + ids.previous + '|' + ids.recipient));
  }
  provider.response.profile.site_grants = [manage];
  await owner.query('BEGIN; SELECT FROM collections FOR UPDATE');
  const pending = post(reassign, manager, confirmation);
  try {
    await waitForBlockedWriter();
    await owner.query('UPDATE collection_grants SET level=1; COMMIT');
  } finally {
    await owner.query('ROLLBACK');
  }
  const revoked = await pending;
  assert.equal(revoked.status, 403);
  assert.doesNotMatch(await revoked.text(), new RegExp('Flower|' + ids.previous + '|' + ids.recipient));
  assert.deepEqual((await owner.query('SELECT owner_id FROM entries')).rows, [{ owner_id: ids.previous }]);
  await owner.query('DELETE FROM collection_grants');
  const hidden = await post(reassign, manager, confirmation);
  assert.equal(hidden.status, 404);
  assert.doesNotMatch(await hidden.text(), new RegExp('Flower|' + ids.previous + '|' + ids.recipient));
  assert.deepEqual((await owner.query('SELECT owner_id FROM entries')).rows, [{ owner_id: ids.previous }]);
  assert.equal((await owner.query('SELECT FROM audit_events')).rowCount, 0);
  await owner.query(`INSERT INTO collection_grants(collection_id,principal_id,level,grantor_id,origin)
    SELECT collection_id,$1,4,$1,'manual' FROM entries`, [ids.manager]);
  const restored = await reviewAssignment(manager, ids.recipient);
  assert.equal((await post(reassign, manager, restored)).status, 303);
  for (const path of [entry, edit, collection + '?list=mine']) {
    const response = await get(path, recipient);
    assert.equal(response.status, 404);
    assert.doesNotMatch(await response.text(), /Flower/);
  }
});

test('reassignment rejects a newer publication committed while confirmation waits on the Entry', async () => {
  const { manager, ids } = await assignmentFixture();
  await owner.query('UPDATE partner_sessions SET recent_auth_time=now()');
  const confirmation = await reviewAssignment(manager, ids.recipient);
  await owner.query('BEGIN; UPDATE entries SET revision=revision+1');
  const pending = post(reassign, manager, confirmation);
  try {
    await waitForBlockedWriter();
    await owner.query('COMMIT');
  } finally {
    await owner.query('ROLLBACK');
  }
  const rejected = await pending;
  assert.equal(rejected.status, 409);
  assert.match(await rejected.clone().text(), /Review the Entry and recipient again/);
  const refreshed = await retryAssignment(rejected, manager, ids.recipient);
  assert.notEqual(refreshed.review, confirmation.review);
  assert.deepEqual((await owner.query('SELECT owner_id,revision FROM entries')).rows, [{ owner_id: ids.previous, revision: 2 }]);
  assert.equal((await owner.query('SELECT FROM audit_events')).rowCount, 0);
});

for (const bulk of [false, true]) for (const javaScriptEnabled of [false, true]) {
  const scope = bulk ? 'contributor' : 'Entry';
  test('localized ' + scope + ' reassignment review, cancellation and confirmation with JavaScript ' + javaScriptEnabled, async t => {
    const page = await browserPage(t, javaScriptEnabled, { width: 390, height: 844 });
    await owner.query(`INSERT INTO collection_grants(collection_id,principal_id,level,grantor_id,origin)
      SELECT collection_id,id,4,id,'manual' FROM principals CROSS JOIN (SELECT collection_id FROM entries) e`);
    const { rows: accounts } = await owner.query(`INSERT INTO principals(issuer,subject)
      VALUES ($1,$2),($1,$3) RETURNING id`, [provider.issuer, randomUUID(), randomUUID()]);
    await owner.query('UPDATE terms SET term=$1 WHERE ordinal=1', ['Magnolia'.repeat(20)]);
    let current = accounts[0].id;
    await owner.query('UPDATE entries SET owner_id=$1', [current]);
    if (bulk) await owner.query(`INSERT INTO entries(collection_id,legacy_sid,sign,owner_id)
      SELECT collection_id,2,sign,owner_id FROM entries`);
    const count = bulk ? 2 : 1;
    const start = bulk ? contributions : reassign;
    await page.goto(origin + start);
    await clickAndNavigate(page.getByRole('button', { name: 'Confirm recent sign-in' }));
    await page.waitForURL(origin + start);
    const link = name => page.getByRole('link', { name, exact: true });
    const button = name => page.getByRole('button', { name, exact: true });
    const fits = async () => assert.ok(await page.evaluate(async () => {
      await document.fonts.ready;
      return document.documentElement.scrollWidth <= innerWidth;
    }));
    let transfers = 0;
    for (const [locale, single, multiple, review, confirm, cancel, invalid, success, completed] of [
      ['en', 'Reassign Entry', 'Reassign contributions', 'Review reassignment', 'Confirm reassignment', 'Cancel', 'Enter a different, existing account ID.', 'Entry reassigned.', 'Entries reassigned · 2'],
      ['pt-BR', 'Reatribuir entrada', 'Reatribuir contribuições', 'Revisar reatribuição', 'Confirmar reatribuição', 'Cancelar', 'Informe o ID de outra conta existente.', 'Entrada reatribuída.', 'Entradas reatribuídas · 2'],
      ['ar', 'نقل ملكية المدخل', 'نقل ملكية المساهمات', 'مراجعة نقل الملكية', 'تأكيد نقل الملكية', 'إلغاء', 'أدخل معرّف حساب آخر موجود.', 'تم نقل ملكية المدخل.', 'عدد المداخل التي نُقلت ملكيتها · 2'],
    ]) {
      const open = bulk ? multiple : single;
      const done = bulk ? completed : success;
      const url = origin + (bulk ? collection : entry).replace('/en/', '/' + locale + '/');
      for (const [width, height] of [[390, 844], [768, 1024], [1440, 900]]) {
        await page.setViewportSize({ width, height });
        await page.goto(url);
        await enterAndNavigate(link(open));
        await page.goBack();
        assert.equal(page.url(), url);
        await link(open).tap();
        await page.waitForURL(url + '/reassign');
        assert.equal(await page.evaluate(() => document.dir), locale === 'ar' ? 'rtl' : 'ltr');
        const input = page.getByRole('textbox');
        const contributor = page.getByRole('combobox');
        if (bulk) {
          await contributor.and(page.locator(':focus')).waitFor();
          await contributor.selectOption(current);
        }
        await input.fill('unknown');
        await enterAndNavigate(button(review));
        assert.equal(await page.getByRole('alert').innerText(), invalid);
        assert.equal(await input.inputValue(), 'unknown');
        await input.and(page.locator(':focus')).waitFor();
        if (bulk) assert.equal(await contributor.inputValue(), current);
        await fits();
        const next = accounts.find(a => a.id !== current).id;
        await input.fill(next);
        await tapAndNavigate(button(review));
        await page.getByRole('heading', { name: review }).and(page.locator(':focus')).waitFor();
        for (const id of [current, next]) assert.ok(await page.getByText(id, { exact: true }).isVisible());
        await fits();
        await enterAndNavigate(link(cancel));
        assert.equal(page.url(), url);
        assert.deepEqual(await ownersByNumber(), Array(count).fill(current));
        assert.equal((await owner.query('SELECT FROM audit_events')).rowCount, transfers * count);
        assert.equal(await page.getByText(done, { exact: true }).count(), 0);
        await enterAndNavigate(link(open));
        if (bulk) await contributor.selectOption(current);
        await input.fill(next);
        await enterAndNavigate(button(review));
        await enterAndNavigate(button(confirm));
        await page.waitForURL(bulk ? url + '/reassign' : url);
        await page.getByRole('status').filter({ hasText: done }).and(page.locator(':focus')).waitFor();
        await fits();
        await page.reload();
        assert.equal(await page.getByText(done, { exact: true }).count(), 0);
        current = next;
        assert.deepEqual(await ownersByNumber(), Array(count).fill(current));
        assert.equal((await owner.query('SELECT FROM audit_events')).rowCount, ++transfers * count);
      }
    }
  });
}

test('reassignment requires fresh sign-in again if recent authentication expires behind an Entry lock', async t => {
  const { manager, ids } = await assignmentFixture();
  await owner.query("UPDATE partner_sessions SET recent_auth_time=now()-interval '14 minutes'");
  const confirmation = await reviewAssignment(manager, ids.recipient);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  await owner.query('BEGIN; SELECT FROM entries FOR UPDATE');
  const pending = post(reassign, manager, confirmation);
  try {
    await waitForBlockedWriter();
    t.mock.timers.tick(65_000);
  } finally {
    await owner.query('ROLLBACK');
  }
  const challenge = await pending;
  assert.equal(challenge.status, 303);
  assert.equal(new URL(location(challenge)).searchParams.get('max_age'), '900');
  assert.deepEqual((await owner.query('SELECT owner_id FROM entries')).rows, [{ owner_id: ids.previous }]);
  assert.equal((await owner.query('SELECT FROM audit_events')).rowCount, 0);
});

test('reassignment away and back invalidates the old owner form but keeps the submitted copy recoverable', async () => {
  const { previous, manager, ids } = await assignmentFixture();
  await owner.query('UPDATE partner_sessions SET recent_auth_time=now()');
  const oldForm = await form(edit, previous);
  for (const account of [ids.recipient, ids.previous]) {
    const reviewed = await reviewAssignment(manager, account);
    assert.equal((await post(reassign, manager, reviewed)).status, 303);
  }
  const stale = await post(edit, previous, { ...oldForm, action: 'publish', sign, text: 'Previous tenure' });
  assert.equal(stale.status, 409);
  assert.match(await readPage(edit, previous), /Previous tenure/);
  assert.deepEqual((await owner.query('SELECT owner_id,revision,text FROM entries')).rows,
    [{ owner_id: ids.previous, revision: 1, text: 'A sample passage' }]);
  assert.equal((await owner.query("SELECT FROM audit_events WHERE action='entry-edit'")).rowCount, 0);
});

const contributions = collection + '/reassign';

test('contributor reassignment is offered only to managers and requires recent sign-in before listing owners', async () => {
  const { previous, manager, ids } = await assignmentFixture();
  assert.ok((await readPage(collection, manager)).includes('Reassign contributions'));
  assert.doesNotMatch(await readPage(collection, previous), /Reassign contributions/);
  const denied = await get(contributions, previous);
  assert.equal(denied.status, 403);
  assert.doesNotMatch(await denied.text(), new RegExp(ids.previous));
  assert.doesNotMatch(await readPage(contributions, manager), new RegExp(ids.previous));
  const { csrf } = await form(contributions, manager);
  const step = await post(contributions, manager, { csrf, action: 'confirm' });
  assert.equal(new URL(location(step)).searchParams.get('max_age'), '900');
  assert.equal(location(await finish(step, manager)), contributions);
  const page = await readPage(contributions, manager);
  assert.match(page, /Jardim/);
  assert.match(page, new RegExp(ids.previous));
  assert.doesNotMatch(page, new RegExp(ids.manager));
});

async function contributionFixture() {
  const people = await assignmentFixture();
  const { ids } = people;
  await owner.query('UPDATE partner_sessions SET recent_auth_time=now()');
  await owner.query(`WITH added AS (
    INSERT INTO entries(collection_id,legacy_sid,sign,owner_id,deleted_at,attribution)
    SELECT id,sid,$1,CASE WHEN sid=4 THEN $3::uuid ELSE $2::uuid END,
      CASE WHEN sid=3 THEN now() END,'Original artist'
    FROM collections CROSS JOIN generate_series(2,5) sid WHERE legacy_sgn=CASE WHEN sid=5 THEN 43 ELSE 42 END
    RETURNING id,legacy_sid)
    INSERT INTO terms(entry_id,ordinal,term,language)
    SELECT id,1,(ARRAY['Iris','Removed','Already moved','Outside'])[legacy_sid-1],'en' FROM added`,
  [sign, ids.previous, ids.manager]);
  return people;
}

async function reviewContributions({ manager, ids }) {
  const { csrf } = await form(contributions, manager);
  const response = await post(contributions, manager, {
    csrf, action: 'review', account: ids.recipient, contributor: ids.previous,
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  const html = await response.text();
  for (const value of ['Jardim', 'Entries (2)', 'Flower', 'Iris', ids.previous, ids.recipient]) {
    assert.ok(html.includes(value), value);
  }
  assert.doesNotMatch(html, /Removed|Already moved|Outside/);
  return assignmentConfirmation(html, ids.recipient, ids.previous);
}

async function ownersByNumber() {
  return (await owner.query('SELECT owner_id FROM entries ORDER BY legacy_sid')).rows.map(row => row.owner_id);
}

test('contributor reassignment moves exactly the reviewed Entries and Mine once, with private feedback and individual audits', async () => {
  const people = await contributionFixture();
  const { previous, manager, ids, recipient } = people;
  const confirmation = await reviewContributions(people);
  const mine = collection + '?list=mine';
  assert.match(await readPage(mine, previous), /Iris/);
  assert.doesNotMatch(await readPage(mine, recipient), /Iris|Flower/);
  const response = await post(contributions, manager, confirmation);
  assert.equal(response.status, 303);
  assert.equal(location(response), contributions);
  const marker = response.headers.get('set-cookie').split(';')[0];
  assert.doesNotMatch(await readPage(contributions, manager), /Entries reassigned/);
  assert.match(await readPage(contributions, manager + '; ' + marker), /Entries reassigned · 2/);
  assert.equal((await post(contributions, manager, confirmation)).status, 409);
  assert.doesNotMatch(await readPage(mine, previous), /Iris|Flower/);
  const moved = await readPage(mine, recipient);
  assert.match(moved, /Iris/);
  assert.match(moved, /Flower/);
  assert.deepEqual(await ownersByNumber(), [ids.recipient, ids.recipient, ids.previous, ids.manager, ids.previous]);
  const { rows } = await owner.query('SELECT id,attribution,revision FROM entries WHERE legacy_sid IN (1,2) ORDER BY legacy_sid');
  assert.deepEqual(rows.map(row => [row.attribution, row.revision]), [['Demo author', 1], ['Original artist', 1]]);
  assert.deepEqual((await owner.query('SELECT principal_id,level FROM collection_grants')).rows,
    [{ principal_id: ids.manager, level: 4 }]);
  assert.deepEqual((await owner.query('SELECT actor_id,collection_id,action,revision,old_policy,new_policy FROM audit_events ORDER BY old_policy->>\'entry_id\'')).rows,
    rows.map(({ id }) => id).sort().map(entry_id => ({
      actor_id: ids.manager, collection_id: collection.split('/').at(-1), action: 'entry-reassign', revision: 1,
      old_policy: { entry_id, owner_id: ids.previous }, new_policy: { entry_id, owner_id: ids.recipient },
    })));
});

test('contributor reassignment requires new review and explicit confirmation after a sign-in challenge', async () => {
  const people = await contributionFixture();
  const { manager, ids } = people;
  await owner.query("UPDATE partner_sessions SET recent_auth_time=now()-interval '5 minutes'");
  const stale = await reviewContributions(people);
  await owner.query("UPDATE partner_sessions SET recent_auth_time=now()-interval '16 minutes'");
  const step = await post(contributions, manager, stale);
  assert.equal(new URL(location(step)).searchParams.get('max_age'), '900');
  assert.equal(location(await finish(step, manager)), contributions);
  assert.doesNotMatch(await readPage(contributions, manager), /Confirm reassignment/);
  assert.equal((await post(contributions, manager, stale)).status, 409);
  const fresh = await reviewContributions(people);
  assert.deepEqual(await ownersByNumber(), [ids.previous, ids.previous, ids.previous, ids.manager, ids.previous]);
  assert.equal((await owner.query('SELECT FROM audit_events')).rowCount, 0);
  assert.equal((await post(contributions, manager, fresh)).status, 303);
});

test('contributor reassignment stops for a changed set, publication, ownership version, policy or recipient', async () => {
  const people = await contributionFixture();
  const { manager, ids } = people;
  const confirmation = await reviewContributions(people);
  const reject = async body => {
    const before = await ownersByNumber();
    const response = await post(contributions, manager, body);
    assert.equal(response.status, 409);
    const html = await response.clone().text();
    assert.ok(html.includes('Review the contributor, Entries and recipient again.'));
    assert.doesNotMatch(html, /Confirm reassignment|Iris|Flower/);
    assert.deepEqual(await ownersByNumber(), before);
    assert.equal((await owner.query('SELECT FROM audit_events')).rowCount, 0);
    return response;
  };
  await reject({ ...confirmation, account: ids.manager });
  await reject({ ...confirmation, contributor: ids.manager });
  await owner.query('UPDATE entries SET owner_id=$1 WHERE legacy_sid=4', [ids.previous]);
  const changed = await reject(confirmation);
  const three = await retryAssignment(changed, manager, ids.recipient, ids.previous);
  await owner.query('UPDATE entries SET owner_id=$1 WHERE legacy_sid=4', [ids.manager]);
  await reject(three);
  await owner.query('UPDATE entries SET owner_id=$1 WHERE legacy_sid=2', [ids.manager]);
  await owner.query('UPDATE entries SET owner_id=$1 WHERE legacy_sid=2', [ids.previous]);
  await reject(confirmation);
  for (const change of [
    'UPDATE entries SET revision=revision+1 WHERE legacy_sid=2',
    'UPDATE collections SET policy_revision=policy_revision+1 WHERE legacy_sgn=42',
    'UPDATE entries SET deleted_at=now() WHERE legacy_sid=1',
  ]) {
    const stale = await reviewContributions(people);
    await owner.query(change);
    await reject(stale);
  }
});

test('contributor reassignment rolls back all ownership and audit changes on a failed audit', async () => {
  const people = await contributionFixture();
  const { manager, ids, recipient, previous } = people;
  const confirmation = await reviewContributions(people);
  const versions = async () => (await owner.query('SELECT owner_id,owner_revision FROM entries ORDER BY legacy_sid')).rows;
  const before = await versions();
  await owner.query(`ALTER TABLE audit_events ADD CONSTRAINT fail_flower
    CHECK (action <> 'entry-reassign' OR new_policy->>'entry_id' <> '10000000-0000-4000-8000-000000000001')`);
  try {
    const failure = await post(contributions, manager, confirmation);
    assert.equal(failure.status, 503);
    assert.doesNotMatch(await failure.text(), /Entries reassigned|Confirm reassignment/);
  } finally {
    await owner.query('ALTER TABLE audit_events DROP CONSTRAINT fail_flower');
  }
  assert.deepEqual(await versions(), before);
  assert.equal((await owner.query('SELECT FROM audit_events')).rowCount, 0);
  const mine = collection + '?list=mine';
  assert.match(await readPage(mine, previous), /Flower/);
  assert.doesNotMatch(await readPage(mine, recipient), /Flower|Iris/);
  const fresh = await reviewContributions(people);
  const duplicate = await Promise.all([post(contributions, manager, fresh), post(contributions, manager, fresh)]);
  assert.deepEqual(duplicate.map(response => response.status).sort(), [303, 409]);
  assert.deepEqual(await ownersByNumber(), [ids.recipient, ids.recipient, ids.previous, ids.manager, ids.previous]);
  assert.equal((await owner.query('SELECT FROM audit_events')).rowCount, 2);
});

test('contributor reassignment rechecks Manage, Site Grants and session revocation while waiting on an Entry', async () => {
  const people = await contributionFixture();
  const { manager, ids } = people;
  await owner.query('UPDATE collections SET require_site_grant=true WHERE legacy_sgn=42');
  const manage = { ...appointment, role: 'manage' };
  provider.response.profile.site_grants = [manage];
  const confirmation = await reviewContributions(people);
  const denied = async (response, status) => {
    assert.equal(response.status, status);
    assert.doesNotMatch(await response.text(), new RegExp('Flower|Iris|' + ids.previous + '|' + ids.recipient));
    assert.deepEqual(await ownersByNumber(), [ids.previous, ids.previous, ids.previous, ids.manager, ids.previous]);
    assert.equal((await owner.query('SELECT FROM audit_events')).rowCount, 0);
  };
  await denied(await post(contributions, manager, confirmation, alternate.issuer), 403);
  await denied(await post(contributions, manager, { ...confirmation, csrf: 'expired' }), 403);
  provider.response.profile.site_grants = [appointment];
  await denied(await post(contributions, manager, confirmation), 403);
  provider.response.profile.site_grants = [manage];
  await owner.query('UPDATE collection_grants SET level=1');
  await denied(await post(contributions, manager, confirmation), 403);
  await owner.query('UPDATE collection_grants SET level=4');
  await owner.query('BEGIN; SELECT FROM entries WHERE legacy_sid=2 FOR UPDATE');
  const pending = post(contributions, manager, confirmation);
  try {
    await waitForBlockedWriter();
    await owner.query(`UPDATE partner_session_status SET closing_at=clock_timestamp()
      WHERE session_id IN (SELECT id FROM partner_sessions WHERE principal_id=$1)`, [ids.manager]);
    await owner.query('COMMIT');
  } finally {
    await owner.query('ROLLBACK');
  }
  await denied(await pending, 401);
});

test('contributor reassignment clears a vanished choice and keeps the recipient for a new review', async () => {
  const people = await contributionFixture();
  const { manager, ids } = people;
  const confirmation = await reviewContributions(people);
  await owner.query('UPDATE entries SET owner_id=$1 WHERE legacy_sid IN (1,2)', [ids.manager]);
  const response = await post(contributions, manager, confirmation);
  assert.equal(response.status, 409);
  const html = await response.text();
  assert.ok(html.includes('Choose a contributor'));
  assert.ok(html.includes(ids.manager));
  assert.ok(html.includes(ids.recipient));
  assert.doesNotMatch(html, new RegExp('Confirm reassignment|' + ids.previous));
  assert.equal((await owner.query('SELECT FROM audit_events')).rowCount, 0);
  assert.deepEqual(await ownersByNumber(), [ids.manager, ids.manager, ids.previous, ids.manager, ids.previous]);
  const retry = await post(contributions, manager, {
    csrf: confirmation.csrf, action: 'review', contributor: ids.manager, account: ids.recipient,
  });
  assert.equal(retry.status, 200);
  assert.match(await retry.text(), /Entries \(3\)/);
});

test('contributor reassignment survives background credential rotation but requires new review after OIDC continuation', async () => {
  serve(provider, { OIDC_ALLOW_RENEWAL: 'true', PARTNER_TOKEN_KEY: randomBytes(32).toString('base64url') });
  provider.response.renew = true;
  const people = await contributionFixture();
  const { manager, ids } = people;
  provider.response.renew = false;
  const stale = await reviewContributions(people);
  provider.response.invalidToken = true;
  const challenge = await post(contributions, manager, stale);
  assert.equal(new URL(location(challenge)).searchParams.get('prompt'), 'none');
  provider.response.invalidToken = false;
  const returned = await finish(challenge, manager);
  assert.equal(location(returned), contributions + '?continued=1');
  assert.doesNotMatch(await readPage(location(returned), manager), /Confirm reassignment/);
  assert.equal((await post(contributions, manager, stale)).status, 409);
  assert.deepEqual(await ownersByNumber(), [ids.previous, ids.previous, ids.previous, ids.manager, ids.previous]);
  assert.equal((await owner.query('SELECT FROM audit_events')).rowCount, 0);

  const fresh = await reviewContributions(people);
  const exchanges = provider.exchanges.length;
  await owner.query("UPDATE partner_sessions SET access_expires_at=now()-interval '1 second' WHERE principal_id=$1", [ids.manager]);
  const confirmed = await post(contributions, manager, fresh);
  assert.equal(provider.exchanges.length, exchanges + 1);
  assert.equal(confirmed.status, 303);
  assert.deepEqual(await ownersByNumber(), [ids.recipient, ids.recipient, ids.previous, ids.manager, ids.previous]);
  assert.equal((await owner.query('SELECT FROM audit_events')).rowCount, 2);
});
