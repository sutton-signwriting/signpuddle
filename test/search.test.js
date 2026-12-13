import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { before, test } from 'node:test';
import { promisify } from 'node:util';
import { Client } from 'pg';
import { chromium } from 'playwright';
import { startService } from '../support/service.js';

const collection = '/en/collections/00000000-0000-4000-8000-000000000001';
let origin, owner;
before(async t => {
  t.after(() => owner?.end());
  const service = await startService(t);
  origin = service.origin;
  await promisify(execFile)(process.execPath, ['dist/migrate.js'], {
    env: { DATABASE_URL: service.ownerUrl },
  });
  owner = new Client({ connectionString: service.ownerUrl });
  await owner.connect();
  await owner.query(await readFile('db/demo.sql', 'utf8'));
  await owner.query('GRANT SELECT ON public_collections, public_entries, public_terms TO health_probe');
});

test('a reader can search by exact term without JavaScript and share the localized URL', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ javaScriptEnabled: false });
  page.setDefaultTimeout(2500);
  await page.goto(origin + collection);
  await page.getByRole('link', { name: 'Search by word' }).click();
  await page.getByLabel('Word').fill('  FLOWER ');
  await page.getByLabel('Match').selectOption('exact');
  await page.getByRole('button', { name: 'Search' }).click();
  assert.equal(await page.locator('main li').innerText(), 'Flower');
  await page.locator('[hreflang="pt-BR"]').click();
  await page.reload();
  assert.match(await page.locator('h1').innerText(), /Pesquisar por palavra/);
  assert.equal(await page.getByLabel('Palavra').inputValue(), '  FLOWER ');
  await page.locator('main li a').click();
  assert.match(page.url(), /entries\/10000000-0000-4000-8000-000000000001$/);
});

test('literal matches agree with a reference scan across modes and pages', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ javaScriptEnabled: false });
  const q = 'é%_\\strasse';
  const spelling = 'E\u0301%_\\Straße';
  const fixtures = [
    ['other ' + spelling], [spelling + 's'], [spelling, spelling, 'unrelated', q],
    ['éXXstrasse'], ...Array.from({ length: 12 }, (_, i) => [q + i]),
  ];
  const id = i => '20000000-0000-4000-8000-' + String(i).padStart(12, '0');
  for (const [i, terms] of [...fixtures, ['deleted ' + q], ['outside ' + q]].entries()) {
    await owner.query(`WITH added AS (
      INSERT INTO entries(id, collection_id, sign, deleted_at)
      SELECT $1,id,'L520x520S10000490x490', $2 FROM collections WHERE legacy_sgn=$3 RETURNING id
    ) INSERT INTO terms(entry_id,ordinal,term)
      SELECT id,n,term FROM added, unnest($4::text[]) WITH ORDINALITY AS f(term,n)`,
    [id(i), i === fixtures.length ? new Date() : null, i > fixtures.length ? 43 : 42, terms]);
  }
  for (const [limit, mode] of ['exact', 'prefix', 'contains'].entries()) {
    const expected = fixtures.map((terms, i) => {
      const key = terms[0].replace(spelling, q);
      return { id: id(i), rank: key === q ? 0 : key.startsWith(q) ? 1 : key.includes(q) ? 2 : 3 };
    }).filter(row => row.rank <= limit).sort((a, b) => a.rank - b.rank).map(row => row.id);
    let url = collection + '/search?' + new URLSearchParams({ q, mode });
    const actual = [];
    do {
      await page.goto(origin + url);
      assert.equal(await page.locator('h2').innerText(), 'Entries (' + expected.length + ')');
      const links = page.locator('main li a');
      assert.ok(await links.count() <= 12);
      if (!actual.length) assert.equal(await links.first().innerText(), spelling + ' · ' + q);
      assert.doesNotMatch(await page.locator('main').innerText(), /unrelated|outside|deleted/);
      actual.push(...await links.evaluateAll(nodes => nodes.map(a => a.pathname.split('/').pop())));
      const next = page.locator('[rel=next]');
      url = await next.count() ? collection + '/search' + await next.getAttribute('href') : null;
      assert.ok(actual.length <= expected.length);
    } while (url);
    assert.deepEqual(actual, expected);
  }
});

test('invalid searches are distinct from empty results and hidden Collections', async () => {
  const path = origin + collection + '/search';
  const empty = await fetch(path + '?q=missing');
  assert.equal(empty.status, 200);
  assert.match(await empty.text(), /No matching Entries/);
  for (const query of ['q=', 'q=%00', 'q=+', 'q=a&q=b', 'q=a&mode=unknown', 'q=a&page=0', 'q=' + 'a'.repeat(257)]) {
    const response = await fetch(path + '?' + query);
    assert.equal(response.status, 422, query);
  }
  const missing = await fetch(path.replace('000001/', '000009/') + '?q=Flower');
  assert.equal(missing.status, 404);
  const body = await missing.text();
  for (const suffix of ['3', '4', '5']) {
    const hidden = await fetch(path.replace('000001/', '00000' + suffix + '/') + '?q=Flower');
    assert.equal(hidden.status, 404);
    assert.equal(await hidden.text(), body);
  }
});

test('a slow search reports the time limit and leaves later reads usable', async () => {
  const path = origin + collection + '/search?mode=contains&q=low';
  await owner.query('BEGIN; LOCK TABLE terms IN ACCESS EXCLUSIVE MODE');
  try {
    const response = await fetch(path);
    assert.equal(response.status, 422);
    assert.match(await response.text(), /Search took too long/);
  } finally {
    await owner.query('ROLLBACK');
  }
  assert.match(await (await fetch(path)).text(), />Flower</);
});

test('search throttling honors the locale prefix and browser preferences', async () => {
  const headers = { 'x-forwarded-for': '192.0.2.19', 'accept-language': 'pt' };
  const path = collection.slice(3) + '/search';
  for (let i = 0; i < 90; i++) {
    const response = await fetch(origin + '/en' + path + '?q=', { headers });
    assert.equal(response.status, 422);
    await response.text();
  }
  for (const [prefix, locale] of [['/pt-br', 'pt-BR'], ['', 'pt']]) {
    const response = await fetch(origin + prefix + path, { headers, redirect: 'manual' });
    assert.equal(response.status, 429);
    assert.ok((await response.text()).includes('lang="' + locale + '"'));
  }
});
