import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { before, beforeEach, test } from 'node:test';
import express from 'express';
import { Client, Pool } from 'pg';
import { chromium } from 'playwright';
import { createApp } from '../dist/app.js';
import { grantWebAccess, httpsFixture, login } from '../support/login.js';
import { startDatabase } from '../support/service.js';

const source = '00000000-0000-4000-8000-000000000001';
const destination = '00000000-0000-4000-8000-000000000002';
const collection = '/en/collections/' + destination;
const create = collection + '/entries/new';
const settings = '/en/collections/' + source + '/admin';
const flower = '10000000-0000-4000-8000-000000000001';
const other = '10000000-0000-4000-8000-000000000002';
const phrase = '10000000-0000-4000-8000-000000000003';
const signs = {
  [flower]: 'AS10011L520x520S10000490x490',
  [other]: 'R520x520S10011490x490',
  [phrase]: 'M520x520S10000490x490',
};
let origin, owner, browser;

before(async t => {
  let db;
  t.after(() => db?.end());
  t.after(() => owner?.end());
  const { ownerUrl, webUrl } = await startDatabase(t);
  execFileSync(process.execPath, ['dist/migrate.js'], { env: { DATABASE_URL: ownerUrl } });
  owner = new Client({ connectionString: ownerUrl });
  await owner.connect();
  await grantWebAccess(owner);
  db = new Pool({ connectionString: webUrl });
  const listen = await httpsFixture(t);
  const provider = await login(listen, '127.0.0.2');
  provider.response.profile = { locale: 'en', site_grants: [] };
  const app = express();
  origin = await listen('127.0.0.1', app);
  app.use(createApp(db, {
    SIGNPUDDLE_ORIGIN: origin, OIDC_ISSUER: provider.issuer, OIDC_SITE: 'synthetic.test',
    OIDC_CLIENT_ID: 'synthetic', OIDC_CLIENT_SECRET: 'synthetic-secret',
  }));
  browser = await chromium.launch();
  t.after(() => browser.close());
});

beforeEach(async () => {
  await owner.query('TRUNCATE collections, principals CASCADE');
  await owner.query(await readFile('db/demo.sql', 'utf8'));
  await owner.query('UPDATE collections SET registered_level=2 WHERE id=$1', [destination]);
  await owner.query('INSERT INTO entries (collection_id,id,sign) VALUES ($1,$2,$3),($1,$4,$5)',
    [source, other, signs[other], phrase, signs[phrase]]);
  await owner.query(`INSERT INTO terms (entry_id,ordinal,term) VALUES
    ($1,1,'Flower'), ($2,1,'Flower   café')`, [other, phrase]);
  // Alphabet preference deliberately reverses the homonym order.
  await owner.query(`INSERT INTO alphabet_mappings (collection_id,character_key,ordinal,entry_id)
    VALUES ($1,'a',1,$2), ($1,'a',2,$3), ($1,'b',1,$4)`, [source, other, flower, phrase]);
});

async function browserPage(t, javaScriptEnabled, signedIn = true) {
  const page = await browser.newPage({ ignoreHTTPSErrors: true, javaScriptEnabled });
  t.after(() => page.close());
  page.setDefaultTimeout(5000);
  await page.goto(origin + collection);
  if (signedIn) await page.getByRole('link', { name: 'Sign in' }).click();
  return page;
}

const button = (page, name) => page.getByRole('button', { name, exact: true });
const append = page => button(page, 'Append to new Entry in SignText');
const options = select => select.locator('option').evaluateAll(items => items.map(item => item.value));
const preview = page => page.locator('.translation img').evaluateAll(images => images.map(img => img.alt));

// Keep each sign's position visible when checking the surrounding whitespace.
const layout = page => page.locator('.translation').evaluate(element =>
  Array.from(element.childNodes, node => node.nodeName === 'A' ? '■' : node.textContent).join(''));

async function review(page, tool, text) {
  await page.getByRole('link', { name: tool, exact: true }).click();
  if (tool === 'Fingerspeller') await page.locator('[name=alphabet]').selectOption(source);
  await page.locator('[name=text]').fill(text);
  await button(page, tool).click();
}

async function submitStatus(page, submit) {
  const response = page.waitForResponse(r => r.request().isNavigationRequest() && r.request().method() === 'POST');
  await submit.click();
  return (await response).status();
}

async function assertUnpublished() {
  assert.equal((await owner.query('SELECT id FROM entries WHERE collection_id=$1', [destination])).rowCount, 0);
}

