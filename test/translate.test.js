import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { before, beforeEach, test } from 'node:test';
import express from 'express';
import { Client, Pool } from 'pg';
import { chromium } from 'playwright';
import { createApp } from '../dist/app.js';
import { grantWebAccess, httpsFixture, login } from '../support/login.js';
import { clickAndNavigate, enterAndNavigate, tapAndNavigate } from '../support/navigation.js';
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
let origin, owner, browser, resetApp;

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
  let service;
  resetApp = () => {
    service = createApp(db, {
      SIGNPUDDLE_ORIGIN: origin, OIDC_ISSUER: provider.issuer, OIDC_SITE: 'synthetic.test',
      OIDC_CLIENT_ID: 'synthetic', OIDC_CLIENT_SECRET: 'synthetic-secret',
    });
  };
  app.use((req, res) => service(req, res));
  browser = await chromium.launch();
  t.after(() => browser.close());
});

beforeEach(async () => {
  await owner.query('TRUNCATE collections, principals CASCADE');
  resetApp();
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

async function browserPage(t, javaScriptEnabled, signedIn = true, viewport) {
  const page = await browser.newPage({ ignoreHTTPSErrors: true, javaScriptEnabled, viewport, hasTouch: viewport?.width < 1000 });
  t.after(() => page.close());
  page.setDefaultTimeout(5000);
  await page.goto(origin + collection);
  if (signedIn) await clickAndNavigate(page.getByRole('link', { name: 'Sign in' }));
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
  await clickAndNavigate(page.getByRole('link', { name: tool, exact: true }));
  if (tool === 'Fingerspeller') await page.locator('[name=alphabet]').selectOption(source);
  await page.locator('[name=text]').fill(text);
  await clickAndNavigate(button(page, tool));
}

async function submitStatus(page, submit) {
  const response = page.waitForResponse(r => r.request().isNavigationRequest() && r.request().method() === 'POST');
  await clickAndNavigate(submit);
  return (await response).status();
}

async function assertUnpublished() {
  assert.equal((await owner.query('SELECT id FROM entries WHERE collection_id=$1', [destination])).rowCount, 0);
}

async function saveDraft(page) {
  await clickAndNavigate(button(page, 'Save draft'));
  assert.equal(await page.getByRole('status').innerText(), 'Draft saved');
}

async function saveOriginal(page, passage = signs[flower]) {
  await page.goto(origin + create);
  await page.locator('[name=terms]').fill('Original terms');
  await page.locator('[name=text]').fill('Private notes');
  await page.locator('[name=signtext]').fill(passage);
  await saveDraft(page);
  await page.goto(origin + collection);
  const saved = await drafts();
  assert.equal(saved.length, 1);
  return saved;
}

const drafts = async () => (await owner.query('SELECT revision, payload FROM drafts')).rows;

async function assertUnsaved(page, saved, javaScriptEnabled) {
  assert.equal(await page.getByRole('status').innerText(), 'Unsaved changes');
  if (javaScriptEnabled) await page.waitForTimeout(1100); // Beyond the writer's autosave delay.
  assert.deepEqual(await drafts(), saved);
  await assertUnpublished();
}

function rejectedHandoff(page, form, saved) {
  const url = page.url();
  return async (changes, status, message, actions = ['signtext', 'transfer']) => {
    for (const action of actions) {
      const response = await page.request.post(action === 'transfer' ? origin + create : url, {
        headers: { origin }, form: { ...form, ...changes, action },
      });
      assert.equal(response.status(), status);
      assert.equal(response.headers()['cache-control'], 'private, no-store');
      const body = await response.text();
      assert.doesNotMatch(body, /Private notes|Original terms|S10000|S10011/);
      if (message) {
        await page.setContent(body);
        assert.match(await page.getByRole(status === 403 ? 'heading' : 'alert').innerText(), message);
      }
      if (status === 404) assert.doesNotMatch(body, /Jardim|flower|10000000-0000/);
      assert.deepEqual(await drafts(), saved);
      await assertUnpublished();
    }
  };
}

test('incomplete, invalid and revoked translation choices cannot reach either destination', async t => {
  const page = await browserPage(t, false);
  const saved = await saveOriginal(page);
  await review(page, 'Translate', 'flower');
  const url = page.url();
  const choice = page.getByRole('combobox', { name: 'flower', exact: true });
  const key = await choice.getAttribute('name');
  const form = await choice.evaluate(el => Object.fromEntries(new FormData(el.form)));
  const denied = rejectedHandoff(page, form, saved);
  const misplaced = await page.request.post(url, { headers: { origin }, form: { ...form, action: 'transfer' } });
  assert.equal(misplaced.status(), 422);
  assert.doesNotMatch(await misplaced.text(), /S10000|S10011/);
  const dictionary = form.dictionary;
  delete form.dictionary;
  await denied({}, 422);
  form.dictionary = dictionary;
  await denied({ text: 'flower missing' }, 409);
  await denied({ [key]: phrase }, 409);
  await denied({ [key]: '' }, 409);
  await owner.query('UPDATE collections SET registered_level=1 WHERE id=$1', [destination]);
  await denied({}, 403, /Access denied/, ['transfer']);
  await page.goto(origin + collection);
  await review(page, 'Translate', 'flower');
  assert.equal(await append(page).count(), 0);
  await owner.query('UPDATE collections SET registered_level=2 WHERE id=$1', [destination]);
  await owner.query('UPDATE collections SET public_level=0, registered_level=0 WHERE id=$1', [source]);
  await denied({}, 404);
  await page.goto(url);
  assert.match(await page.getByRole('status').innerText(), /No dictionary/);
  assert.doesNotMatch(await page.content(), /Jardim|Private garden/);
  await page.goto(origin + create);
  assert.equal(await page.locator('[name=signtext]').inputValue(), signs[flower]);
  assert.equal(await page.locator('[name=text]').inputValue(), 'Private notes');
});

test('both Fingerspeller handoffs recheck choices, mapping order and access without exposing the draft', async t => {
  const page = await browserPage(t, false);
  const saved = await saveOriginal(page);
  await review(page, 'Fingerspeller', 'a  B');
  const first = page.getByRole('combobox', { name: 'a', exact: true });
  await first.selectOption(flower);
  const key = await first.getAttribute('name');
  const form = await first.evaluate(el => Object.fromEntries(new FormData(el.form)));
  const denied = rejectedHandoff(page, form, saved);
  await denied({ alphabet: '' }, 422, /Choose an alphabet/);
  await denied({ [key]: phrase }, 409, /missing or invalid/);
  delete form[key];
  await denied({}, 409, /missing or invalid/);
  form[key] = flower;
  await denied({ text: 'a  B?' }, 409, /text or alphabet has changed/);
  await denied({ text: 'aB' }, 409, /text or alphabet has changed/);
  await owner.query("UPDATE alphabet_mappings SET ordinal=3 WHERE character_key='a' AND entry_id=$1", [other]);
  await denied({}, 409, /text or alphabet has changed/);
  await owner.query("DELETE FROM alphabet_mappings WHERE character_key='a' AND entry_id=$1", [flower]);
  await denied({}, 409, /text or alphabet has changed/);
  await owner.query('UPDATE collections SET public_level=0, registered_level=0 WHERE id=$1', [source]);
  await denied({}, 404, null, ['review', 'signtext', 'transfer']);
  await page.goto(origin + create);
  assert.equal(await page.locator('[name=signtext]').inputValue(), signs[flower]);
  assert.equal(await page.locator('[name=text]').inputValue(), 'Private notes');
});

test('Fingerspeller asks for an alphabet and keeps the text when the selection is missing', async t => {
  const page = await browserPage(t, false, false);
  const response = await page.request.post(origin + collection + '/tools/fingerspell', {
    form: { action: 'review', text: 'a  É', alphabet: '' },
  });
  assert.equal(response.status(), 422);
  const body = await response.text();
  await page.setContent(body);
  assert.equal(await page.getByRole('alert').innerText(), 'Choose an alphabet');
  assert.equal(await page.locator('[name=text]').inputValue(), 'a  É');
  assert.doesNotMatch(body, /Open in SignText|S10000|S10011/);
});

test('Fingerspeller keeps a repeated letter’s variant when correcting a gap across a word break', async t => {
  const page = await browserPage(t, false, false);
  await review(page, 'Fingerspeller', 'a? a');
  await page.getByRole('combobox', { name: 'a', exact: true }).last().selectOption(flower);
  await page.locator('[name=text]').fill('aa');
  await clickAndNavigate(button(page, 'Fingerspeller'));
  await clickAndNavigate(button(page, 'Open in SignText'));
  assert.equal(await page.locator('textarea[name=value]').inputValue(), signs[other] + ' ' + signs[flower]);
});

test('deleting a word keeps the variant on the same letter of the intact word', async t => {
  const page = await browserPage(t, false, false);
  await review(page, 'Fingerspeller', 'a ab');
  await page.getByRole('combobox', { name: 'a', exact: true }).last().selectOption(flower);
  await page.locator('[name=text]').fill('ab');
  await clickAndNavigate(button(page, 'Fingerspeller'));
  await clickAndNavigate(button(page, 'Open in SignText'));
  assert.equal(await page.locator('textarea[name=value]').inputValue(), signs[flower] + ' ' + signs[phrase]);
});

test('reviewing a removed Fingerspeller variant asks for a replacement and keeps the other choices', async t => {
  const page = await browserPage(t, false);
  await review(page, 'Fingerspeller', 'a  a');
  const choices = page.getByRole('combobox', { name: 'a', exact: true });
  await choices.first().selectOption(flower);
  await owner.query("DELETE FROM alphabet_mappings WHERE character_key='a' AND entry_id=$1", [flower]);
  await clickAndNavigate(button(page, 'Fingerspeller'));
  assert.equal(await choices.first().inputValue(), '');
  assert.equal(await choices.last().inputValue(), other);
  assert.match(await page.getByRole('alert').innerText(), /a · .*unavailable/);
  assert.equal(await page.locator('[name=text]').inputValue(), 'a  a');
  assert.equal(await append(page).count(), 0);
  assert.equal(await button(page, 'Open in SignText').count(), 0);
  await page.locator('[name=text]').fill('a'.repeat(65));
  assert.equal(await submitStatus(page, button(page, 'Fingerspeller')), 422);
  await page.locator('[name=text]').fill('a  a');
  await clickAndNavigate(button(page, 'Fingerspeller'));
  assert.equal(await choices.first().inputValue(), '');
  assert.equal(await append(page).count(), 0);
  await choices.first().selectOption(other);
  await clickAndNavigate(button(page, 'Fingerspeller'));
  await clickAndNavigate(button(page, 'Open in SignText'));
  assert.equal(await page.locator('textarea[name=value]').inputValue(), signs[other] + ' ' + signs[other]);
});

test('removing the last mapping from a readable Collection leaves the spelling available to copy', async t => {
  const page = await browserPage(t, false);
  const saved = await saveOriginal(page);
  await review(page, 'Fingerspeller', 'a  B');
  await owner.query('DELETE FROM alphabet_mappings WHERE collection_id=$1', [source]);
  assert.equal(await submitStatus(page, append(page)), 409);
  assert.ok(await page.getByRole('alert').evaluate(el => el === document.activeElement));
  assert.match(await page.getByRole('status').innerText(), /No alphabet/);
  assert.equal(await page.locator('[name=text]').inputValue(), 'a  B');
  assert.doesNotMatch(await page.content(), /Private notes|Original terms|S10000|S10011/);
  assert.deepEqual(await drafts(), saved);
  await assertUnpublished();
});

test('a replacement alphabet supplies its own preferred signs after the original mappings disappear', async t => {
  const page = await browserPage(t, false, false);
  await review(page, 'Fingerspeller', 'a  a');
  await owner.query('DELETE FROM alphabet_mappings WHERE collection_id=$1', [source]);
  await owner.query('INSERT INTO entries (collection_id,sign) VALUES ($1,$2)', [destination, signs[phrase]]);
  await owner.query(`INSERT INTO alphabet_mappings SELECT collection_id,'a',1,id FROM entries
    WHERE collection_id=$1`, [destination]);
  assert.equal(await submitStatus(page, button(page, 'Fingerspeller')), 409);
  assert.match(await page.getByRole('alert').innerText(), /no longer has any signs/);
  assert.equal(await page.locator('[name=text]').inputValue(), 'a  a');
  await page.locator('[name=alphabet]').selectOption(destination);
  await clickAndNavigate(button(page, 'Fingerspeller'));
  assert.deepEqual(await preview(page), ['a · ' + signs[phrase], 'a · ' + signs[phrase]]);
});

test('correcting a gap before a homonym keeps the chosen Entry when the word position changes', async t => {
  const page = await browserPage(t, false, false);
  await review(page, 'Translate', 'missing flower');
  await page.getByRole('combobox', { name: 'flower', exact: true }).selectOption(other);
  await page.locator('[name=text]').fill('flower');
  await clickAndNavigate(button(page, 'Translate'));
  assert.deepEqual(await preview(page), ['flower · ' + signs[other]]);
});

test('a new phrase absorbs the first homonym without replacing the choice for the last one', async t => {
  const page = await browserPage(t, false, false);
  await review(page, 'Translate', 'flower missing flower');
  await page.getByRole('combobox', { name: 'flower', exact: true }).last().selectOption(other);
  await page.locator('[name=text]').fill('flower café flower');
  await clickAndNavigate(button(page, 'Translate'));
  await clickAndNavigate(button(page, 'Open in SignText'));
  assert.equal(await page.locator('textarea[name=value]').inputValue(), signs[phrase] + ' ' + signs[other]);
});

test('correcting a word to a phrase keeps fallback choices even when the phrase contains the same letter', async t => {
  const page = await browserPage(t, false, false);
  await review(page, 'Translate', 'flower ? Ab');
  await page.locator('[name=alphabet]').selectOption(source);
  await clickAndNavigate(button(page, 'Translate'));
  await page.getByRole('combobox', { name: 'A', exact: true }).selectOption(flower);
  await page.locator('[name=text]').fill('flower café Ab');
  await clickAndNavigate(button(page, 'Translate'));
  assert.deepEqual(await preview(page), [
    'flower café · ' + signs[phrase], 'A · ' + signs[flower], 'b · ' + signs[phrase],
  ]);
});

test('correcting a gap to a repeated word preserves the choice at its unchanged position', async t => {
  const page = await browserPage(t, false, false);
  await review(page, 'Translate', 'missing flower');
  await page.getByRole('combobox', { name: 'flower', exact: true }).selectOption(other);
  await page.locator('[name=text]').fill('flower flower');
  await clickAndNavigate(button(page, 'Translate'));
  await clickAndNavigate(button(page, 'Open in SignText'));
  assert.equal(await page.locator('textarea[name=value]').inputValue(), signs[flower] + ' ' + signs[other]);
});

test('deleting an unmapped grapheme keeps the selected alphabet variant attached to its letter', async t => {
  const page = await browserPage(t, false, false);
  await review(page, 'Translate', '?Ab');
  await page.locator('[name=alphabet]').selectOption(source);
  await clickAndNavigate(button(page, 'Translate'));
  assert.match(await page.getByRole('alert').innerText(), /Unmapped character/);
  await page.getByRole('combobox', { name: 'A', exact: true }).selectOption(flower);
  await page.locator('[name=text]').fill('Ab');
  await clickAndNavigate(button(page, 'Translate'));
  await clickAndNavigate(button(page, 'Open in SignText'));
  assert.equal(await page.locator('textarea[name=value]').inputValue(), signs[flower] + ' ' + signs[phrase]);
});

test('identical terms expose the ordered signs and their source Entries before a choice is made', async t => {
  const page = await browserPage(t, false, false);
  await owner.query('DELETE FROM terms WHERE entry_id=$1 AND ordinal=1', [flower]);
  await review(page, 'Translate', 'flower');
  const sources = page.getByRole('list', { name: 'Entries' }).getByRole('link');
  assert.deepEqual(await sources.allTextContents(), [signs[flower], signs[other]]);
  for (const [index, id] of [flower, other].entries()) {
    const path = '/en/collections/' + source + '/entries/' + id;
    assert.equal(await sources.nth(index).getAttribute('href'), path);
    const entry = await page.request.get(origin + path);
    assert.equal(entry.status(), 200);
    assert.ok((await entry.text()).includes(signs[id]));
  }
});

test('an overlong translation can be shortened without losing the text, alphabet or selected alternative', async t => {
  const page = await browserPage(t, false, false);
  await review(page, 'Translate', 'flower');
  const choice = page.getByRole('combobox', { name: 'flower', exact: true });
  await choice.selectOption(other);
  await page.locator('[name=alphabet]').selectOption(source);
  const text = 'flower ' + 'a'.repeat(64);
  await page.locator('[name=text]').fill(text);
  assert.equal(await submitStatus(page, button(page, 'Translate')), 422);
  assert.match(await page.getByRole('alert').innerText(), /64 signs/);
  assert.equal(await page.locator('[name=text]').inputValue(), text);
  assert.equal(await page.locator('[name=alphabet]').inputValue(), source);
  assert.equal(await button(page, 'Open in SignText').count(), 0);
  await page.locator('[name=text]').fill('flower a');
  await clickAndNavigate(button(page, 'Translate'));
  assert.equal(await choice.inputValue(), other);
});

for (const limit of ['combined draft length', 'passage symbol count']) {
  test('Translate recovers privately after exceeding the ' + limit, async t => {
    const page = await browserPage(t, false);
    const fullDraft = limit === 'combined draft length';
    const saved = await saveOriginal(page, fullDraft ? 'unfinished'.padEnd(4096, 'x') : signs[flower]);
    if (!fullDraft) {
      // Each sign is valid alone. Two copies need 130 symbols, above the passage limit of 128.
      const dense = 'M520x520' + 'S10000490x490'.repeat(65);
      await owner.query('UPDATE entries SET sign=$2 WHERE id=$1', [other, dense]);
    }
    await review(page, 'Translate', 'flower flower');
    const choices = page.getByRole('combobox', { name: 'flower', exact: true });
    await choices.first().selectOption(other);
    await choices.last().selectOption(other);
    assert.equal(await submitStatus(page, append(page)), 422);
    assert.doesNotMatch(await page.content(), /Private notes|Original terms|unfinished|S10000/);
    assert.equal(await page.locator('[name=text]').inputValue(), 'flower flower');
    assert.ok(await page.getByRole('alert').evaluate(el => el === document.activeElement));
    assert.deepEqual(await drafts(), saved);
    await assertUnpublished();
    await page.locator('[name=text]').fill('flower');
    await clickAndNavigate(button(page, 'Translate'));
    assert.equal(await choices.first().inputValue(), other);
    await clickAndNavigate(button(page, 'Open in SignText'));
    assert.ok(await page.locator('textarea[name=value]').inputValue());
    assert.deepEqual(await drafts(), saved);
  });
}

for (const action of ['Open in SignText', 'Append to new Entry in SignText']) {
  test(action + ' requires fresh review when a selected Entry changes its sign', async t => {
    const page = await browserPage(t, false);
    await review(page, 'Translate', 'flower');
    const choice = page.getByRole('combobox', { name: 'flower', exact: true });
    await choice.selectOption(other);
    await owner.query('UPDATE entries SET sign=$2, revision=revision+1 WHERE id=$1', [other, signs[phrase]]);
    assert.equal(await submitStatus(page, button(page, action)), 409);
    assert.match(await page.getByRole('alert').innerText(), /Review the matches/);
    assert.equal(await page.locator('[name=text]').inputValue(), 'flower');
    assert.equal(await page.locator('[name=signtext], [name=value]').count(), 0);
    assert.equal(await button(page, action).count(), 0);
    await clickAndNavigate(button(page, 'Translate'));
    assert.equal(await choice.inputValue(), other);
    assert.deepEqual(await preview(page), ['flower · ' + signs[phrase]]);
    assert.equal((await owner.query('SELECT id FROM drafts')).rowCount, 0);
    await assertUnpublished();
  });
}

for (const javaScriptEnabled of [false, true]) {
  const mode = javaScriptEnabled ? 'with JS' : 'without JS';

  test(mode + ' localized Fingerspeller preserves Unicode, whitespace and chosen signs through correction', async t => {
    await owner.query('UPDATE collections SET name=$1 WHERE id=$2', ['Jardim'.repeat(30), source]);
    await owner.query("INSERT INTO alphabet_mappings VALUES ($1,'é',1,$2)", [source, phrase]);
    for (const [width, height] of [[390, 844], [768, 1024], [1440, 900]]) {
      const page = await browserPage(t, javaScriptEnabled, false, { width, height });
      const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
      for (const [locale, tool, missing, help, open] of [
        ['en', 'Fingerspeller', 'Unmapped character', 'Choose a sign for each character', 'Open in SignText'],
        ['pt-BR', 'Soletração', 'Caractere sem associação', 'Escolha um sinal para cada caractere', 'Abrir no SignText'],
        ['ar', 'التهجئة بالأصابع', 'حرف غير مرتبط بإشارة', 'اختر إشارة لكل حرف', 'فتح في SignText'],
      ]) {
        const root = collection.replace('/en/', '/' + locale + '/');
        await page.goto(origin + root);
        await clickAndNavigate(page.getByRole('link', { name: tool, exact: true }));
        assert.equal(await page.evaluate(() => getComputedStyle(document.body).direction), locale === 'ar' ? 'rtl' : 'ltr');
        const alphabet = page.locator('[name=alphabet]');
        assert.deepEqual(await options(alphabet), ['', source]);
        await alphabet.selectOption(source);
        const input = page.locator('[name=text]');
        const text = ' \tE\u0301a  👩🏽‍💻\na ';
        await input.fill(text);
        const submit = button(page, tool);
        if (width === 390) await tapAndNavigate(submit);
        else await enterAndNavigate(submit);
        assert.equal(await page.getByRole('alert').innerText(), '👩🏽‍💻 · ' + missing);
        assert.equal(await layout(page), ' \t■■  👩🏽‍💻\n■ ');
        assert.equal(await button(page, open).count(), 0);
        assert.ok(await fits());
        await page.goBack();
        assert.equal(await input.inputValue(), text);
        assert.equal(await alphabet.inputValue(), source);
        await enterAndNavigate(submit);
        const letters = page.getByRole('combobox', { name: 'a', exact: true });
        assert.deepEqual(await options(letters.last()), [other, flower]);
        await letters.last().press('End');
        const corrected = ' \tE\u0301a  \na ';
        await input.fill(corrected);
        await enterAndNavigate(submit);
        assert.equal(await input.inputValue(), corrected);
        assert.equal(await layout(page), ' \t■■  \n■ ');
        assert.deepEqual(await preview(page), ['E\u0301 · ' + signs[phrase], 'a · ' + signs[other], 'a · ' + signs[flower]]);
        assert.ok(await page.getByRole('heading', { level: 2 }).evaluate(el => el === document.activeElement));
        assert.ok(await page.getByText(help).isVisible());
        await page.keyboard.press('Tab');
        const entry = '/' + locale + '/collections/' + source + '/entries/';
        assert.equal(await page.evaluate(() => document.activeElement.getAttribute('href')), entry + phrase);
        const alternatives = page.getByRole('link', { name: signs[flower], exact: true });
        assert.equal(await alternatives.last().getAttribute('href'), entry + flower);
        assert.equal(await alternatives.last().evaluate(el => getComputedStyle(el).direction), 'ltr');
        assert.ok(await fits());
        await enterAndNavigate(button(page, open));
        assert.equal(page.url(), origin + root + '/tools/fingerspell');
        const passage = page.locator('textarea[name=value]');
        assert.equal(await passage.inputValue(), [signs[phrase], signs[other], signs[flower]].join(' '));
        assert.equal(await passage.evaluate(el => getComputedStyle(el).direction), 'ltr');
        assert.ok(await fits());
      }
      await page.close();
    }
  });

  test(mode + ' localized Translate keeps ordered matches, source links and keyboard focus through correction', async t => {
    await owner.query('UPDATE collections SET name=$1 WHERE id=$2', ['Jardim'.repeat(30), source]);
    for (const [width, height] of [[390, 844], [768, 1024], [1440, 900]]) {
      const page = await browserPage(t, javaScriptEnabled, false, { width, height });
      const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
      for (const [locale, translate, missing, previewLabel, open] of [
        ['en', 'Translate', 'Unresolved word', 'Preview', 'Open in SignText'],
        ['pt-BR', 'Traduzir', 'Palavra desconhecida', 'Pré-visualizar', 'Abrir no SignText'],
        ['ar', 'ترجمة', 'كلمة غير معروفة', 'معاينة', 'فتح في SignText'],
      ]) {
        const root = collection.replace('/en/', '/' + locale + '/');
        const path = origin + root + '/tools/translate';
        await page.goto(origin + root);
        await clickAndNavigate(page.getByRole('link', { name: translate, exact: true }));
        assert.equal(page.url(), path);
        assert.equal(await page.evaluate(() => getComputedStyle(document.body).direction), locale === 'ar' ? 'rtl' : 'ltr');
        assert.deepEqual(await options(page.locator('[name=dictionary]')), [source]);
        assert.deepEqual(await options(page.locator('[name=alphabet]')), ['', source]);
        const text = 'flower café  Ab  flower';
        const input = page.locator('[name=text]');
        await input.fill(text);
        const submit = button(page, translate);
        if (width === 390) await tapAndNavigate(submit);
        else await enterAndNavigate(submit);
        const heading = page.getByRole('heading', { name: previewLabel, exact: true });
        assert.ok(await heading.evaluate(el => el === document.activeElement));
        assert.equal(await page.getByRole('alert').innerText(), 'Ab · ' + missing);
        assert.ok(await fits());
        assert.equal(await button(page, open).count(), 0);
        await page.goBack();
        assert.equal(page.url(), path);
        assert.equal(await input.inputValue(), text);
        await enterAndNavigate(submit);
        const choice = page.getByRole('combobox', { name: 'flower', exact: true });
        await choice.selectOption(other);
        await page.locator('[name=alphabet]').selectOption(source);
        await enterAndNavigate(submit);
        assert.equal(await input.inputValue(), text);
        assert.equal(await choice.inputValue(), other);
        assert.equal(await layout(page), '■  ■■  ■');
        assert.ok(await heading.evaluate(el => el === document.activeElement));
        await page.keyboard.press('Tab');
        const sourcePath = '/' + locale + '/collections/' + source + '/entries/';
        assert.equal(await page.evaluate(() => document.activeElement.getAttribute('href')), sourcePath + phrase);
        const link = page.getByRole('link', { name: 'flower · ' + signs[other], exact: true });
        assert.equal(await link.getAttribute('href'), sourcePath + other);
        const entryLink = page.getByRole('link', { name: signs[other], exact: true }).last();
        assert.equal(await entryLink.getAttribute('href'), sourcePath + other);
        assert.equal(await entryLink.evaluate(el => getComputedStyle(el).direction), 'ltr');
        assert.ok(await link.evaluate(el => el.offsetHeight >= 44 && el.offsetWidth >= 44));
        assert.ok(await fits());
        const response = page.waitForResponse(r => r.url() === path && r.request().method() === 'POST');
        await enterAndNavigate(button(page, open));
        assert.equal((await response).headers()['cache-control'], 'private, no-store');
        assert.equal(page.url(), path);
        const passage = page.locator('textarea[name=value]');
        assert.equal(await passage.inputValue(), [phrase, other, phrase, other].map(id => signs[id]).join(' '));
        assert.equal(await passage.evaluate(el => getComputedStyle(el).direction), 'ltr');
        assert.ok(await fits());
      }
      await page.close();
    }
  });

  test(mode + ' Translate appends ordered choices without changing the saved draft until submission', async t => {
    const page = await browserPage(t, javaScriptEnabled);
    const saved = await saveOriginal(page);
    // "café flower" overlaps the phrase starting at the first word.
    await owner.query("INSERT INTO terms (entry_id,ordinal,term) VALUES ($1,2,'café flower')", [other]);
    await review(page, 'Translate', 'flower café flower flower');
    const choices = page.getByRole('combobox', { name: 'flower', exact: true });
    assert.equal(await choices.count(), 2);
    await choices.first().selectOption(other);
    assert.equal(await submitStatus(page, append(page)), 200);
    const expected = [flower, phrase, other, flower].map(id => signs[id]).join(' ');
    assert.equal(await page.locator('[name=signtext]').inputValue(), expected);
    assert.equal(await page.locator('[name=text]').inputValue(), 'Private notes');
    assert.equal(await page.locator('[name=terms]').inputValue(), 'Original terms');
    await assertUnsaved(page, saved, javaScriptEnabled);
    await saveDraft(page);
    await page.goto(origin + create);
    assert.equal(await page.locator('[name=signtext]').inputValue(), expected);
    await assertUnpublished();
    await clickAndNavigate(button(page, 'Publish'));
    assert.ok(page.url().startsWith(origin + collection + '/entries/'));
    assert.deepEqual((await owner.query('SELECT signtext, text FROM entries WHERE collection_id=$1', [destination])).rows,
      [{ signtext: expected, text: 'Private notes' }]);
    assert.deepEqual(await drafts(), []);
  });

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
    await clickAndNavigate(button(page, 'Translate'));
    assert.equal(await page.locator('[name=text]').inputValue(), text);
    assert.equal(await layout(page), '■  ■■   ■');
    assert.equal(await page.getByRole('alert').count(), 0);
    assert.equal(await homonym.inputValue(), other);
    assert.deepEqual(await preview(page), [
      'FLOWER cafe\u0301 · ' + signs[phrase], 'A · ' + signs[other],
      'b · ' + signs[phrase], 'flower · ' + signs[other],
    ]);
    await clickAndNavigate(append(page));
    assert.equal(page.url(), origin + create);
    const passage = page.locator('[name=signtext]');
    const expected = [phrase, other, phrase, other].map(id => signs[id]).join(' ');
    assert.equal(await passage.inputValue(), expected);
    await assertUnpublished();
    const edited = expected + ' S38700463x496';
    await passage.fill(edited);
    await saveDraft(page);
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
    await clickAndNavigate(button(page, 'Fingerspeller'));
    assert.equal(await page.locator('[name=text]').inputValue(), '  aB   A ');
    assert.deepEqual(await preview(page), ['a · ' + signs[flower], 'B · ' + signs[phrase], 'A · ' + signs[other]]);
    assert.equal(await append(page).count(), 0);
    assert.equal(page.url(), origin + collection + '/tools/fingerspell');
    assert.equal(await page.locator('.translation a').first().getAttribute('href'),
      '/en/collections/' + source + '/entries/' + flower);
    await clickAndNavigate(button(page, 'Open in SignText'));
    const expected = [signs[flower], signs[phrase], signs[other]].join(' ');
    assert.equal(await page.locator('output').innerText(), expected);
    assert.equal(await page.locator('textarea[name=value]').inputValue(), expected);
    const editor = collection + '/tools/signtext';
    assert.equal(await page.locator('[hreflang=ar]').getAttribute('href'), editor.replace('/en/', '/ar/'));
    assert.equal(await page.locator('a[href^="/auth/sign-in"]').getAttribute('href'),
      '/auth/sign-in?returnTo=' + encodeURIComponent(editor));
    await clickAndNavigate(button(page, 'Preview'));
    assert.equal(page.url(), origin + editor);
    assert.equal(await page.locator('output').innerText(), expected);
  });

  test(mode + ' ColumnMaker prints a private SignText preview without replacing the saved draft', async t => {
    const page = await browserPage(t, javaScriptEnabled);
    await page.goto(origin + create);
    await page.locator('[name=signtext]').fill(signs[phrase]);
    await saveDraft(page);
    const saved = await drafts();
    assert.equal(saved.length, 1);
    await page.goto(origin + collection + '/tools/signtext');
    await page.locator('textarea[name=value]').fill(signs[other]);
    await clickAndNavigate(button(page, 'Preview'));
    await clickAndNavigate(button(page, 'ColumnMaker'));
    assert.equal(page.url(), origin + collection + '/tools/columnmaker');
    assert.equal(await page.locator('textarea').inputValue(), signs[other]);
    await clickAndNavigate(button(page, 'Print view'));
    assert.ok((await page.getByRole('img').getAttribute('alt')).includes(signs[other]));
    assert.deepEqual(await drafts(), saved);
    await assertUnpublished();
  });

  test(mode + ' Fingerspeller appends the chosen variant to an existing draft without publishing', async t => {
    const page = await browserPage(t, javaScriptEnabled);
    await page.goto(origin + create);
    const passage = page.locator('[name=signtext]');
    const stale = await passage.evaluate(input => Object.fromEntries(new FormData(input.form)));
    const saved = await saveOriginal(page, signs[phrase]);
    const competing = await page.request.post(origin + create, {
      headers: { origin }, form: { ...stale, action: 'save', signtext: signs[other] },
    });
    assert.equal(competing.status(), 409);
    async function appendVariant() {
      await page.goto(origin + collection);
      await review(page, 'Fingerspeller', 'a a');
      await page.locator('section select').last().selectOption(flower);
      await clickAndNavigate(append(page));
    }
    await appendVariant();
    const expected = [signs[phrase], signs[other], signs[flower]].join(' ');
    assert.equal(await passage.inputValue(), expected);
    assert.equal(await page.locator('[name=text]').inputValue(), 'Private notes');
    assert.equal(await page.locator('[name=terms]').inputValue(), 'Original terms');
    const compare = page.getByRole('region', { name: 'Compare drafts' });
    assert.ok(await compare.getByText(signs[phrase], { exact: true }).isVisible());
    assert.ok(await compare.getByText(signs[other], { exact: true }).isVisible());
    await assertUnsaved(page, saved, javaScriptEnabled);
    await clickAndNavigate(page.getByRole('link', { name: 'Cancel', exact: true }));
    await page.goto(origin + create);
    assert.equal(await passage.inputValue(), signs[phrase]);
    assert.deepEqual((await owner.query("SELECT revision, payload->>'signtext' AS passage FROM drafts")).rows,
      [{ revision: 1, passage: signs[phrase] }]);
    await appendVariant();
    await saveDraft(page);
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
    assert.match(await page.getByRole('status').innerText(), /No alphabet/);
    assert.equal(await button(page, 'Fingerspeller').count(), 0);
    assert.doesNotMatch(await page.content(), /Jardim|Private garden|S10000|S10011/);
    await assertUnpublished();
  });

  test(mode + ' transfer rechecks destination write access even when the alphabet remains readable', async t => {
    const page = await browserPage(t, javaScriptEnabled);
    const saved = await saveOriginal(page);
    await review(page, 'Fingerspeller', 'b');
    await owner.query('UPDATE collections SET registered_level=1 WHERE id=$1', [destination]);
    assert.equal(await submitStatus(page, append(page)), 403);
    assert.doesNotMatch(await page.content(), /Original terms|Private notes|S10000/);
    await page.goto(origin + collection);
    await review(page, 'Fingerspeller', 'b');
    assert.deepEqual(await preview(page), ['b · ' + signs[phrase]]);
    assert.equal(await append(page).count(), 0);
    assert.deepEqual(await drafts(), saved);
    await assertUnpublished();
  });
}

