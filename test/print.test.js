import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { before, test } from 'node:test';
import { Client, Pool } from 'pg';
import { destination } from '../dist/browse-paths.js';
import { createApp } from '../dist/app.js';
import { httpsFixture } from '../support/login.js';
import { clickAndNavigate, enterAndNavigate, tapAndNavigate } from '../support/navigation.js';
import { grantVisits, startDatabase } from '../support/service.js';

const cid = '00000000-0000-4000-8000-000000000001';
const eid = '10000000-0000-4000-8000-000000000001';
const sign = 'AS10011L520x520S10000490x490';
let root, owner, startSite;
before(async t => {
  let db;
  t.after(() => db?.end());
  t.after(() => owner?.end());
  const service = await startDatabase(t);
  db = new Pool({ connectionString: service.webUrl });
  const listen = await httpsFixture(t);
  startSite = async () => await listen('127.0.0.1', createApp(db, {})) + '/en/collections/' + cid;
  root = await startSite();
  execFileSync(process.execPath, ['dist/migrate.js'], { env: { DATABASE_URL: service.ownerUrl } });
  owner = new Client({ connectionString: service.ownerUrl });
  await owner.connect();
  await owner.query(await readFile('db/demo.sql', 'utf8'));
  await grantVisits(owner);
  await owner.query('GRANT SELECT ON public_collections, public_entries, public_terms TO health_probe');
});

function submit(path, params) {
  return fetch(root + '/tools/' + path, { method: 'POST', body: new URLSearchParams(params) });
}

function images(html) {
  return Array.from(html.matchAll(/src="data:image\/svg\+xml;base64,([^"]+)"/g), m => Buffer.from(m[1], 'base64').toString());
}

test('Customize previews, prints and downloads the same styled Entry without editing it', async () => {
  const path = 'customize?entry=' + eid;
  const style = { scale: '2', padding: '5', color: '#123abc', fill: '#00ff11', background: '#fedcba' };
  const preview = await submit(path, style);
  assert.equal(preview.status, 200);
  const [svg] = images(await preview.text());
  assert.match(svg, /width="80" height="80"/);
  assert.match(svg, /fill="#123abc"/);
  assert.match(svg, /fill="#fedcba"/);
  assert.match(svg, /fill="#00ff11"/);
  assert.deepEqual(images(await (await submit(path, { ...style, action: 'print' })).text()), [svg]);
  const download = await submit(path, { ...style, action: 'svg' });
  assert.match(download.headers.get('content-disposition'), /attachment/);
  assert.equal(await download.text(), svg);
  const png = Buffer.from(await (await submit(path, { ...style, action: 'png' })).arrayBuffer());
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [80, 80]);
  assert.equal((await owner.query('SELECT sign FROM entries WHERE id=$1', [eid])).rows[0].sign, sign);
});

test('Customize preserves paint order and alpha in SVG, PNG and print', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  function sample(bytes, response, points) {
    const src = 'data:' + response.headers.get('content-type') + ';base64,' + bytes.toString('base64');
    return page.evaluate(async ({ src, points }) => {
      const image = new Image();
      image.src = src;
      await image.decode();
      const ctx = document.createElement('canvas').getContext('2d');
      ctx.drawImage(image, 0, 0);
      const pixels = points.map(([x, y]) => Array.from(ctx.getImageData(x, y, 1, 1).data));
      return [image.width, image.height, ...pixels];
    }, { src, points });
  }
  const style = { value: 'M530x530S10000490x490S10000500x500', scale: '2', padding: '3',
    color: '#123abc', fill: '#00ff11', background: '#fedcba' };
  const clear = [0, 0, 0, 0];
  const paper = [254, 220, 186, 255];
  const ink = [18, 58, 188, 255];
  const green = [0, 255, 17, 255];
  for (const [options, background, fill] of [
    [{ match: 'on' }, paper, paper],
    [{ match: 'on', transparent: 'on' }, clear, clear],
    [{ transparent: 'on' }, clear, green],
    [{}, paper, green],
  ]) {
    const params = { ...style, ...options };
    const [svg] = images(await (await submit('customize', params)).text());
    assert.deepEqual(images(await (await submit('customize', { ...params, action: 'print' })).text()), [svg]);
    for (const action of ['svg', 'png']) {
      const response = await submit('customize', { ...params, action });
      assert.equal(response.status, 200);
      const bytes = Buffer.from(await response.arrayBuffer());
      if (action === 'svg') assert.equal(bytes.toString(), svg);
      // At (13,28) the first hand's bottom stroke lies under the second palm.
      const pixels = await sample(bytes, response, [[0, 0], [34, 10], [16, 46], [32, 62], [26, 62]]);
      assert.deepEqual(pixels, [92, 92, background, ink, fill, fill, ink], action);
    }
  }
  for (const action of ['svg', 'png']) {
    const response = await submit('customize', { value: 'M521x520S10000490x490', scale: '0.25',
      background: '#fedcba', action });
    const bytes = Buffer.from(await response.arrayBuffer());
    assert.deepEqual(await sample(bytes, response, [[7, 7]]), [8, 8, paper], action);
  }
});