for (const javaScriptEnabled of [false, true]) {
  const mode = javaScriptEnabled ? 'with JS' : 'without JS';

  test(mode + ' Translate matches the longest normalized phrase and keeps a later homonym when spelling an unknown word', async t => {
    const page = await browserPage(t, javaScriptEnabled);
    const text = 'FLOWER \t cafe\u0301  Ab   flower';
    await review(page, 'Translate', text);
    assert.deepEqual(await preview(page), ['FLOWER cafe\u0301 · ' + signs[phrase], 'flower · ' + signs[flower]]);
    assert.equal(await page.locator('.translation mark').innerText(), 'Ab');
    assert.match(await page.getByRole('alert').innerText(), /Ab · Unresolved word/);
    assert.equal(await append(page).count(), 0);
    const homonym = page.locator('section select').last();
    assert.deepEqual(await options(homonym), [flower, other]);
    await homonym.selectOption(other);
    await page.locator('[name=alphabet]').selectOption(source);
    await button(page, 'Translate').click();
    assert.equal(await page.locator('[name=text]').inputValue(), text);
    assert.equal(await layout(page), '■  ■■   ■');
    assert.equal(await page.getByRole('alert').count(), 0);
    assert.equal(await homonym.inputValue(), other);
    assert.deepEqual(await preview(page), [
      'FLOWER cafe\u0301 · ' + signs[phrase], 'A · ' + signs[other],
      'b · ' + signs[phrase], 'flower · ' + signs[other],
    ]);
    await append(page).click();
    assert.equal(page.url(), origin + create);
    const passage = page.locator('[name=signtext]');
    const expected = [phrase, other, phrase, other].map(id => signs[id]).join(' ');
    assert.equal(await passage.inputValue(), expected);
    await assertUnpublished();
    const edited = expected + ' S38700463x496';
    await passage.fill(edited);
    await button(page, 'Save draft').click();
    await page.goto(origin + create);
    assert.equal(await passage.inputValue(), edited);
    await assertUnpublished();
  });

  test(mode + ' anonymous Fingerspeller preserves spacing, flags unmapped characters and previews chosen variants in SignText', async t => {
    const page = await browserPage(t, javaScriptEnabled, false);
    await review(page, 'Fingerspeller', '  aB   A! ');
    assert.equal(await layout(page), '  ■■   ■! ');
    assert.match(await page.getByRole('alert').innerText(), /! · Unmapped character/);
    assert.equal(await button(page, 'Open in SignText').count(), 0);
    const first = page.locator('section select').first();
    assert.deepEqual(await options(first), [other, flower]);
    assert.equal(await first.inputValue(), other);
    await first.selectOption(flower);
    await page.locator('[name=text]').fill('  aB   A ');
    await button(page, 'Fingerspeller').click();
    assert.equal(await page.locator('[name=text]').inputValue(), '  aB   A ');
    assert.deepEqual(await preview(page), ['a · ' + signs[flower], 'B · ' + signs[phrase], 'A · ' + signs[other]]);
    assert.equal(await append(page).count(), 0);
    assert.equal(page.url(), origin + collection + '/tools/fingerspell');
    assert.equal(await page.locator('.translation a').first().getAttribute('href'),
      '/en/collections/' + source + '/entries/' + flower);
    await button(page, 'Open in SignText').click();
    const expected = [signs[flower], signs[phrase], signs[other]].join(' ');
    assert.equal(await page.locator('output').innerText(), expected);
    assert.equal(await page.locator('textarea[name=value]').inputValue(), expected);
    const editor = collection + '/tools/signtext';
    assert.equal(await page.locator('[hreflang=ar]').getAttribute('href'), editor.replace('/en/', '/ar/'));
    assert.equal(await page.locator('a[href^="/auth/sign-in"]').getAttribute('href'),
      '/auth/sign-in?returnTo=' + encodeURIComponent(editor));
    await button(page, 'Preview').click();
    assert.equal(page.url(), origin + editor);
    assert.equal(await page.locator('output').innerText(), expected);
  });

  test(mode + ' ColumnMaker prints a private SignText preview without replacing the saved draft', async t => {
    const page = await browserPage(t, javaScriptEnabled);
    await page.goto(origin + create);
    await page.locator('[name=signtext]').fill(signs[phrase]);
    await button(page, 'Save draft').click();
    const drafts = async () => (await owner.query('SELECT revision, payload FROM drafts')).rows;
    const saved = await drafts();
    assert.equal(saved.length, 1);
    await page.goto(origin + collection + '/tools/signtext');
    await page.locator('textarea[name=value]').fill(signs[other]);
    await button(page, 'Preview').click();
    await button(page, 'ColumnMaker').click();
    assert.equal(page.url(), origin + collection + '/tools/columnmaker');
    assert.equal(await page.locator('textarea').inputValue(), signs[other]);
    await button(page, 'Print view').click();
    assert.ok((await page.getByRole('img').getAttribute('alt')).includes(signs[other]));
    assert.deepEqual(await drafts(), saved);
    await assertUnpublished();
  });

  test(mode + ' Fingerspeller appends the chosen variant to an existing draft without publishing', async t => {
    const page = await browserPage(t, javaScriptEnabled);
    await page.goto(origin + create);
    const passage = page.locator('[name=signtext]');
    const stale = await passage.evaluate(input => Object.fromEntries(new FormData(input.form)));
    await page.reload();
    await passage.fill(signs[phrase]);
    await button(page, 'Save draft').click();
    const competing = await page.request.post(origin + create, {
      headers: { origin }, form: { ...stale, action: 'save', signtext: signs[other] },
    });
    assert.equal(competing.status(), 409);
    async function appendVariant() {
      await page.goto(origin + collection);
      await review(page, 'Fingerspeller', 'a a');
      await page.locator('section select').last().selectOption(flower);
      await append(page).click();
    }
    await appendVariant();
    const expected = [signs[phrase], signs[other], signs[flower]].join(' ');
    assert.equal(await passage.inputValue(), expected);
    const compare = page.getByRole('region', { name: 'Compare drafts' });
    assert.ok(await compare.getByText(signs[phrase], { exact: true }).isVisible());
    assert.ok(await compare.getByText(signs[other], { exact: true }).isVisible());
    assert.equal(await page.getByRole('status').innerText(), 'Unsaved changes');
    await page.getByRole('link', { name: 'Cancel', exact: true }).click();
    await page.goto(origin + create);
    assert.equal(await passage.inputValue(), signs[phrase]);
    assert.deepEqual((await owner.query("SELECT revision, payload->>'signtext' AS passage FROM drafts")).rows,
      [{ revision: 1, passage: signs[phrase] }]);
    await appendVariant();
    await button(page, 'Save draft').click();
    await page.reload();
    assert.equal(await passage.inputValue(), expected);
    await assertUnpublished();
  });

  test(mode + ' transfer rejects a withdrawn homonym instead of substituting the remaining sign', async t => {
    const page = await browserPage(t, javaScriptEnabled);
    await review(page, 'Translate', 'flower');
    await page.locator('section select').selectOption(other);
    await owner.query('UPDATE entries SET deleted_at=now() WHERE id=$1', [other]);
    assert.equal(await submitStatus(page, append(page)), 409);
    await assertUnpublished();
  });

  test(mode + ' an archived alphabet disappears and a pending transfer fails', async t => {
    const page = await browserPage(t, javaScriptEnabled);
    await review(page, 'Fingerspeller', 'A');
    await owner.query('UPDATE collections SET archived_at=now() WHERE id=$1', [source]);
    assert.equal(await submitStatus(page, append(page)), 404);
    await page.goto(origin + collection + '/tools/fingerspell');
    assert.deepEqual(await options(page.locator('[name=alphabet]')), ['']);
    await assertUnpublished();
  });

  test(mode + ' transfer rechecks destination write access even when the alphabet remains readable', async t => {
    const page = await browserPage(t, javaScriptEnabled);
    await review(page, 'Fingerspeller', 'b');
    await owner.query('UPDATE collections SET registered_level=1 WHERE id=$1', [destination]);
    assert.equal(await submitStatus(page, append(page)), 403);
    await page.goto(origin + collection);
    await review(page, 'Fingerspeller', 'b');
    assert.deepEqual(await preview(page), ['b · ' + signs[phrase]]);
    assert.equal(await append(page).count(), 0);
    assert.equal((await owner.query('SELECT id FROM drafts')).rowCount, 0);
    await assertUnpublished();
  });
}