async function adminPage(t, javaScriptEnabled = false, viewport) {
  const page = await browserPage(t, javaScriptEnabled, true, viewport);
  await owner.query(`INSERT INTO collection_grants (collection_id,principal_id,level,grantor_id,origin)
    SELECT $1,id,5,id,'manual' FROM principals`, [source]);
  await page.goto(origin + settings);
  await clickAndNavigate(button(page, 'Confirm recent sign-in'));
  return page;
}

async function saveMapping(page, character, ids) {
  await page.getByLabel('Character').fill(character);
  await page.locator('[name=entries]').fill(ids.join('\n'));
  return submitStatus(page, button(page, 'Save mapping'));
}

for (const javaScriptEnabled of [false, true]) {
  test((javaScriptEnabled ? 'with' : 'without') + ' JS localized alphabet editing keeps focus and correctable input', async t => {
    await owner.query('UPDATE collections SET name=$1 WHERE id=$2', ['Jardim'.repeat(30), source]);
    const page = await adminPage(t, javaScriptEnabled, { width: 390, height: 844 });
    const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
    const focused = locator => locator.evaluate(node => node === document.activeElement);
    for (const [width, height] of [[390, 844], [768, 1024], [1440, 900]]) {
      await page.setViewportSize({ width, height });
      for (const [locale, save, move, hint, share] of [
        ['en', 'Save mapping', 'Move down', 'one character', 'Share Entry'],
        ['pt-BR', 'Salvar associação', 'Mover para baixo', 'um caractere', 'Compartilhar entrada'],
        ['ar', 'حفظ الربط', 'تحريك لأسفل', 'حرفًا واحدًا', 'مشاركة المدخل'],
      ]) {
        const path = origin + settings.replace('/en/', '/' + locale + '/');
        await page.goto(path);
        assert.equal(await page.evaluate(() => document.dir), locale === 'ar' ? 'rtl' : 'ltr');
        assert.ok(await fits());
        const mapping = page.getByRole('form', { name: 'a', exact: true });
        const initial = await mapping.getByRole('link').allTextContents();
        const down = mapping.getByRole('button', { name: new RegExp(move) });
        assert.ok(await down.evaluate(node => node.getBoundingClientRect().height >= 44));
        if (width === 390) await tapAndNavigate(down);
        else await enterAndNavigate(down);
        await page.getByRole('alert').waitFor();
        if (width === 390 && locale === 'en') {
          await page.goBack();
          assert.deepEqual(await mapping.getByRole('link').allTextContents(), initial);
          await tapAndNavigate(down);
          await page.getByRole('alert').waitFor();
        }
        const ids = page.getByLabel(new RegExp(share));
        assert.equal(await ids.count(), 1);
        const next = [initial[1], initial[0]];
        assert.equal(await ids.inputValue(), next.join('\n'));
        assert.ok(await fits());
        await ids.fill(other + '\n' + other);
        assert.equal(await submitStatus(page, button(page, save)), 422);
        const alert = page.getByRole('alert');
        assert.ok((await alert.innerText()).includes(hint));
        assert.ok(await focused(alert));
        assert.equal(await ids.inputValue(), other + '\n' + other);
        assert.ok(await fits());
        await ids.fill(next.join('\n'));
        await page.keyboard.press('Tab');
        assert.ok(await focused(button(page, save)));
        await page.keyboard.press('Enter');
        await page.waitForURL(path + '#alphabet');
        assert.deepEqual(await mapping.getByRole('link').allTextContents(), next);
        assert.ok(await fits());
      }
    }
  });
}

