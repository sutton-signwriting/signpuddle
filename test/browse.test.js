import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { before, test } from 'node:test';
import { promisify } from 'node:util';
import { Client } from 'pg';
import { startService } from '../support/service.js';

let origin, owner;
before(async (t) => {
  t.after(() => owner?.end());
  const service = await startService(t);
  origin = service.origin;
  await promisify(execFile)(process.execPath, ['dist/migrate.js'], {
    env: { DATABASE_URL: service.ownerUrl },
  });
  owner = new Client({ connectionString: service.ownerUrl });
  await owner.connect();
  await owner.query(await readFile('db/demo.sql', 'utf8'));
  await owner.query('GRANT SELECT ON public_collections TO health_probe');
});

test('Collection geography requires a real subdivision of its country', async () => {
  for (const region of ['US-CA', 'BR-XYZ']) {
    await assert.rejects(owner.query("UPDATE collections SET region=$1 WHERE country='BR'", [region]),
      { code: '23503' });
  }
});

const id = '00000000-0000-4000-8000-00000000000';
test('only published public Collections appear and direct links escape metadata', async () => {
  await owner.query("UPDATE collections SET description='<script>alert(1)</script>' WHERE legacy_sgn=42");
  const browse = await fetch(origin + '/en/');
  assert.equal(browse.status, 200);
  const html = await browse.text();
  assert.match(html, /Collections \(2\)/);
  assert.ok(html.includes('href="/en/?country=BR">🇧🇷 Brazil</a>'));
  assert.match(html, /🇧🇷 Brazil/);
  assert.match(html, /São Paulo/);
  assert.ok(html.includes(`href="/en/collections/${id}1"`));
  assert.doesNotMatch(html, /Private|Archived|Unpublished|<script>/);
  const detail = await fetch(origin + '/en/collections/' + id + '1');
  assert.equal(detail.status, 200);
  assert.match(await detail.text(), /&lt;script&gt;alert/);
  const missing = await fetch(origin + '/en/collections/' + id + '9');
  assert.equal(missing.status, 404);
  const body = await missing.text();
  for (const suffix of ['3', '4', '5']) {
    const hidden = await fetch(origin + '/en/collections/' + id + suffix);
    assert.equal(hidden.status, 404);
    assert.equal(await hidden.text(), body);
  }
});

test('filter before counting and paging, breaking name ties by stable ID', async () => {
  await owner.query(`INSERT INTO collections (id,name,kind,icon,language,country,region,public_level,published)
    SELECT ('10000000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid,
      'Wave','literature','📚','ASL','US','US-CA',1,true FROM generate_series(13,1,-1) n`);
  const path = '/en/?country=US&region=US-CA&language=ASL&kind=literature';
  const first = await (await fetch(origin + path)).text();
  assert.match(first, /Collections \(14\)/);
  assert.equal(first.match(/<article>/g)?.length, 12);
  assert.match(first, /000000000011"/);
  assert.doesNotMatch(first, /000000000012"|Jardim/);
  const second = await (await fetch(origin + path + '&page=2')).text();
  assert.match(second, /000000000012"/);
  assert.equal(second.match(/<article>/g)?.length, 2);
  for (const filter of ['country=BR','region=BR-SP','language=Libras','kind=dictionary']) {
    const filtered = await (await fetch(origin + '/en/?' + filter)).text();
    assert.match(filtered, /Collections \(1\)/);
    assert.doesNotMatch(filtered, /Ocean stories/);
  }
});

test('visitors filter and switch interface locale without JavaScript', async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ javaScriptEnabled: false, locale: 'pt-BR' });
  page.setDefaultTimeout(3000);
  await page.goto(origin + '/en/?returnTo=https://example.org');
  assert.equal(await page.locator('html').getAttribute('lang'), 'en');
  await page.getByLabel('Country').selectOption('BR');
  await page.getByRole('button', { name: 'Filter' }).click();
  await page.locator('[hreflang="pt-BR"]').click();
  assert.equal(page.url(), origin + '/pt-BR/?country=BR');
  assert.equal(await page.locator('h1').innerText(), 'Coleções (1)');
  assert.match(await page.locator('form').innerText(), /Língua de sinais/);
  await page.getByRole('link', { name: /Jardim/ }).click();
  await page.locator('[hreflang="ar"]').click();
  assert.equal(page.url(), origin + '/ar/collections/' + id + '1');
  assert.equal(await page.locator('html').getAttribute('dir'), 'rtl');
  assert.match(await page.locator('article').innerText(), /Libras/);
  await page.goto(origin + '/en/collections/' + id + '3');
  await page.locator('[hreflang="ar"]').click();
  assert.equal(page.url(), origin + '/ar/collections/' + id + '3');
  assert.match(await page.locator('h1').innerText(), /المجموعة غير موجودة/);
});

test('unprefixed visits negotiate locale and keep only browse parameters', async () => {
  for (const [path, languages, target] of [
    ['/?country=BR&page=2&returnTo=//example.org', 'pt-BR, en;q=0.2', '/pt-BR/?country=BR&page=2'],
    ['/collections/' + id + '1', 'ar-EG', '/ar/collections/' + id + '1'],
    ['/', 'ja', '/en/'],
    ['/?ui=7', 'ar', '/pt-BR/'],
  ]) {
    const response = await fetch(origin + path, {
      redirect: 'manual', headers: { 'Accept-Language': languages },
    });
    assert.equal(response.status, 302);
    assert.equal(response.headers.get('location'), target);
  }
  const filtered = await (await fetch(origin + '/en/?country=BR&page=2&token=secret')).text();
  assert.match(filtered, /href="\/pt-BR\/\?country=BR&amp;page=2"/);
  assert.doesNotMatch(filtered, /secret/);
  assert.equal((await fetch(origin + '/en/healthz')).status, 404);
});

test('invalid filter submissions return localized errors without reflecting input', async () => {
  for (const query of ['language=%00', 'country=US&country=BR', 'page=-1', 'kind=secret']) {
    const response = await fetch(origin + '/pt-BR/?' + query);
    assert.equal(response.status, 422);
    const html = await response.text();
    assert.match(html, /Filtros inválidos/);
    assert.doesNotMatch(html, /secret/);
  }
});

test('read failures return a localized 503 without diagnostics', async () => {
  await owner.query('REVOKE SELECT ON public_collections FROM health_probe');
  try {
    const response = await fetch(origin + '/ar/');
    assert.equal(response.status, 503);
    const html = await response.text();
    assert.match(html, /lang="ar" dir="rtl"/);
    assert.match(html, /الخدمة غير متاحة/);
    assert.doesNotMatch(html, /public_collections|health_probe/);
  } finally {
    await owner.query('GRANT SELECT ON public_collections TO health_probe');
  }
});

test('stored sign languages fit the browse filter', async () => {
  for (const language of ['x'.repeat(101), 'a\nb']) {
    await assert.rejects(owner.query('UPDATE collections SET language=$1 WHERE legacy_sgn=42', [language]),
      { code: '23514' });
  }
});