test('ColumnMaker flows lanes and punctuation down and across pages in FSW order', async () => {
  const middle = 'M520x520S10000490x490';
  const right = 'R520x520S10011490x490';
  const punctuation = 'S38700463x496';
  const value = [sign, middle, right, punctuation, sign].join(' ');
  const settings = { value, width: '300', height: '70', spacing: '10', action: 'print' };
  const response = await submit('columnmaker', settings);
  assert.equal(response.status, 200);
  const pages = images(await response.text());
  assert.equal(pages.length, 2);
  const preview = await fetch(root.replace('/en/', '/ar/') + '/tools/columnmaker', {
    method: 'POST', body: new URLSearchParams({ ...settings, action: 'preview' }),
  });
  assert.deepEqual(images(await preview.text()), pages);
  assert.match(pages[0], /width="610" height="70"/);
  assert.deepEqual(pages.map(svg => Array.from(svg.matchAll(/<text [^>]*>([^<]+)</g), m => m[1])),
    [[sign, middle, right, punctuation], [sign]]);
  const positions = Array.from(pages[0].matchAll(/<g transform="translate\(([\d.]+) ([\d.]+)\) scale\(1\)"/g),
    m => [+m[1], +m[2]]);
  assert.deepEqual(positions, [[60, 0], [135, 40], [520, 0], [423, 40]]);
  const narrow = { value: punctuation, width: '64', height: '64', spacing: '0' };
  const overflow = await (await submit('columnmaker', narrow)).text();
  const print = await (await submit('columnmaker', { ...narrow, action: 'print' })).text();
  for (const html of [overflow, print]) {
    assert.match(html, /role="alert".*overflow/i);
    assert.match(images(html)[0], /translate\(0 0\) scale\(0\.86486/);
  }
  assert.deepEqual(images(overflow), images(print));
});

test('server rejects malformed controls, unsafe colors and excessive work', async () => {
  for (const params of [{ scale: '0.24' }, { scale: '4.01' }, { padding: '65' }, { fill: 'url(#ink)', match: 'on' },
    { match: 'off' }, { transparent: 'true' }, { scale: 'Infinity' }, { padding: '-1' }, { color: 'url(https://example.org)' },
    { background: '#ffffff"><script>' }, { scale: ['1', '2'] }, { value: sign + '-C' }]) {
    assert.equal((await submit('customize', { value: sign, ...params })).status, 422);
  }
  for (const params of [{ width: '641' }, { width: '63' }, { height: '63' }, { height: '881' },
    { width: '640.00000000000001' }, { spacing: '-1e-400' }, { spacing: '-1' }, { spacing: '65' }, { spacing: '0.5' }, { width: '' },
    { value: Array(65).fill(sign).join(' ') }]) {
    assert.equal((await submit('columnmaker', { value: sign, ...params })).status, 422);
  }
  const large = 'M749x749S10000250x250';
  const response = await submit('customize', { value: large, scale: '4', action: 'png' });
  assert.equal(response.status, 422);
  assert.match(await response.text(), new RegExp(large));
});

async function pdfPageCount(page) {
  await page.waitForLoadState('load');
  await page.getByRole('img').evaluateAll(images => Promise.all(images.map(image => image.decode())));
  const pdf = await page.pdf({ format: 'A4' });
  return pdf.toString('latin1').match(/\/Type \/Page\b/g)?.length;
}

test('Collection and Entry tools print in Chromium with and without JavaScript', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const javaScriptEnabled of [false, true]) {
    const page = await browser.newPage({ javaScriptEnabled, ignoreHTTPSErrors: true });
    page.setDefaultTimeout(3000);
    assert.equal((await page.goto(root)).status(), 200);
    await clickAndNavigate(page.getByRole('link', { name: 'Customize' }));
    await page.locator('textarea').fill(sign);
    await page.locator('[name=scale]').fill('2');
    await clickAndNavigate(page.locator('button[value=print]'));
    assert.equal(await page.locator('.print-page').evaluate(img => img.naturalWidth), 60);
    await page.goto(root + '/entries/' + eid);
    await clickAndNavigate(page.getByRole('link', { name: 'ColumnMaker' }));
    const columns = root + '/tools/columnmaker?entry=' + eid;
    assert.equal(page.url(), columns);
    assert.equal(await page.locator('textarea').evaluate(el => el.readOnly), true);
    await page.goto(columns + '&token=private');
    assert.equal(await page.locator('textarea').inputValue(), 'L520x520S10000490x490 R520x520S10011490x490 S38700463x496');
    await page.locator('[name=height]').fill('64');
    await page.locator('[name=width]').fill('400');
    await clickAndNavigate(page.getByRole('button', { name: 'Preview' }));
    await page.getByRole('img').nth(1).waitFor();
    assert.equal(await pdfPageCount(page), 2);
    await clickAndNavigate(page.locator('button[value=print]'));
    assert.equal(page.url(), columns);
    assert.equal(await page.locator('.print-page').count(), 2);
    assert.equal(await pdfPageCount(page), 2);
    await page.close();
  }
});