test('an administrator can reverse preference, replace and clear a character used by Fingerspeller', async t => {
  const page = await adminPage(t);
  const spell = async ids => {
    await page.goto(origin + collection);
    await review(page, 'Fingerspeller', 'A');
    if (ids.length) {
      assert.deepEqual(await options(page.locator('[name=choice0]')), ids);
      assert.deepEqual(await preview(page), ['A · ' + signs[ids[0]]]);
    } else assert.match(await page.getByRole('alert').innerText(), /Unmapped character/);
    await page.goto(origin + settings);
  };
  await spell([other, flower]);
  const mapping = page.getByRole('form', { name: 'a', exact: true });
  assert.equal(await mapping.getByRole('img').count(), 2);
  await clickAndNavigate(mapping.getByRole('button', { name: /Move up/ }));
  const entries = page.locator('textarea[name=entries]');
  assert.equal(await entries.inputValue(), flower + '\n' + other);
  await clickAndNavigate(button(page, 'Save mapping'));
  await spell([flower, other]);
  await clickAndNavigate(mapping.getByRole('button', { name: 'Edit' }));
  assert.equal(await entries.inputValue(), flower + '\n' + other);
  await entries.fill(phrase);
  await clickAndNavigate(button(page, 'Save mapping'));
  await spell([phrase]);
  await clickAndNavigate(mapping.getByRole('button', { name: /Remove/ }));
  assert.equal(await entries.inputValue(), '');
  await clickAndNavigate(button(page, 'Save mapping'));
  await spell([]);
});

