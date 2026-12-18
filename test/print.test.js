import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { before, test } from 'node:test';
import { Client } from 'pg';
import { destination } from '../dist/browse-paths.js';
import { startService } from '../support/service.js';

const cid = '00000000-0000-4000-8000-000000000001';
const eid = '10000000-0000-4000-8000-000000000001';
const sign = 'AS10011L520x520S10000490x490';
let root, owner;
before(async t => {
  t.after(() => owner?.end());
  const service = await startService(t);
  root = service.origin + '/en/collections/' + cid;
  execFileSync(process.execPath, ['dist/migrate.js'], { env: { DATABASE_URL: service.ownerUrl } });
  owner = new Client({ connectionString: service.ownerUrl });
  await owner.connect();
  await owner.query(await readFile('db/demo.sql', 'utf8'));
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
  const style = { scale: '2', padding: '5', color: '#123abc', background: '#fedcba' };
  const preview = await submit(path, style);
  assert.equal(preview.status, 200);
  const [svg] = images(await preview.text());
  assert.match(svg, /width="80" height="80"/);
  assert.match(svg, /fill="#123abc"/);
  assert.match(svg, /fill="#fedcba"/);
  assert.deepEqual(images(await (await submit(path, { ...style, action: 'print' })).text()), [svg]);
  const download = await submit(path, { ...style, action: 'svg' });
  assert.match(download.headers.get('content-disposition'), /attachment/);
  assert.equal(await download.text(), svg);
  const png = Buffer.from(await (await submit(path, { ...style, action: 'png' })).arrayBuffer());
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [80, 80]);
  assert.equal((await owner.query('SELECT sign FROM entries WHERE id=$1', [eid])).rows[0].sign, sign);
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
  assert.match(pages[0], /width="610" height="70"/);
  assert.deepEqual(pages.map(svg => Array.from(svg.matchAll(/<text [^>]*>([^<]+)</g), m => m[1])),
    [[sign, middle, right, punctuation], [sign]]);
  const positions = Array.from(pages[0].matchAll(/<g transform="translate\(([\d.]+) ([\d.]+)\) scale\(1\)"/g),
    m => [+m[1], +m[2]]);
  assert.deepEqual(positions, [[60, 0], [135, 40], [520, 0], [423, 40]]);
  const overflow = await submit('columnmaker', { value: punctuation, width: '64' });
  assert.match(await overflow.text(), /role="alert".*overflow/i);
});

test('server rejects malformed controls, unsafe colors and excessive work', async () => {
  for (const params of [{ scale: 'Infinity' }, { padding: '-1' }, { color: 'url(https://example.org)' },
    { background: '#ffffff"><script>' }, { scale: ['1', '2'] }, { value: sign + '-C' }]) {
    assert.equal((await submit('customize', { value: sign, ...params })).status, 422);
  }
  for (const params of [{ width: '641' }, { height: '0' }, { spacing: '100000' },
    { value: Array(65).fill(sign).join(' ') }]) {
    assert.equal((await submit('columnmaker', { value: sign, ...params })).status, 422);
  }
  const large = 'M749x749S10000250x250';
  const response = await submit('customize', { value: large, scale: '4', action: 'png' });
  assert.equal(response.status, 422);
  assert.match(await response.text(), new RegExp(large));
});

test('Collection and Entry tools print in Chromium with and without JavaScript', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const javaScriptEnabled of [false, true]) {
    const page = await browser.newPage({ javaScriptEnabled });
    page.setDefaultTimeout(3000);
    assert.equal((await page.goto(root)).status(), 200);
    await page.getByRole('link', { name: 'Customize' }).click();
    await page.locator('textarea').fill(sign);
    await page.locator('[name=scale]').fill('2');
    await page.locator('button[value=print]').click();
    assert.equal(await page.locator('.print-page').evaluate(img => img.naturalWidth), 60);
    await page.goto(root + '/entries/' + eid);
    await page.getByRole('link', { name: 'ColumnMaker' }).click();
    const columns = root + '/tools/columnmaker?entry=' + eid;
    assert.equal(page.url(), columns);
    await page.goto(columns + '&token=private');
    assert.equal(await page.locator('textarea').inputValue(), 'L520x520S10000490x490 R520x520S10011490x490 S38700463x496');
    await page.locator('[name=height]').fill('64');
    await page.locator('[name=width]').fill('400');
    await page.locator('button[value=print]').click();
    assert.equal(page.url(), columns);
    assert.equal(await page.locator('.print-page').count(), 2);
    const pdf = await page.pdf({ format: 'A4' });
    assert.equal(pdf.toString('latin1').match(/\/Type \/Page\b/g)?.length, 2);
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