test('switching locale keeps the Entry and punctuation uses its glyph dimensions', async () => {
  const path = '/tools/columnmaker?entry=' + eid;
  const target = '/ar/collections/' + cid + path;
  assert.deepEqual(destination(target), { locale: 'ar', path: target });
  assert.equal(destination(target + '&entry=' + eid), undefined);
  const entry = await fetch(root + path);
  assert.ok((await entry.text()).includes(target));
  const value = 'S38700500x500';
  const response = await submit('columnmaker', { value });
  assert.equal(response.status, 200);
  const [svg] = images(await response.text());
  assert.match(svg, /width="74" height="8"/);
  assert.ok(svg.includes(value));
});

test('wide signs retain distinct lanes even in the narrowest column', async () => {
  const value = 'L554x520S10000490x490 R554x520S10000490x490';
  const html = await (await submit('columnmaker', { width: '64', value })).text();
  assert.match(html, /role="alert".*overflow/i);
  const [svg] = images(html);
  const [left, right] = Array.from(svg.matchAll(/<g transform="translate\(([\d.]+) /g), m => +m[1]);
  assert.ok(left < right);
});

test('Customize keeps safe settings and the requested action through corrections', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ javaScriptEnabled: false });
  const params = { value: sign, scale: '5', padding: '64', fill: '#eeff00', color: '#001122',
    background: '#223344', transparent: 'on', match: 'on', action: 'png' };
  const response = await submit('customize', params);
  assert.equal(response.status, 422);
  await page.setContent(await response.text());
  for (const [name, value] of Object.entries(params)) {
    const field = page.locator('[name=' + name + ']').first();
    if (value === 'on') assert.ok(await field.isChecked());
    else assert.equal(await field.evaluate(el => el.value), value);
  }
  const live = await browser.newPage({ javaScriptEnabled: false, ignoreHTTPSErrors: true });
  await live.goto(root + '/tools/customize');
  await live.locator('textarea').fill(sign);
  await live.locator('[name=scale]').fill('1e0');
  await clickAndNavigate(live.getByRole('button', { name: 'Preview' }));
  assert.equal(await live.locator('[name=scale]').inputValue(), '1');
  assert.equal(await live.getByRole('img').count(), 1);
  await live.goto(root + '/tools/columnmaker');
  await live.locator('textarea').fill('invalid');
  await clickAndNavigate(live.locator('button[value=print]'));
  assert.equal(await live.locator('form button').first().getAttribute('value'), 'print');
  for (const [scale, width] of [['0.25', 40], ['.5', 79], ['4', 632]]) {
    const valid = await submit('customize', { ...params, scale });
    assert.equal(valid.status, 200);
    const bytes = Buffer.from(await valid.arrayBuffer());
    assert.equal(bytes.readUInt32BE(16), width);
  }
});