test('an expanded case fold stays editable without accepting multiple characters as input', async t => {
  const page = await adminPage(t);
  assert.equal(await saveMapping(page, 'ß', [flower, other]), 303);
  assert.equal(await saveMapping(page, 'ss', [phrase]), 422);
  await page.goto(origin + settings);
  await clickAndNavigate(page.getByRole('form', { name: 'ss', exact: true }).getByRole('button', { name: /Move down/ }));
  assert.equal(await submitStatus(page, button(page, 'Save mapping')), 303);
  await page.goto(origin + collection);
  await review(page, 'Fingerspeller', 'ẞ');
  assert.deepEqual(await options(page.locator('[name=choice0]')), [other, flower]);
});

test('a stale change shows current mappings and can be corrected after another tab clears the key', async t => {
  const page = await adminPage(t);
  const concurrent = await browserPage(t, false, false);
  await concurrent.context().addCookies(await page.context().cookies());
  await concurrent.goto(origin + settings);
  await clickAndNavigate(page.getByRole('form', { name: 'a', exact: true }).getByRole('button', { name: /Move up/ }));
  assert.equal(await saveMapping(concurrent, 'A', []), 303);
  assert.equal(await submitStatus(page, button(page, 'Save mapping')), 409);
  assert.match(await page.getByRole('alert').innerText(), /Nothing changed/);
  assert.deepEqual(await page.getByRole('form', { name: 'b', exact: true }).getByRole('link').allTextContents(), [phrase]);
  assert.equal(await page.getByRole('form', { name: 'a', exact: true }).count(), 0);
  assert.equal(await page.locator('[name=entries]').inputValue(), flower + '\n' + other);
  assert.equal(await submitStatus(page, button(page, 'Save mapping')), 303);
  await concurrent.reload();
  assert.deepEqual(await concurrent.getByRole('form', { name: 'a', exact: true }).getByRole('link').allTextContents(), [flower, other]);
});

