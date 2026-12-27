import { fswquery } from '@sutton-signwriting/core/core.js';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { before, test } from 'node:test';
import { promisify } from 'node:util';
import { Client, Pool } from 'pg';
import { chromium } from 'playwright';
import { createApp } from '../dist/app.js';
import { httpsFixture } from '../support/login.js';
import { clickAndNavigate, enterAndNavigate } from '../support/navigation.js';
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

test('a reader can search by exact term without JavaScript and share the localized URL', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ ignoreHTTPSErrors: true, javaScriptEnabled: false });
  page.setDefaultTimeout(2500);
  await page.goto(origin + collection);
  assert.equal(await page.getByLabel('Word', { exact: true }).count(), 1);
  await page.getByLabel('Word', { exact: true }).fill('  FLOWER ');
  await page.getByLabel('Match').selectOption('exact');
  await clickAndNavigate(page.getByRole('button', { name: 'Search' }));
  assert.equal(await page.locator('main li a.open').innerText(), 'Flower');
  await page.locator('header summary').click();
  await clickAndNavigate(page.locator('[hreflang="pt-BR"]'));
  await page.reload();
  assert.match(await page.locator('h1').innerText(), /Pesquisar por palavra/);
  assert.equal(await page.getByLabel('Palavra', { exact: true }).inputValue(), '  FLOWER ');
  await clickAndNavigate(page.locator('main li a.open'));
  assert.match(new URL(page.url()).pathname, /entries\/10000000-0000-4000-8000-000000000001$/);
});

test('literal matches agree with a reference scan across modes and pages', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ ignoreHTTPSErrors: true, javaScriptEnabled: false });
  const q = 'é%_\\strasse';
  const spelling = 'E\u0301%_\\Straße';
  const fixtures = [
    ['other ' + spelling], [spelling + 's'], [spelling, spelling, 'unrelated', q],
    ['éXXstrasse'], ...Array.from({ length: 12 }, (_, i) => [q + i]),
  ];
  const id = i => '20000000-0000-4000-8000-' + String(i).padStart(12, '0');
  t.after(() => owner.query("DELETE FROM entries WHERE id = ANY($1)", [Array.from({ length: fixtures.length + 2 }, (_, i) => id(i))]));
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
      const links = page.locator('main li a.open');
      assert.ok(await links.count() <= 12);
      if (!actual.length) assert.equal(await links.first().innerText(), spelling + ' · ' + q);
      assert.doesNotMatch(await page.locator('main').innerText(), /unrelated|outside|deleted/);
      actual.push(...await links.evaluateAll(nodes => nodes.map(a => a.pathname.split('/').pop())));
      const next = page.locator('[rel=next]');
      url = await next.count() ? await next.getAttribute('href') : null;
      assert.ok(actual.length <= expected.length);
    } while (url);
    assert.deepEqual(actual, expected);
  }
});

test('invalid searches are distinct from empty results and hidden Collections', async () => {
  const path = origin + collection + '/search';
  const empty = await fetch(path + '?q=missing');
  assert.equal(empty.status, 200);
  const feedback = await empty.text();
  assert.match(feedback, /No matching Entries/);
  assert.match(feedback, /Edit search/);
  assert.match(feedback, /Browse all entries/);
  for (const query of ['q=', 'q=%00', 'q=+', 'q=a&q=b', 'q=a&mode=unknown', 'q=a&page=0', 'q=' + 'a'.repeat(257)]) {
    const response = await fetch(path + '?' + query);
    assert.equal(response.status, 422, query);
  }
  const long = '木'.repeat(257);
  const excessive = await fetch(path + '?q=' + encodeURIComponent(long));
  assert.equal(excessive.status, 422);
  assert.ok((await excessive.text()).includes(long));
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
    const feedback = await response.text();
    assert.match(feedback, /Search took too long/);
    assert.match(feedback, /value="low"/);
    assert.doesNotMatch(feedback, /Flower|No matching Entries/);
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

test('symbol controls locate variants in the sequence or passage without JavaScript', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ ignoreHTTPSErrors: true, javaScriptEnabled: false });
  page.setDefaultTimeout(2500);
  await page.goto(origin + collection);
  await clickAndNavigate(page.getByRole('link', { name: 'Search by symbol' }));
  await page.getByLabel('ISWA base').fill('100');
  await page.getByLabel('Fill').selectOption('1');
  await page.getByLabel('Rotation').selectOption('1');
  await page.getByLabel('Part').selectOption('spatial');
  await clickAndNavigate(page.getByRole('button', { name: 'Search' }));
  await page.reload();
  assert.equal(await page.getByLabel('Fill').inputValue(), '1');
  assert.equal(await page.getByLabel('Rotation').inputValue(), '1');
  assert.equal(await page.getByLabel('Part').inputValue(), 'spatial');
  assert.match(await page.locator('main li').innerText(), /Flower.*Passage 2/s);
  await page.getByLabel('Part').selectOption('sequence');
  await clickAndNavigate(page.getByRole('button', { name: 'Search' }));
  assert.match(await page.locator('main li').innerText(), /Flower.*Sign 1/s);
  assert.doesNotMatch(await page.locator('main li').innerText(), /Passage/);
});