async function adminPage(t) {
  const page = await browserPage(t, false);
  await owner.query(`INSERT INTO collection_grants (collection_id,principal_id,level,grantor_id,origin)
    SELECT $1,id,5,id,'manual' FROM principals`, [source]);
  await page.goto(origin + settings);
  await button(page, 'Confirm recent sign-in').click();
  return page;
}

async function saveMapping(page, character, ids) {
  await page.getByLabel('Character').fill(character);
  await page.locator('[name=entries]').fill(ids.join('\n'));
  return submitStatus(page, button(page, 'Save mapping'));
}

test('a Collection admin creates, replaces and removes normalized alphabet variants in preference order', async t => {
  const page = await adminPage(t);
  const variants = page.locator('dt:has-text("é") + dd a');
  assert.equal(await saveMapping(page, 'E\u0301', [phrase, flower]), 303);
  await page.goto(origin + settings);
  assert.deepEqual(await variants.allTextContents(), [phrase, flower]);
  assert.equal(await saveMapping(page, 'é', [other]), 303);
  await page.goto(origin + settings);
  assert.deepEqual(await variants.allTextContents(), [other]);
  assert.equal(await saveMapping(page, 'É', []), 303);
  await page.goto(origin + settings);
  assert.equal(await variants.count(), 0);
  assert.deepEqual(await page.locator('dt bdi').allTextContents(), ['a', 'b']);
});