test('an invalid alternative keeps the character and order available for correction', async t => {
  const page = await adminPage(t);
  assert.equal(await saveMapping(page, 'É', [other, other]), 422);
  assert.equal(await page.getByRole('alert').count(), 1);
  assert.match(await page.getByRole('alert').innerText(), /different sign for each Entry/);
  assert.equal(await page.getByLabel('Character').inputValue(), 'É');
  assert.equal(await page.locator('[name=entries]').inputValue(), other + '\n' + other);
  assert.equal(await saveMapping(page, 'É', [other, flower]), 303);
});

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

test('when an Entry changes to match another sign, only the preferred alternative is offered', async t => {
  const page = await adminPage(t);
  await owner.query('UPDATE entries SET sign=$1 WHERE id=$2', [signs[flower], other]);
  await page.reload();
  const mapping = page.getByRole('form', { name: 'a', exact: true });
  assert.deepEqual(await mapping.getByRole('link').allTextContents(), [other]);
  for (const reader of [page, await browserPage(t, false, false)]) {
    await reader.goto(origin + collection);
    await review(reader, 'Fingerspeller', 'A');
    assert.deepEqual(await options(reader.locator('[name=choice0]')), [other]);
    assert.deepEqual(await preview(reader), ['A · ' + signs[flower]]);
  }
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
  await page.goto(origin + collection);
  await review(page, 'Fingerspeller', 'aB');
  assert.match(await page.getByRole('alert').innerText(), /a · Unmapped character/);
  assert.deepEqual(await preview(page), ['B · ' + signs[phrase]]);
  assert.deepEqual(await options(page.locator('[name=choice1]')), [phrase]);
});