const ocean = collection.replace(/1$/, '2');
test('indexed FSW queries agree with a per-sign scan of passages', async () => {
  const passages = [
    'AS10000S10011M550x550S10000490x490 M550x550S10011490x490',
    'AS10011S10000M550x550S10000495x495S10011490x490 S38700463x496 M550x550S10000496x490',
    'M550x550S10011490x490 M550x550S10000485x485',
    'AS15a10M550x550S10000490x490 M550x550S15a10490x490',
  ];
  const ids = [];
  for (const signtext of passages) {
    const { rows: [entry] } = await owner.query(
      'INSERT INTO entries(collection_id,signtext) SELECT id,$1 FROM collections WHERE legacy_sgn=43 RETURNING id',
      [signtext]);
    ids.push(entry.id);
  }
  const queries = ['QS15auu', 'QS15auuS10000', 'QAS15auuT', 'QS10000S10011', 'QAS10000S10011T', 'QAS10011TS100uu', 'QR100t105',
    'QS100uu490x490V5', 'QS10000490x490V0', 'QS100u1', 'QS10000oS10011', 'QT'];
  const cases = queries.map(q => ['type=query&q=' + q, q]);
  cases.push(['type=symbol&q=15a', 'QS15auu'], ['type=symbol&q=15a&part=sequence', 'QAS15auuT']);
  for (const [params, q] of cases) {
    const expected = passages.flatMap((passage, i) => passage.split(' ').flatMap((sign, n) =>
      fswquery.results(q, sign).length ? [ids[i] + '#signtext-' + (n + 1)] : []));
    const response = await fetch(origin + ocean + '/search?' + params);
    assert.equal(response.status, 200, q);
    const html = await response.text();
    assert.deepEqual([...html.matchAll(/entries\/([\da-f-]+)\?[^"]+(#signtext-\d+)/g)].map(m => m[1] + m[2]), expected.sort(), q);
    assert.ok(html.includes('Entries (' + new Set(expected.map(hit => hit.split('#')[0])).size + ')'));
  }
});

test('sign equality and derived queries keep selected options and position links', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ ignoreHTTPSErrors: true, javaScriptEnabled: false });
  page.setDefaultTimeout(2500);
  await page.goto(origin + collection);
  await clickAndNavigate(page.getByRole('link', { name: 'Search by sign', exact: true }));
  const sign = 'AS10011L520x520S10000490x490';
  await page.getByLabel('FSW sign').fill(sign);
  const submit = page.getByRole('button', { name: 'Search' });
  await clickAndNavigate(submit);
  assert.equal(await page.locator('a[href*="#sign-"]').count(), 1);
  assert.equal(await page.locator('a[href*="#signtext-"]').count(), 0);
  assert.equal(await page.getByLabel('Sequence').isVisible(), false);
  await page.getByLabel('Match').selectOption('structural');
  await clickAndNavigate(submit);
  assert.equal(await page.locator('a[href*="#signtext-"]').count(), 2);
  await page.getByLabel('Exact variants').check();
  await clickAndNavigate(submit);
  assert.equal(await page.locator('a[href*="#signtext-"]').count(), 1);
  await page.getByLabel('Sequence').check();
  await page.getByLabel('Locations').check();
  await clickAndNavigate(submit);
  await page.reload();
  assert.equal(await page.getByLabel('FSW sign').inputValue(), sign);
  for (const label of ['Sequence', 'Locations', 'Exact variants']) assert.ok(await page.getByLabel(label).isChecked());
  assert.equal(await page.locator('a[href*="#signtext-"]').count(), 0);
  await clickAndNavigate(page.getByRole('link', { name: 'Sign 1' }));
  assert.equal(await page.locator(':target').innerText(), sign);
});

test('a partial sign prompts for a complete FSW sign', async () => {
  const response = await fetch(origin + collection + '/search?type=sign&q=M520x520S10000490x490xyz');
  assert.equal(response.status, 422);
  assert.match(await response.text(), /complete FSW sign/);
});

test('a sign that overflows its signbox survives the SignMaker handoff for correction', async () => {
  const value = 'M520x520S10000519x519';
  const response = await fetch(origin + collection + '/search?type=sign', {
    method: 'POST', body: new URLSearchParams({ value }),
  });
  assert.equal(response.status, 422);
  const form = await response.text();
  assert.ok(form.includes('value="' + value + '"'));
  assert.doesNotMatch(form, /href="[^"]*M520x520S10000519x519/);
});

test('malformed, partial and excessive searches are rejected', async () => {
  const path = origin + collection + '/search?';
  for (const query of ['type=query&q=QS3ffuu', 'type=query&q=QS10000junk', 'type=query&q=QS10000%0A', 'type=query&q=Q',
    'type=query&q=QAS38b5fT', 'type=query&q=QR15at3ff', 'type=query&q=QS15auu249x490',
    'type=query&q=QR300t100', 'type=query&q=QS100uu490x490V999', 'type=query&q=QS00000oS10000',
    'type=query&q=Q' + 'S100uu'.repeat(17), 'type=query&q=QS10000&q=QS10011',
    'type=sign&mode=structural&q=M550x550' + 'S10000490x490'.repeat(17),
    'type=symbol&q=100&fill=6',
    'type=symbol&q=100&rotation=g', 'type=symbol&q=100&part=bad', 'type=query&q=QS100uu&mode=bad']) {
    const response = await fetch(path + query, { headers: { 'x-forwarded-for': '192.0.2.23' } });
    assert.equal(response.status, 422, query);
  }
});

test('search follows committed edits, reindexing, visibility changes and tombstones', async () => {
  const cid = collection.split('/').pop();
  const { rows: [{ id }] } = await owner.query(
    "INSERT INTO entries(collection_id,sign) VALUES ($1,'M550x550S10000460x460') RETURNING id", [cid]);
  const lookup = async q => {
    const response = await fetch(origin + collection + '/search?type=query&q=' + q);
    assert.equal(response.status, 200);
    return (await response.text()).includes('id="sign-1-' + id + '"');
  };
  const old = 'QS10000460x460V0';
  const current = 'QS10011460x460V0';
  await owner.query('BEGIN');
  await owner.query("UPDATE entries SET sign='M550x550S10011460x460' WHERE id=$1", [id]);
  assert.ok(await lookup(old));
  assert.ok(!await lookup(current));
  await owner.query('COMMIT');
  assert.ok(!await lookup(old));
  assert.ok(await lookup(current));
  await owner.query('SELECT reindex_collection($1)', [cid]);
  assert.ok(await lookup(current));
  await owner.query('UPDATE collections SET published=false WHERE id=$1', [cid]);
  try {
    assert.equal((await fetch(origin + collection + '/search?type=query&q=' + current)).status, 404);
  } finally {
    await owner.query('UPDATE collections SET published=true WHERE id=$1', [cid]);
  }
  await owner.query('UPDATE entries SET deleted_at=now() WHERE id=$1', [id]);
  assert.ok(!await lookup(current));
  await owner.query('SELECT reindex_collection($1)', [cid]);
  assert.ok(!await lookup(current));
});

