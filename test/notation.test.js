import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { before, test } from 'node:test';
import { promisify } from 'node:util';
import { Client, Pool } from 'pg';
import { chromium } from 'playwright';
import { createApp } from '../dist/app.js';
import { httpsFixture } from '../support/login.js';
import { clickAndNavigate, enterAndNavigate, tapAndNavigate } from '../support/navigation.js';
import { grantVisits, startDatabase } from '../support/service.js';

const collection = '/en/collections/00000000-0000-4000-8000-000000000001';
let origin, owner;
before(async t => {
  let db;
  t.after(() => db?.end());
  t.after(() => owner?.end());
  const service = await startDatabase(t);
  db = new Pool({ connectionString: service.webUrl });
  const listen = await httpsFixture(t);
  origin = await listen('127.0.0.1', createApp(db, {}));
  await promisify(execFile)(process.execPath, ['dist/migrate.js'], {
    env: { DATABASE_URL: service.ownerUrl },
  });
  owner = new Client({ connectionString: service.ownerUrl });
  await owner.connect();
  await owner.query(await readFile('db/demo.sql', 'utf8'));
  await grantVisits(owner);
  await owner.query('GRANT SELECT ON public_collections, public_entries, public_terms, public_signs, public_symbols TO health_probe');
});

const entry = collection + '/entries/10000000-0000-4000-8000-000000000001';
const sign = 'AS10011L520x520S10000490x490';
const passage = 'L520x520S10000490x490 R520x520S10011490x490 S38700463x496';
const unicode = '𝠂𝤚𝤚񀀁𝣼𝣼 𝠄𝤚𝤚񀀒𝣼𝣼 񏊡𝣡𝤂';

test('Notation copies exactly the displayed text or selects it for manual copy', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const read = async () => (await owner.query('SELECT sign, signtext, revision FROM entries WHERE legacy_sid=1')).rows;
  const before = await read();
  assert.deepEqual(before, [{ sign, signtext: passage, revision: 1 }]);
  for (const javaScriptEnabled of [true, false]) {
    const page = await browser.newPage({ ignoreHTTPSErrors: true, javaScriptEnabled, hasTouch: true,
      permissions: ['clipboard-read', 'clipboard-write'] });
    page.setDefaultTimeout(3000);
    const output = page.locator('textarea[readonly]');
    const selected = () => output.evaluate(box => box.value.slice(box.selectionStart, box.selectionEnd));
    for (const [locale, preview, copy, success, fallback, invalid] of [
      ['en', 'Preview', 'Copy', 'Copied', 'Copy the selected text', 'Invalid SignWriting'],
      ['pt-BR', 'Pré-visualizar', 'Copiar', 'Copiado', 'Copie o texto selecionado', 'SignWriting inválido'],
      ['ar', 'معاينة', 'نسخ', 'تم النسخ', 'انسخ النص المحدد', 'كتابة الإشارة غير صالحة'],
    ]) {
      const path = origin + entry.replace('/en/', '/' + locale + '/');
      await page.goto(path);
      assert.equal(await page.locator('html').getAttribute('dir'), locale === 'ar' ? 'rtl' : 'ltr');
      const submit = page.getByRole('button', { name: preview, exact: true }).last();
      const button = page.getByRole('button', { name: copy, exact: true });
      const source = page.locator('[name=signtext]');
      const target = page.locator('[name=signtextOutput]');
      const other = page.locator('[name=sign]');
      assert.equal(await target.inputValue(), 'FSW');
      await tapAndNavigate(submit);
      await output.waitFor();
      assert.equal(await output.inputValue(), passage);
      await page.goBack();
      assert.equal(page.url(), path);
      for (const [width, height] of [[390, 844], [768, 1024], [1440, 900]]) {
        await page.setViewportSize({ width, height });
        await other.fill(sign + 'draft');
        await page.locator('[name=signOutput]').selectOption('SWU');
        await target.selectOption('SWU');
        await enterAndNavigate(submit);
        await output.waitFor();
        assert.equal(await output.inputValue(), unicode);
        assert.equal(await output.getAttribute('dir'), 'ltr');
        assert.ok(await output.evaluate(box => box === document.activeElement));
        assert.equal(await other.inputValue(), sign + 'draft');
        assert.equal(page.url(), path + '/preview');
        if (javaScriptEnabled) {
          await page.keyboard.press('Tab');
          await page.keyboard.press('Enter');
          await page.getByText(success, { exact: true }).waitFor();
          assert.equal(await page.evaluate(() => navigator.clipboard.readText()), unicode);
          await page.evaluate(() => { navigator.clipboard.writeText = () => Promise.reject(Error()); });
          await button.tap();
          await page.getByText(fallback, { exact: true }).waitFor();
        } else {
          await page.keyboard.press('Control+a');
        }
        assert.equal(await selected(), unicode);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        await source.fill(unicode + 'junk');
        await page.locator('[name=signtextEncoding]').selectOption('SWU');
        await target.selectOption('FSW');
        await tapAndNavigate(submit);
        await page.getByText(invalid, { exact: false }).first().waitFor();
        assert.equal(await source.inputValue(), unicode + 'junk');
        assert.ok(await source.evaluate(box => box === document.activeElement));
        assert.equal(await output.count(), 0);
        await source.fill(unicode);
        await tapAndNavigate(submit);
        await output.waitFor();
        assert.equal(await output.inputValue(), passage);
        assert.equal(await page.locator('[name=signOutput]').inputValue(), 'SWU');
        if (javaScriptEnabled) {
          await button.tap();
          await page.getByText(success, { exact: true }).waitFor();
          assert.equal(await page.evaluate(() => navigator.clipboard.readText()), passage);
        }
        assert.equal(await other.inputValue(), sign + 'draft');
        await page.goto(path);
        assert.equal(await other.inputValue(), sign);
      }
    }
    const large = Array(40).fill('M749x749S10000250x250').join(' ');
    await page.locator('[name=signtext]').fill(large);
    await page.locator('[name=signtextOutput]').selectOption('SWU');
    await page.locator('[name=sign]').fill(sign);
    await tapAndNavigate(page.getByRole('button', { name: 'معاينة', exact: true }).first());
    assert.equal(await output.inputValue(), sign);
    assert.equal(await page.locator('[name=signtext]').inputValue(), large);
    await page.locator('[name=signtextOutput]').selectOption('FSW');
    await tapAndNavigate(page.getByRole('button', { name: 'معاينة', exact: true }).last());
    await page.getByText('الصورة غير متوفرة', { exact: true }).waitFor();
    assert.equal(await output.inputValue(), large);
    await page.close();
  }
  assert.deepEqual(await read(), before);
});