test('Localized Customize works by touch and keyboard with a preview-only checkerboard', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const javaScriptEnabled of [false, true]) {
    const site = await startSite();
    const page = await browser.newPage({ javaScriptEnabled, ignoreHTTPSErrors: true, hasTouch: true });
    page.setDefaultTimeout(3500);
    for (const [locale, preview, fill, match, transparent, feedback] of [
      ['en', 'Preview', 'Fill color', 'Match background', 'Transparent', 'one million pixels'],
      ['pt-BR', 'Pré-visualizar', 'Cor de preenchimento', 'Igualar ao fundo', 'Transparente', 'um milhão'],
      ['ar', 'معاينة', 'لون التعبئة', 'مطابقة الخلفية', 'شفاف', 'مليون بكسل'],
    ]) {
      const path = site.replace('/en/', '/' + locale + '/') + '/tools/customize';
      await page.goto(path + '?entry=' + eid);
      const entry = new URL(path.replace('/tools/customize', '/entries/' + eid));
      const back = page.locator('a[href="' + entry.pathname + '"]');
      assert.equal(await back.count(), 1);
      assert.equal(await page.locator('textarea[readonly]').inputValue(), sign);
      assert.equal(await page.locator('html').getAttribute('dir'), locale === 'ar' ? 'rtl' : 'ltr');
      const button = page.getByRole('button', { name: preview, exact: true });
      const checker = () => page.getByRole('img').evaluate(img => getComputedStyle(img).backgroundImage);
      for (const [width, height] of [[390, 844], [768, 1024], [1440, 900]]) {
        await page.setViewportSize({ width, height });
        await page.goto(path);
        assert.equal(await back.count(), 0);
        await page.locator('textarea').fill(sign);
        await page.getByLabel(fill).fill('#11ab22');
        await page.getByLabel(match).tap();
        await page.getByLabel(transparent).press('Space');
        await enterAndNavigate(button);
        await page.getByRole('figure', { name: preview }).waitFor();
        assert.ok(await page.getByRole('figure').evaluate(el => document.activeElement === el));
        assert.match(await checker(), /gradient/);
        assert.equal(await page.getByLabel(fill).inputValue(), '#11ab22');
        assert.ok(await page.getByLabel(match).isChecked());
        assert.ok(await page.getByLabel(transparent).isChecked());
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        await page.emulateMedia({ media: 'print' });
        assert.equal(await checker(), 'none');
        await page.emulateMedia({ media: 'screen' });
        await page.goBack();
        assert.equal(page.url(), path);
        await page.locator('textarea').fill('M749x749S10000250x250');
        await page.locator('[name=scale]').fill('4');
        await tapAndNavigate(button);
        const alert = page.getByRole('alert');
        assert.ok((await alert.innerText()).includes(feedback));
        assert.ok(await alert.evaluate(el => document.activeElement === el));
        assert.equal(await page.locator('[name=scale]').inputValue(), '4');
        await page.locator('[name=scale]').fill('1');
        await tapAndNavigate(page.locator('button[value=print]'));
        assert.equal(await checker(), 'none');
        assert.equal(await page.getByRole('img').evaluate(img => img.naturalWidth), 499);
      }
    }
    await page.close();
  }
});