test('renewing recent sign-in returns to the unsaved order and requires another submission', async t => {
  const page = await adminPage(t);
  await owner.query('UPDATE partner_sessions SET recent_auth_time=NULL');
  await saveMapping(page, 'a', [flower, other]);
  assert.ok(page.url().startsWith(origin + settings + '/settings/'));
  assert.ok(!page.url().includes(flower));
  assert.match(await page.getByRole('alert').innerText(), /not been saved/);
  assert.equal(await page.locator('[name=entries]').inputValue(), flower + '\n' + other);
  const current = page.getByRole('form', { name: 'a', exact: true }).getByRole('link');
  assert.deepEqual(await current.allTextContents(), [other, flower]);
  assert.equal(await submitStatus(page, button(page, 'Save mapping')), 303);
  assert.deepEqual(await current.allTextContents(), [flower, other]);
});

test('a manager cannot submit an alphabet form after losing admin access', async t => {
  const page = await adminPage(t);
  await owner.query('UPDATE collection_grants SET level=4 WHERE collection_id=$1', [source]);
  assert.equal(await saveMapping(page, 'a', []), 403);
  assert.doesNotMatch(await page.content(), /Save mapping|10000000-0000|S10000|S10011/);
  await page.goto(origin + settings);
  assert.equal(await button(page, 'Save mapping').count(), 0);
  assert.equal(await page.getByRole('form', { name: 'a', exact: true }).count(), 0);
  await page.goto(origin + collection);
  await review(page, 'Fingerspeller', 'a');
  assert.deepEqual(await options(page.locator('[name=choice0]')), [other, flower]);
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