test('structural search preserves sequence separators and options across pages', async t => {
  const sign = 'AS10011S00000L520x520S10000490x490';
  const { rows } = await owner.query(`INSERT INTO entries(collection_id,sign)
    SELECT $1,$2 FROM generate_series(1,13) RETURNING id`, [collection.split('/').pop(), sign]);
  t.after(() => owner.query('DELETE FROM entries WHERE id=ANY($1)', [rows.map(row => row.id)]));
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ ignoreHTTPSErrors: true, javaScriptEnabled: false });
  const path = origin + collection + '/search?type=sign&q=' + sign;
  await page.goto(path + '&mode=exact');
  await clickAndNavigate(page.locator('[rel=next]'));
  assert.equal(page.url(), path + '&mode=exact&page=2');
  assert.equal(await page.getByLabel('Match').inputValue(), 'exact');
  assert.equal(await page.getByRole('link', { name: 'Sign 1' }).count(), 1);
  const response = await page.goto(path + '&mode=structural&sequence=1&locations=1');
  assert.equal(response.status(), 200);
  assert.equal(await page.locator('h2').innerText(), 'Entries (13)');
  assert.equal(await page.locator('main li').count(), 12);
  await clickAndNavigate(page.locator('[rel=next]'));
  assert.equal(await page.locator('main li').count(), 1);
  assert.equal(await page.getByLabel('Match').inputValue(), 'structural');
  assert.ok(await page.getByLabel('Sequence').isChecked());
  assert.ok(await page.getByLabel('Locations').isChecked());
  const original = page.url();
  assert.equal(original, origin + collection + '/search?type=sign&q=' + sign + '&mode=structural&sequence=1&locations=1&page=2');
  await clickAndNavigate(page.getByRole('link', { name: 'Symbol frequency' }));
  const counts = () => page.locator('tbody tr').allInnerTexts();
  assert.deepEqual(await counts(), ['Spatial\tS100\t13\t13', 'Sequence\tS100\t13\t13']);
  const report = page.url();
  await clickAndNavigate(page.locator('tbody tr').first().getByRole('link'));
  await clickAndNavigate(page.locator('[rel=next]'));
  assert.equal(await page.locator('main li').count(), 1);
  await page.locator('header summary').click();
  await clickAndNavigate(page.locator('[hreflang="pt-BR"]'));
  assert.equal(page.url(), original.replace('/en/', '/pt-BR/') + '&frequency=base&returnPage=2&focus=spatial.S100');
  assert.equal(await page.locator('[name=q]').inputValue(), sign);
  assert.equal(await page.locator('[name=mode]').inputValue(), 'structural');
  assert.ok(await page.locator('[name=sequence]').isChecked());
  await page.locator('header summary').click();
  await clickAndNavigate(page.locator('[hreflang="en"]'));
  const last = rows.map(row => row.id).sort().at(-1);
  await clickAndNavigate(page.getByRole('link', { name: 'Sign 1' }));
  assert.equal(await page.locator(':target').innerText(), sign);
  await clickAndNavigate(page.getByRole('link', { name: 'Back to results' }));
  assert.equal(await page.locator(':target').innerText(), 'Sign 1');
  for (const name of ['Reader', 'Columns', 'Cards']) {
    await clickAndNavigate(page.getByRole('link', { name, exact: true }));
    const options = new URL(page.url()).searchParams;
    assert.equal(options.get('selected'), last);
    assert.equal(options.get('hit'), 'sign-1');
    assert.equal(options.get('page'), '2');
    assert.equal(options.get('returnPage'), '2');
    assert.equal(options.get('focus'), 'spatial.S100');
    assert.equal(options.get('q'), sign);
  }
  await clickAndNavigate(page.getByRole('link', { name: 'Back to search results' }));
  assert.equal(page.url(), original);
  await owner.query("UPDATE entries SET sign='M550x550S10011490x490' WHERE id=$1", [rows[0].id]);
  await owner.query('UPDATE entries SET deleted_at=now() WHERE id=$1', [rows[1].id]);
  await page.goto(report);
  assert.deepEqual(await counts(), ['Spatial\tS100\t11\t11', 'Sequence\tS100\t11\t11']);
});

test('a broad sign query asks for a narrower pattern without returning partial results', async t => {
  const { rows } = await owner.query(`INSERT INTO entries(collection_id,signtext)
    SELECT $1,trim(repeat('M550x550S10011490x490 ',64)) FROM generate_series(1,79) RETURNING id`,
  [collection.split('/').pop()]);
  t.after(() => owner.query('DELETE FROM entries WHERE id=ANY($1)', [rows.map(row => row.id)]));
  for (const query of ['type=query&q=QS10011', 'type=sign&q=M550x550S10011490x490&mode=structural']) {
    const response = await fetch(origin + collection + '/search?' + query);
    assert.equal(response.status, 422);
    const feedback = await response.text();
    assert.match(feedback, /more specific pattern/);
    assert.ok(feedback.includes(new URLSearchParams(query).get('q')));
    assert.ok(!rows.some(row => feedback.includes(row.id)));
  }
});

async function frequencyBrowser(t) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ ignoreHTTPSErrors: true, javaScriptEnabled: false, extraHTTPHeaders: { 'x-forwarded-for': '192.0.2.83' } });
  page.setDefaultTimeout(2500);
  return page;
}

async function openFrequency(t) {
  const page = await frequencyBrowser(t);
  await page.goto(origin + collection + '/search?q=Flo&mode=prefix');
  await clickAndNavigate(page.getByRole('link', { name: 'Symbol frequency' }));
  return page;
}

test('frequency counts all occurrences once per matching Entry across spellings and fields', async t => {
  const page = await openFrequency(t);
  const counts = () => page.locator('tbody tr').allInnerTexts();
  assert.deepEqual(await counts(), ['Spatial\tS100\t3\t1', 'Sequence\tS100\t1\t1', 'Spatial\tS387\t1\t1']);
  await clickAndNavigate(page.getByRole('link', { name: 'Complete symbol' }));
  assert.deepEqual(await counts(), ['Spatial\tS10000\t2\t1', 'Spatial\tS10011\t1\t1',
    'Sequence\tS10011\t1\t1', 'Spatial\tS38700\t1\t1']);
});