test('a full inactive draft survives correction of the other field', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ ignoreHTTPSErrors: true, javaScriptEnabled: false });
  page.setDefaultTimeout(3000);
  await page.goto(origin + entry);
  const inactive = '字'.repeat(4096);
  await page.locator('[name=signtext]').fill(inactive);
  const submit = page.getByRole('button', { name: 'Preview', exact: true }).first();
  await page.locator('[name=sign]').fill(sign + 'junk');
  await clickAndNavigate(submit);
  assert.equal(await page.getByRole('alert').innerText(), 'Invalid SignWriting for this field or encoding.');
  await page.locator('[name=sign]').fill(sign);
  await clickAndNavigate(submit);
  assert.equal(await page.locator('textarea[readonly]').inputValue(), sign);
  assert.equal(await page.locator('[name=signtext]').inputValue(), inactive);
});

test('Entry editors read their own encoding and accept FSW into only the invoking field', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ ignoreHTTPSErrors: true });
  page.setDefaultTimeout(5000);
  await page.goto(origin + entry);
  const button = name => page.getByRole('button', { name, exact: true }).click();
  const current = page.locator('[name=sign]');
  const text = page.locator('[name=signtext]');
  const swu = '𝠀񀀒𝠂𝤚𝤚񀀁𝣼𝣼';
  await current.fill(swu);
  await page.locator('[name=signEncoding]').selectOption('SWU');
  await button('SignText');
  await button('Use current sign');
  await page.getByRole('dialog').getByRole('listitem').nth(3).waitFor();
  await button('Accept');
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  assert.equal(await text.inputValue(), passage + ' ' + sign);
  assert.equal(await current.inputValue(), swu);
  await text.fill(unicode);
  await page.locator('[name=signtextEncoding]').selectOption('SWU');
  await button('SignMaker');
  await button('Accept');
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  assert.equal(await current.inputValue(), sign);
  assert.equal(await page.locator('[name=signEncoding]').inputValue(), 'FSW');
  assert.equal(await text.inputValue(), unicode);
  assert.equal(await page.locator('[name=signtextEncoding]').inputValue(), 'SWU');
  await button('SignText');
  await button('Accept');
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  assert.equal(await text.inputValue(), passage);
  assert.equal(await page.locator('[name=signtextEncoding]').inputValue(), 'FSW');
});