test('A busy renderer returns a retryable Customize form without a partial download', async () => {
  const responses = await Promise.all(Array.from({ length: 10 }, () => submit('customize', {
    value: sign, action: 'svg', fill: '#eeff00', scale: '3', transparent: 'on',
  })));
  const busy = responses.find(response => response.status === 503);
  assert.ok(busy);
  assert.equal(busy.headers.get('content-disposition'), null);
  const html = await busy.text();
  assert.match(html, /Image unavailable/);
  assert.match(html, new RegExp(sign));
  assert.match(html, /#eeff00/);
  assert.deepEqual(images(html), []);
});

test('ColumnMaker accepts whole pixel values with leading or trailing zeros', async () => {
  const response = await submit('columnmaker', { value: sign, width: '640.0', height: '0064', spacing: '0.00' });
  assert.equal(response.status, 200);
  assert.match(images(await response.text())[0], /width="640" height="64"/);
});

test('ColumnMaker returns the passage and settings for correction', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ javaScriptEnabled: false });
  const params = { value: sign, width: '641.50', height: '70', spacing: '0', action: 'print' };
  const response = await submit('columnmaker', params);
  assert.equal(response.status, 422);
  await page.setContent(await response.text());
  for (const [name, value] of Object.entries(params)) {
    assert.equal(await page.locator('[name=' + name + ']').first().evaluate(el => el.value), value);
  }
});

test('ColumnMaker focuses localized corrections and numbered pages across screen sizes', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const value = Array(3).fill(sign).join(' ');
  for (const javaScriptEnabled of [false, true]) {
    const page = await browser.newPage({ javaScriptEnabled, ignoreHTTPSErrors: true, hasTouch: true });
    page.setDefaultTimeout(3500);
    const site = await startSite();
    for (const [locale, preview, widthLabel, feedback, sheet, warning] of [
      ['en', 'Preview', 'Column width', 'whole numbers', 'Page', 'overflow'],
      ['pt-BR', 'Pré-visualizar', 'Largura da coluna', 'números inteiros', 'Página', 'reduzidos'],
      ['ar', 'معاينة', 'عرض العمود', 'أعدادًا صحيحة', 'صفحة', 'صُغّرت'],
    ]) {
      const path = site.replace('/en/', '/' + locale + '/') + '/tools/columnmaker';
      const input = page.getByLabel(widthLabel);
      const button = page.getByRole('button', { name: preview, exact: true });
      const alert = page.getByRole('alert');
      const figure = page.getByRole('figure', { name: preview });
      for (const [width, height] of [[390, 844], [768, 1024], [1440, 900]]) {
        await page.setViewportSize({ width, height });
        await page.goto(path);
        await page.locator('textarea').fill('S38700463x496');
        await input.fill('64');
        await tapAndNavigate(button);
        assert.ok((await alert.innerText()).includes(warning));
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        await page.goBack();
        assert.equal(page.url(), path);
        assert.equal(await alert.count(), 0);
        assert.equal(await figure.count(), 0);
        await page.locator('textarea').fill(value);
        await input.fill('641');
        await page.locator('[name=height]').fill('64');
        await page.locator('[name=spacing]').fill('64');
        await tapAndNavigate(button);
        assert.ok((await alert.innerText()).includes(feedback));
        assert.ok(await alert.evaluate(el => document.activeElement === el));
        assert.equal(await input.inputValue(), '641');
        assert.equal(await page.locator('textarea').inputValue(), value);
        await input.fill('640');
        await enterAndNavigate(button);
        await figure.waitFor();
        assert.ok(await figure.evaluate(el => document.activeElement === el));
        assert.ok((await figure.innerText()).includes(sheet + ' 3 / 3'));
        assert.equal(await page.getByRole('img').count(), 3);
        assert.equal(await page.locator('html').getAttribute('dir'), locale === 'ar' ? 'rtl' : 'ltr');
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        await page.emulateMedia({ media: 'print' });
        assert.ok(await button.isHidden());
        assert.equal(await figure.innerText(), '');
        await page.emulateMedia({ media: 'screen' });
        await tapAndNavigate(page.locator('button[value=print]'));
        await figure.waitFor({ state: 'detached' });
        assert.equal(await page.getByRole('img').count(), 3);
        await enterAndNavigate(button);
        assert.equal(await page.locator('textarea').inputValue(), value);
        assert.equal(await input.inputValue(), '640');
        assert.equal(await page.getByRole('img').count(), 3);
      }
    }
    await page.close();
  }
});