test('drill from group to rotation and remove constraints without JavaScript', async t => {
  const page = await openFrequency(t);
  const follow = name => clickAndNavigate(page.getByRole('link', { name, exact: true }));
  await follow('ISWA group');
  const choose = async (code, occurrences) => {
    const row = page.locator('tbody tr').filter({ hasText: 'Spatial' }).filter({ hasText: code });
    assert.equal(await row.innerText(), 'Spatial\t' + code + '\t' + occurrences + '\t1');
    await clickAndNavigate(row.getByRole('link'));
  };
  await choose('G100', 3);
  assert.equal(await page.getByRole('link', { name: 'Complete symbol' }).count(), 0);
  await follow('Clear symbol filters');
  await choose('G100', 3);
  await choose('S100', 3);
  await choose('0', 2);
  await choose('0', 2);
  assert.equal(await page.locator('main li a.open').innerText(), 'Flower · Flor');
  await follow('Passage 1');
  assert.equal(await page.locator(':target').innerText(), 'L520x520S10000490x490');
  await follow('Back to results');
  assert.equal(await page.locator(':focus').innerText(), 'Passage 1');
  await follow('Remove Rotation');
  assert.equal(await page.locator('tbody tr').count(), 1);
  await follow('ISWA group G100');
  assert.equal(await page.locator('tbody tr').innerText(), 'Spatial\tS100\t3\t1');
  await follow('Back to search results');
  assert.equal(page.url(), origin + collection + '/search?q=Flo&mode=prefix');
});

test('invalid frequency views and occurrence constraints are rejected', async () => {
  const headers = { 'x-forwarded-for': '192.0.2.85' };
  for (const query of ['frequency=base', 'q=Flor&frequency=bad', 'q=Flor&focus=spatial.S100',
    'q=Flor&frequency=group&focus=spatial.G101', 'q=Flor&frequency=base&focus=sequence.S00000',
    'q=Flor&frequency=symbol&focus=any.S10000', 'q=Flor&frequency=symbol&returnPage=0']) {
    const response = await fetch(origin + collection + '/search?' + query, { headers });
    assert.equal(response.status, 422, query);
    assert.match(await response.text(), /Check the frequency/);
  }
});

test('complete symbol pages preserve symbol options and narrow by part', async t => {
  const passage = Array.from('0123456789abc', r => 'M550x550S1000' + r + '490x490').join(' ');
  const { rows: [entry] } = await owner.query(`INSERT INTO entries(collection_id, signtext)
    VALUES ($1, $2) RETURNING id`, [collection.split('/').pop(), 'AS10011' + passage]);
  t.after(() => owner.query('DELETE FROM entries WHERE id=$1', [entry.id]));
  const page = await frequencyBrowser(t);
  const original = origin + collection + '/search?type=symbol&q=100&fill=1&rotation=1&part=sequence';
  await page.goto(original);
  await clickAndNavigate(page.getByRole('link', { name: 'Symbol frequency' }));
  await clickAndNavigate(page.getByRole('link', { name: 'Complete symbol' }));
  assert.equal(await page.locator('tbody tr').first().innerText(), 'Spatial\tS10000\t3\t2');
  await clickAndNavigate(page.locator('[rel=next]'));
  await clickAndNavigate(page.getByRole('link', { name: 'Spatial Complete symbol S10011' }));
  assert.equal(await page.locator('main li').count(), 1);
  assert.match(await page.locator('main li').innerText(), /Flower/);
  await clickAndNavigate(page.getByRole('link', { name: 'Back to search results' }));
  assert.equal(page.url(), original);
});

test('unprefixed searches redirect to canonical forms and results in the negotiated locale', async () => {
  const path = collection.slice(3) + '/search';
  for (const suffix of ['', '?type=sign', '?type=symbol', '?type=query', '?q=A%2B%26&mode=exact&page=2']) {
    const response = await fetch(origin + path + suffix + (suffix ? '&' : '?') + 'token=private', {
      redirect: 'manual', headers: { 'accept-language': 'pt-BR', 'x-forwarded-for': '192.0.2.48' },
    });
    assert.equal(response.status, 302);
    assert.equal(response.headers.get('location'), '/pt-BR' + path + suffix);
  }
});

test('search previews belong to the active result set and restore the matched position', async () => {
  const eid = '10000000-0000-4000-8000-000000000001';
  const query = '?type=symbol&q=100&selected=' + eid + '&layout=reader';
  const path = origin + collection + '/search';
  const headers = { 'x-forwarded-for': '192.0.2.71' };
  const response = await fetch(path + query, { headers });
  const html = await response.text();
  assert.ok(html.includes('/entries/' + eid + '/signtext.svg'));
  const href = html.match(/href="([^"]+#signtext-2)"/)[1].replaceAll('&amp;', '&');
  const detail = await (await fetch(origin + href)).text();
  assert.ok(detail.includes('/search' + query.replaceAll('&', '&amp;') + '&amp;hit=signtext-2#signtext-2-' + eid));
  assert.equal((await fetch(path + query + '&hit=signtext-64', { headers })).status, 404);
  const missing = await fetch(path + '?q=absent&layout=reader&selected=' + eid, { headers });
  assert.equal(missing.status, 404);
  assert.ok(!(await missing.text()).includes(eid));
});