test('settings hide withdrawn and signless Entries and reject mapping them again', async t => {
  const page = await adminPage(t);
  const mappings = page.locator('dd a');
  assert.deepEqual(await mappings.allTextContents(), [other, flower, phrase]);
  await owner.query('UPDATE entries SET deleted_at=now() WHERE id=$1', [other]);
  await owner.query('UPDATE entries SET sign=NULL WHERE id=$1', [flower]);
  await page.reload();
  assert.deepEqual(await mappings.allTextContents(), [phrase]);
  for (const id of [other, flower]) {
    assert.equal(await saveMapping(page, 'b', [id]), 422);
    await page.goto(origin + settings);
    assert.deepEqual(await mappings.allTextContents(), [phrase]);
  }
});

test('a manager cannot submit an alphabet form after losing admin access', async t => {
  const page = await adminPage(t);
  await owner.query('UPDATE collection_grants SET level=4 WHERE collection_id=$1', [source]);
  assert.equal(await saveMapping(page, 'a', []), 403);
  await page.goto(origin + settings);
  assert.equal(await button(page, 'Save mapping').count(), 0);
  assert.equal((await owner.query("SELECT 1 FROM alphabet_mappings WHERE character_key='a'")).rowCount, 2);
});

test('private Entry print links and downloads recheck the reader’s grant', async t => {
  const page = await browserPage(t, false);
  await owner.query('UPDATE collections SET public_level=0, registered_level=0 WHERE id=$1', [source]);
  await owner.query(`INSERT INTO collection_grants (collection_id,principal_id,level,grantor_id,origin)
    SELECT $1,id,1,id,'manual' FROM principals`, [source]);
  const tools = origin + '/en/collections/' + source + '/tools/';
  const requests = [
    ['customize', 'svg'], ['customize', 'png'], ['customize', 'print'], ['columnmaker', 'preview'], ['columnmaker', 'print'],
  ];
  const entry = async () => (await owner.query('SELECT revision, signtext FROM entries WHERE id=$1', [flower])).rows[0];
  const original = await entry();
  for (const status of [200, 404]) {
    for (const [tool, action] of requests) {
      const url = tools + tool + '?entry=' + flower;
      const result = await page.request.post(url, { form: { action, value: signs[other] } });
      if (status === 200 && tool === 'columnmaker') assert.ok((await result.text()).includes(original.signtext));
      assert.equal(result.status(), status);
      assert.equal(result.headers()['cache-control'], 'private, no-store');
      if (status === 404) assert.doesNotMatch(await result.text(), /S10000|data:image/);
    }
    assert.deepEqual(await entry(), original);
    await owner.query('DELETE FROM collection_grants WHERE collection_id=$1', [source]);
  }
});

test('only translation tools can transfer a passage into a draft', async t => {
  const page = await browserPage(t, false);
  await review(page, 'Translate', 'Flower');
  const form = await page.locator('form:has([name=tool])').evaluate(form => Object.fromEntries(new FormData(form)));
  for (const tool of ['signtext', 'unknown']) {
    const response = await page.request.post(origin + create, {
      headers: { origin }, form: { ...form, action: 'transfer', tool },
    });
    assert.equal(response.status(), 422);
  }
});

test('missing and unsuitable display sources stay unavailable', async t => {
  const page = await browserPage(t, false);
  const tools = origin + '/en/collections/' + source + '/tools/';
  for (const path of ['unknown', 'columnmaker?entry=' + other, 'customize?entry=' + destination,
    'signtext?entry=bad', 'signmaker?entry=' + other + '&entry=' + flower]) {
    const response = await page.request.get(tools + path);
    assert.equal(response.status(), 404, path);
    assert.doesNotMatch(await response.text(), /S10000|data:image/);
  }
});