test('word search filters distinct Entries by topic and sorts by preferred term before paging', async t => {
  const { rows } = await owner.query(`INSERT INTO entries(collection_id,topic,sign)
    SELECT $1,CASE WHEN n=15 THEN 'Other' ELSE 'Garden' END,'M520x520S10000490x490'
    FROM generate_series(1,15) n RETURNING id`, [collection.split('/').pop()]);
  const ids = rows.map(row => row.id);
  t.after(() => owner.query('DELETE FROM entries WHERE id=ANY($1)', [ids]));
  await owner.query(`INSERT INTO terms(entry_id,ordinal,term,language)
    SELECT id,ordinal,term,language FROM unnest($1::uuid[]) WITH ORDINALITY AS e(id,n),
    LATERAL (VALUES (1,'Red rose ' || chr(64+n::int),'en'), (2,'Rosa ' || chr(80-n::int),'pt'),
      (3,'Red rose ' || chr(64+n::int),'en')) t(ordinal,term,language)`, [ids]);
  const page = await frequencyBrowser(t);
  await page.goto(origin + collection + '?topic=Garden&sort=asc&spoken=pt');
  await page.getByLabel('Word', { exact: true }).fill('red rose');
  await page.getByLabel('Match').selectOption('prefix');
  await clickAndNavigate(page.getByRole('button', { name: 'Search', exact: true }));
  assert.equal(await page.locator('h2').innerText(), 'Entries (14)');
  const hits = page.locator('li a.open');
  assert.equal(await hits.count(), 12);
  assert.equal(await hits.first().innerText(), 'Rosa B · Red rose N');
  await clickAndNavigate(page.locator('[rel=next]'));
  assert.deepEqual(await hits.allInnerTexts(), ['Rosa N · Red rose B', 'Rosa O · Red rose A']);
  await page.locator('.result-filters summary').click();
  await page.getByLabel('Term language').selectOption('en');
  await clickAndNavigate(page.getByRole('button', { name: 'Show terms' }));
  assert.equal(await hits.first().innerText(), 'Red rose A');

  await page.goto(page.url() + '&page=3');
  await clickAndNavigate(page.getByRole('link', { name: 'First page' }));
  assert.equal(await hits.first().innerText(), 'Red rose A');
  assert.equal(await page.locator('h2').innerText(), 'Entries (14)');
  await page.locator('.result-filters summary').click();
  await clickAndNavigate(page.getByRole('link', { name: 'Clear topic' }));
  assert.equal(await page.locator('h2').innerText(), 'Entries (15)');
  assert.deepEqual(Object.fromEntries(new URL(page.url()).searchParams),
    { q: 'red rose', mode: 'prefix', spoken: 'en', sort: 'asc' });

  await page.goto(origin + collection + '/search?q=red+rose&mode=prefix&spoken=ar');
  assert.match(await page.getByRole('listitem').first().innerText(), /No term in Arabic/);

  // Preserve the implicit English order even when Portuguese would reverse it.
  await page.goto(origin + collection + '/search?q=red+rose&mode=prefix&topic=Garden&sort=asc&page=2');
  await clickAndNavigate(hits.first());
  await page.locator('header summary').click();
  await clickAndNavigate(page.locator('[hreflang="pt-BR"]'));
  await clickAndNavigate(page.locator('[rel=up]'));
  assert.equal(await page.locator('li:has([aria-current]) a.open').innerText(), 'Red rose M');
  assert.equal(new URL(page.url()).searchParams.get('page'), '2');
});

async function* searchPages(t, client) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const javaScriptEnabled of [false, true]) {
    for (const [width, height] of [[390, 844], [768, 1024], [1440, 900]]) {
      const page = await browser.newPage({
        ignoreHTTPSErrors: true, javaScriptEnabled, viewport: { width, height }, hasTouch: width < 1000,
        extraHTTPHeaders: { 'x-forwarded-for': '192.0.2.' + client++ },
      });
      page.setDefaultTimeout(4000);
      yield { page, javaScriptEnabled };
      await page.close();
    }
  }
}

test('localized prefix searches return to page two through Split and browser Back in every layout', async t => {
  const topic = 'Chá & café ' + '花'.repeat(70);
  const { rows } = await owner.query(`WITH added AS (
    INSERT INTO entries(collection_id, topic, sign)
    SELECT $1,$2,'M520x520S10000490x490' FROM generate_series(1,14) RETURNING id
  ) INSERT INTO terms(entry_id,ordinal,term,language)
    SELECT id,1,'Tea ' || chr(64+row_number() OVER ()::int),'pt' FROM added RETURNING entry_id`,
  [collection.split('/').pop(), topic]);
  t.after(() => owner.query('DELETE FROM entries WHERE id=ANY($1)', [rows.map(row => row.entry_id)]));
  for await (const { page } of searchPages(t, 100)) {
    const filters = { spoken: 'pt', topic, sort: 'desc' };
    await page.goto(origin + collection + '?' + new URLSearchParams(filters));
    const word = page.getByRole('textbox');
    await word.fill('Tea');
    await page.getByLabel('Match').selectOption('prefix');
    await enterAndNavigate(word);
    await clickAndNavigate(page.locator('[rel=next]'));
    const hits = page.locator('li a.open');
    for (const [index, locale, layout] of [[1, 'pt-BR', 'reader'], [2, 'ar', 'columns'], [0, 'en', 'cards']]) {
      await page.locator('header summary').click();
      await clickAndNavigate(page.locator('[hreflang="' + locale + '"]'));
      await page.locator('.layouts a').nth(index).press('Enter');
      await page.waitForURL(url => (url.searchParams.get('layout') ?? 'cards') === layout);
      const check = async () => {
        const url = new URL(page.url());
        assert.ok(url.pathname.startsWith('/' + locale + '/'));
        for (const [name, value] of Object.entries({ ...filters, q: 'Tea', mode: 'prefix', page: '2' })) {
          assert.equal(url.searchParams.get(name), value);
        }
        assert.equal(url.searchParams.get('layout') ?? 'cards', layout);
        assert.deepEqual((await hits.allTextContents()).map(term => term.trim()), ['Tea B', 'Tea A']);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      };
      await check();
      if (index === 1) {
        await page.locator("li a[href$='#preview']").first().click();
        await page.waitForURL(/#preview$/);
      }
      const open = index === 1 ? page.locator('#preview .primary') : hits.first();
      await open.focus();
      await open.press('Enter');
      await page.waitForURL(/entries\//);
      await page.goBack();
      await check();
      await clickAndNavigate(open);
      await clickAndNavigate(page.locator('[rel=up]'));
      await check();
      assert.equal(new URL(page.url()).hash, '#' + await page.locator('li:has([aria-current])').getAttribute('id'));
    }
    for (const locale of ['pt-BR', 'ar', 'en']) {
      const path = origin + '/' + locale + collection.slice(3);
      const response = await page.goto(path + '/search?q=Tea&mode=prefix&page=0');
      assert.equal(response.status(), 422);
      assert.ok(await page.getByRole('alert').isVisible());
      assert.equal(await word.inputValue(), 'Tea');
      assert.ok(await word.evaluate(el => el === document.activeElement));
      await word.fill('absent');
      await enterAndNavigate(word);
      const feedback = page.getByRole('status');
      assert.ok(await feedback.isVisible());
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await feedback.getByRole('link').first().click();
      await page.waitForURL(/#word$/);
      assert.ok(await word.evaluate(el => el === document.activeElement));
      await clickAndNavigate(feedback.getByRole('link').last());
      assert.equal(page.url(), path);
    }
  }
});

test('inline Sign, Symbol and Query return to the late passage hit in localized results', async t => {
  const target = 'AS10011S00000M550x550S15a10490x490';
  const late = 'M550x550S10000490x490 '.repeat(63) + target;
  const { rows } = await owner.query(`WITH added AS (
    INSERT INTO entries(collection_id, topic, sign, signtext)
    SELECT $1, CASE WHEN n <= 13 THEN 'Tea' END, 'AS15a10M550x550S10000490x490', $2
    FROM generate_series(1,14) n RETURNING id, topic
  ) INSERT INTO terms(entry_id,ordinal,term,language)
    SELECT id,1,CASE WHEN topic IS NULL THEN 'Other' ELSE 'Tea ' || chr(64+row_number() OVER (PARTITION BY topic)::int) END,'pt'
    FROM added RETURNING entry_id`, [collection.split('/').pop(), late]);
  t.after(() => owner.query('DELETE FROM entries WHERE id=ANY($1)', [rows.map(row => row.entry_id)]));
  for await (const { page, javaScriptEnabled } of searchPages(t, 130)) {
    const filters = { spoken: 'pt', topic: 'Tea', sort: 'desc' };
    await page.goto(origin + collection + '?' + new URLSearchParams(filters));
    for (const criteria of [
      { type: 'symbol', q: '15a', fill: '1', rotation: '0', part: 'any' },
      { type: 'query', q: 'QS15auu' },
      { type: 'sign', q: target, mode: 'structural', sequence: '1', locations: '1', variants: '1' },
    ]) {
      const { type } = criteria;
      await clickAndNavigate(page.locator('nav a[href*="type=' + type + '"]').first());
      const input = page.getByRole('textbox');
      assert.match(await input.evaluate(el => el.ariaDescribedByElements[0].innerText),
        type === 'sign' ? /M520x520S10000490x490/ : /15a/);
      await input.fill(criteria.q);
      if (type === 'sign') {
        await page.getByLabel('Match').selectOption('structural');
        for (const label of ['Sequence', 'Locations', 'Exact variants']) await page.getByLabel(label).check();
      } else if (type === 'symbol') {
        for (const name of ['fill', 'rotation', 'part']) await page.locator('[name=' + name + ']').selectOption(criteria[name]);
      }
      await enterAndNavigate(input);
      await page.locator('.result-filters summary').click();
      await clickAndNavigate(page.getByRole('button', { name: 'Filter', exact: true }));
      await clickAndNavigate(page.locator('[rel=next]'));
      const hit = page.locator('li a[href$="#signtext-64"]');
      for (const [index, locale] of [[1, 'pt-BR'], [2, 'ar'], [0, 'en']]) {
        await page.locator('header summary').click();
        await clickAndNavigate(page.locator('[hreflang="' + locale + '"]'));
        await clickAndNavigate(page.locator('.layouts a').nth(index));
        const check = async () => {
          const url = new URL(page.url());
          assert.ok(url.pathname.startsWith('/' + locale + '/'));
          for (const [key, value] of Object.entries({ ...filters, ...criteria, page: '2' })) {
            assert.equal(url.searchParams.get(key), value, key);
          }
          assert.equal(url.searchParams.get('layout') ?? 'cards', ['cards', 'reader', 'columns'][index]);
          if (index !== 1) assert.equal(url.searchParams.get('hit'), 'signtext-64');
          assert.equal((await page.locator('li a.open').innerText()).trim(), 'Tea A');
          assert.equal(await page.locator('li a[href$="#sign-1"]').count(), type === 'symbol' ? 1 : 0);
          assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        };
        await check();
        await hit.press('Enter');
        await page.waitForURL(/#signtext-64$/);
        assert.equal(await page.locator(':focus').textContent(), target);
        await page.goBack();
        await check();
        await clickAndNavigate(hit);
        await clickAndNavigate(page.locator('[rel=up]'));
        await check();
        assert.equal(new URL(page.url()).hash, '#' + await hit.getAttribute('id'));
        assert.ok(await hit.evaluate(el => el === document.activeElement));
      }
      const reader = page.getByRole('link', { name: 'Reader', exact: true });
      await clickAndNavigate(reader);
      const preview = page.locator('#preview');
      if (javaScriptEnabled) await preview.press('Escape');
      else await preview.getByRole('link', { name: 'Back to results' }).click();
      await page.waitForURL(url => url.hash.startsWith('#signtext-64-'));
      assert.ok(await hit.evaluate(el => el === document.activeElement));
      await reader.click();
      await page.waitForURL(/#preview$/);
      await clickAndNavigate(preview.getByRole('link', { name: 'Open Entry', exact: true }));
      assert.equal(new URL(page.url()).hash, '#signtext-64');
      await clickAndNavigate(page.locator('[rel=up]'));
      assert.ok(await hit.evaluate(el => el === document.activeElement));
      await clickAndNavigate(page.getByRole('link', { name: 'Cards', exact: true }));
    }
  }
});

test('localized Sign, Symbol and Query forms distinguish correction from empty results', async t => {
  for await (const { page } of searchPages(t, 150)) {
    for (const [locale, symbol, query, sign, none] of [
      ['pt-BR', /Confira a base ISWA/, /consulta FSW completa/, /sinal FSW completo/, /Nenhuma entrada correspondente/],
      ['ar', /تحقق من قاعدة ISWA/, /استعلام FSW كاملًا/, /إشارة FSW كاملة/, /لا توجد مداخل مطابقة/],
      ['en', /Check the ISWA base/, /complete FSW query/, /complete FSW sign/, /No matching Entries/],
    ]) {
      const path = origin + '/' + locale + collection.slice(3);
      for (const [type, invalid, empty, hint] of [
        ['symbol', '3ff', '15a', symbol], ['query', 'QS15auu!', 'QS15auu', query],
        ['sign', 'M550x550S15a10490x490!', 'M550x550S15a10490x490', sign],
      ]) {
        const response = await page.goto(path + '/search?type=' + type + '&q=' + invalid);
        assert.equal(response.status(), 422);
        const input = page.getByRole('textbox');
        assert.match(await input.evaluate(el => el.ariaDescribedByElements[0].innerText), hint);
        assert.equal(await input.inputValue(), invalid);
        assert.ok(await input.evaluate(el => el === document.activeElement));
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        await input.fill(empty);
        await enterAndNavigate(input);
        const feedback = page.getByRole('status');
        assert.match(await feedback.innerText(), none);
        await feedback.getByRole('link').first().click();
        await page.waitForURL(url => url.hash === '#' + type);
        assert.ok(await input.evaluate(el => el === document.activeElement));
        await clickAndNavigate(feedback.getByRole('link').last());
        assert.equal(page.url(), path);
      }
    }
  }
});

test('each structural option excludes only the corresponding difference in a passage', async t => {
  const signs = [
    'AS10011S00000M550x550S15a10490x490',
    'AS10011M550x550S15a10490x490',
    'AS10011S00000M550x550S15a10450x490',
    'AS10011S00000M550x550S15a00490x490',
  ];
  const { rows: [entry] } = await owner.query(
    'INSERT INTO entries(collection_id, signtext) VALUES ($1,$2) RETURNING id',
    [collection.split('/').pop(), signs.join(' ')]);
  t.after(() => owner.query('DELETE FROM entries WHERE id=$1', [entry.id]));
  const path = origin + collection + '/search?type=sign&q=' + signs[0];
  for (const [mode, expected] of [
    ['exact', [1]], ['structural', [1, 2, 3, 4]], ['structural&sequence=1', [1, 3, 4]],
    ['structural&locations=1', [1, 2, 4]], ['structural&variants=1', [1, 2, 3]],
  ]) {
    const response = await fetch(path + '&mode=' + mode, { headers: { 'x-forwarded-for': '192.0.2.180' } });
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.deepEqual([...html.matchAll(/#signtext-(\d+)"/g)].map(match => Number(match[1])), expected, mode);
  }
});

test('SignMaker returns to the search field and waits for explicit submission', async t => {
  const original = 'AS10011L520x520S10000490x490';
  const edited = 'AS10011R520x520S10000490x490';
  for await (const { page, javaScriptEnabled } of searchPages(t, 170)) {
    if (!javaScriptEnabled) continue;
    for (const [locale, cancel, accept] of [
      ['en', 'Cancel', 'Accept'], ['pt-BR', 'Cancelar', 'Aceitar'], ['ar', 'إلغاء', 'قبول'],
    ]) {
      const path = origin + '/' + locale + collection.slice(3) + '/search?type=sign';
      await page.goto(path);
      const input = page.getByRole('textbox');
      await input.fill(original);
      await page.locator('[name=mode]').selectOption('structural');
      await page.locator('[name=sequence]').check();
      const launch = page.getByRole('button', { name: 'SignMaker' });
      for (const [action, expected] of [[cancel, original], [accept, edited]]) {
        await launch.press('Enter');
        const dialog = page.getByRole('dialog');
        await dialog.locator('#lane').selectOption('R');
        await dialog.getByRole('button', { name: action, exact: true }).click();
        await dialog.waitFor({ state: 'hidden' });
        assert.equal(page.url(), path);
        assert.equal(await input.inputValue(), expected);
        assert.equal(await page.locator('[name=mode]').inputValue(), 'structural');
        assert.ok(await page.locator('[name=sequence]').isChecked());
        assert.ok(await launch.evaluate(el => el === document.activeElement));
      }
      await enterAndNavigate(input);
      assert.equal(new URL(page.url()).searchParams.get('q'), edited);
      await page.locator('a[href$="#sign-1"]').waitFor();
    }
  }
});

test('frequency recovers from a deleted selection and an empty report page', async t => {
  const { rows: [entry] } = await owner.query(`WITH added AS (
    INSERT INTO entries(collection_id,sign) VALUES ($1,'M520x520S10011490x490') RETURNING id
  ) INSERT INTO terms(entry_id,ordinal,term) SELECT id,1,'Transient' FROM added RETURNING entry_id`,
  [collection.split('/').pop()]);
  t.after(() => owner.query('DELETE FROM entries WHERE id=$1', [entry.entry_id]));
  const page = await frequencyBrowser(t);
  const report = origin + collection + '/search?q=Transient&frequency=base';
  await page.goto(report + '&page=2');
  const feedback = page.getByRole('status');
  assert.ok(await feedback.isVisible());
  await clickAndNavigate(feedback.getByRole('link'));
  await clickAndNavigate(page.getByRole('link', { name: 'Spatial ISWA base S100' }));
  assert.equal(await page.getByRole('link', { name: 'Sign 1' }).count(), 1);
  await owner.query('UPDATE entries SET deleted_at=now() WHERE id=$1', [entry.entry_id]);
  await page.reload();
  assert.equal(await page.getByText('No matching Entries on this page.', { exact: false }).count(), 1);
  assert.ok(await feedback.evaluate(el => el === document.activeElement));
  assert.equal(await page.getByRole('link', { name: 'Sign 1' }).count(), 0);
  await clickAndNavigate(page.getByRole('link', { name: 'Remove ISWA group' }));
  assert.ok(await feedback.isVisible());
  assert.equal(await page.getByRole('link', { name: 'Spatial ISWA base S100' }).count(), 0);
});

test('localized frequency keeps the originating page separate from focused positions through Split', async t => {
  const repeated = 'AS10011S00000M550x550S10000490x490S10000510x510';
  const { rows } = await owner.query(`WITH added AS (
    INSERT INTO entries(collection_id,topic,sign,signtext)
    SELECT $1,CASE WHEN n<=25 THEN 'Garden' END,$2,'M550x550S15a10490x490 ' || $2
    FROM generate_series(1,26) n RETURNING id
  ) INSERT INTO terms(entry_id,ordinal,term,language)
    SELECT id,1,'Petal','en' FROM added RETURNING entry_id`, [collection.split('/').pop(), repeated]);
  const ids = rows.map(row => row.entry_id);
  t.after(() => owner.query('DELETE FROM entries WHERE id=ANY($1)', [ids]));
  await owner.query(`INSERT INTO terms(entry_id,ordinal,term,language)
    SELECT id,2,'Pétala','pt' FROM unnest($1::uuid[]) id`, [ids]);
  for await (const { page, javaScriptEnabled } of searchPages(t, 190)) {
    for (const [locale, frequency, spatial, columns, back, invalid, empty] of [
      ['en', 'Symbol frequency', 'Spatial', 'Columns', 'Back to search results', 'Check the frequency', 'No matching Entries'],
      ['pt-BR', 'Frequência de símbolos', 'Espacial', 'Colunas', 'Voltar aos resultados', 'Verifique a visualização', 'Nenhuma entrada'],
      ['ar', 'تكرار الرموز', 'الموضع', 'أعمدة', 'العودة إلى نتائج البحث', 'تحقق من عرض التكرار', 'لا توجد مداخل'],
    ]) {
      const path = origin + collection.replace('/en/', '/' + locale + '/') +
        '/search?q=Pet&mode=prefix&spoken=pt&topic=Garden&sort=desc&page=3';
      const error = await page.goto(path + '&frequency=base&focus=spatial.G101');
      assert.equal(error.status(), 422);
      assert.ok((await page.getByRole('alert').innerText()).includes(invalid));
      assert.equal(await page.locator(':focus').inputValue(), 'Pet');
      await page.goto(path + '&frequency=base&focus=sequence.S15a');
      const status = page.getByRole('status');
      assert.ok((await status.innerText()).includes(empty));
      assert.ok(await status.evaluate(el => el === document.activeElement));
      await page.goto(path);
      const link = name => page.getByRole('link', { name, exact: true });
      await clickAndNavigate(link(frequency));
      const rows = page.getByRole('row').filter({ has: page.getByRole('link') });
      assert.deepEqual((await rows.allInnerTexts()).map(text => text.split('\t').slice(1)),
        [['S100', '100', '25'], ['S100', '50', '25'], ['S15a', '25', '25']]);
      const choice = rows.filter({ hasText: spatial }).filter({ hasText: 'S100' }).getByRole('link');
      assert.ok((await choice.boundingBox()).height >= 44);
      await choice.press('Enter');
      await page.waitForURL(/focus=spatial.S100$/);
      await clickAndNavigate(page.locator('[rel=next]'));
      await link(columns).click();
      await page.waitForURL(url => url.searchParams.get('layout') === 'columns');
      const positions = page.locator('li a[href*="#sign"]');
      assert.equal(await positions.count(), 24);
      assert.equal(await page.locator('li a.open').first().innerText(), 'Pétala · Petal');
      const hit = page.locator('li a[href$="#signtext-2"]').first();
      const drill = page.url();
      await hit.press('Enter');
      await page.waitForURL(/#signtext-2$/);
      assert.equal(await page.locator(':focus').innerText(), repeated);
      await page.goBack();
      assert.equal(page.url(), drill);
      if (javaScriptEnabled) await page.waitForFunction(id => document.activeElement.id === id, await hit.getAttribute('id'));
      await clickAndNavigate(hit);
      await clickAndNavigate(page.locator('[rel=up]'));
      assert.ok(await hit.evaluate(el => el === document.activeElement));
      const options = new URL(page.url()).searchParams;
      assert.equal(options.get('page'), '2');
      assert.equal(options.get('returnPage'), '3');
      assert.equal(options.get('focus'), 'spatial.S100');
      assert.equal(options.get('layout'), 'columns');
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await clickAndNavigate(link(back));
      assert.equal(page.url(), path + '&layout=columns');
    }
  }
});

test('frequency restores the original Reader position after opening a different position', async t => {
  const page = await frequencyBrowser(t);
  const id = '10000000-0000-4000-8000-000000000001';
  const path = origin + collection + '/search?type=symbol&q=100&spoken=ar&selected=' + id + '&layout=reader&hit=signtext-2';
  await page.goto(path);
  await clickAndNavigate(page.getByRole('link', { name: 'Symbol frequency' }));
  await clickAndNavigate(page.getByRole('link', { name: 'Sequence ISWA base S100' }));
  const card = page.getByRole('listitem');
  assert.match(await card.innerText(), /Flor · Flower/);
  assert.match(await card.innerText(), /No term in Arabic/);
  await clickAndNavigate(page.getByRole('link', { name: 'Sign 1' }));
  await clickAndNavigate(page.locator('[rel=up]'));
  assert.equal(await page.locator(':focus').innerText(), 'Sign 1');
  await clickAndNavigate(page.getByRole('link', { name: 'Back to search results' }));
  assert.equal(page.url(), path + '#signtext-2-' + id);
  assert.equal(await page.locator(':focus').innerText(), 'Passage 2');
});

test('the first sign is above the fold after the collection summary, search and layout choices', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const [width, height] of [[390, 844], [1440, 900]]) {
    const page = await browser.newPage({ javaScriptEnabled: false, ignoreHTTPSErrors: true, viewport: { width, height } });
    for (const locale of ['en', 'ar']) {
      for (const suffix of ['', '/search?q=Flower']) {
        await page.goto(origin + collection.replace('/en/', '/' + locale + '/') + suffix);
        await page.evaluate(() => document.fonts.ready);
        const top = async selector => (await page.locator(selector).first().boundingBox()).y;
        const sign = await page.locator('.open .sign').first().boundingBox();
        assert.ok(sign.y >= 0 && sign.y + sign.height <= height, page.url());
        assert.ok(await top('h2') < await top('#word'));
        assert.ok(await top('#word') < await top('.layouts'));
        assert.ok(await top('.layouts') < await top('.open'));
        assert.match(await page.locator('main').innerText(), /Libras/);
        assert.equal(await page.locator('.modes [aria-current]').getAttribute('href'), collection.replace('/en/', '/' + locale + '/') + '/search');
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      }
    }
    await page.close();
  }
});

test('advanced search describes what to enter alongside the literal examples', async () => {
  for (const [mode, help] of [['symbol', 'three-character code'], ['sign', 'one whole sign'], ['query', 'Start with Q']]) {
    const html = await (await fetch(origin + collection + '/search?type=' + mode)).text();
    const example = html.match(/id="search-example">([\s\S]*?)<\/div>/)[1];
    assert.ok(example.includes(help), example);
    assert.match(html, /aria-describedby="search-example"/);
  }
});
