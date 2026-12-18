import { fswquery } from '@sutton-signwriting/core/core.js';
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
  await owner.query('GRANT SELECT ON public_collections, public_entries, public_terms, public_signs, public_symbols TO health_probe');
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
  assert.equal(await page.locator('main li a.open').innerText(), 'Flower');
  await page.locator('[hreflang="pt-BR"]').click();
  await page.reload();
  assert.match(await page.locator('h1').innerText(), /Pesquisar por palavra/);
  assert.equal(await page.getByLabel('Palavra').inputValue(), '  FLOWER ');
  await page.locator('main li a.open').click();
  assert.match(new URL(page.url()).pathname, /entries\/10000000-0000-4000-8000-000000000001$/);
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

test('symbol controls locate variants in the sequence or passage without JavaScript', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ javaScriptEnabled: false });
  page.setDefaultTimeout(2500);
  await page.goto(origin + collection);
  await page.getByRole('link', { name: 'Search by symbol' }).click();
  await page.getByLabel('ISWA base').fill('100');
  await page.getByLabel('Fill').selectOption('1');
  await page.getByLabel('Rotation').selectOption('1');
  await page.getByLabel('Part').selectOption('spatial');
  await page.getByRole('button', { name: 'Search' }).click();
  await page.reload();
  assert.equal(await page.getByLabel('Fill').inputValue(), '1');
  assert.equal(await page.getByLabel('Rotation').inputValue(), '1');
  assert.equal(await page.getByLabel('Part').inputValue(), 'spatial');
  assert.match(await page.locator('main li').innerText(), /Flower.*Passage 2/s);
  await page.getByLabel('Part').selectOption('sequence');
  await page.getByRole('button', { name: 'Search' }).click();
  assert.match(await page.locator('main li').innerText(), /Flower.*Sign 1/s);
  assert.doesNotMatch(await page.locator('main li').innerText(), /Passage/);
});

const ocean = collection.replace(/1$/, '2');
test('indexed FSW queries agree with a per-sign scan of passages', async () => {
  const passages = [
    'AS10000S10011M550x550S10000490x490 M550x550S10011490x490',
    'AS10011S10000M550x550S10000495x495S10011490x490 S38700463x496 M550x550S10000496x490',
    'M550x550S10011490x490 M550x550S10000485x485',
  ];
  const ids = [];
  for (const signtext of passages) {
    const { rows: [entry] } = await owner.query(
      'INSERT INTO entries(collection_id,signtext) SELECT id,$1 FROM collections WHERE legacy_sgn=43 RETURNING id',
      [signtext]);
    ids.push(entry.id);
  }
  for (const q of ['QS10000S10011', 'QAS10000S10011T', 'QAS10011TS100uu', 'QR100t105',
    'QS100uu490x490V5', 'QS10000490x490V0', 'QS100u1', 'QS10000oS10011', 'QT']) {
    const expected = passages.flatMap((passage, i) => passage.split(' ').flatMap((sign, n) =>
      fswquery.results(q, sign).length ? [ids[i] + '#signtext-' + (n + 1)] : []));
    const response = await fetch(origin + ocean + '/search?type=query&q=' + q);
    assert.equal(response.status, 200, q);
    const html = await response.text();
    assert.deepEqual([...html.matchAll(/entries\/([\da-f-]+)\?[^"]+(#signtext-\d+)/g)].map(m => m[1] + m[2]), expected.sort(), q);
    assert.ok(html.includes('Entries (' + new Set(expected.map(hit => hit.split('#')[0])).size + ')'));
  }
});

test('sign equality and derived queries keep selected options and position links', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ javaScriptEnabled: false });
  page.setDefaultTimeout(2500);
  await page.goto(origin + collection);
  await page.getByRole('link', { name: 'Search by sign', exact: true }).click();
  const sign = 'AS10011L520x520S10000490x490';
  await page.getByLabel('FSW sign').fill(sign);
  const submit = page.getByRole('button', { name: 'Search' });
  await submit.click();
  assert.equal(await page.locator('a[href*="#sign-"]').count(), 1);
  assert.equal(await page.locator('a[href*="#signtext-"]').count(), 0);
  await page.getByLabel('Match').selectOption('structural');
  await submit.click();
  assert.equal(await page.locator('a[href*="#signtext-"]').count(), 2);
  await page.getByLabel('Exact variants').check();
  await submit.click();
  assert.equal(await page.locator('a[href*="#signtext-"]').count(), 1);
  await page.getByLabel('Sequence').check();
  await page.getByLabel('Locations').check();
  await submit.click();
  await page.reload();
  assert.equal(await page.getByLabel('FSW sign').inputValue(), sign);
  for (const label of ['Sequence', 'Locations', 'Exact variants']) assert.ok(await page.getByLabel(label).isChecked());
  assert.equal(await page.locator('a[href*="#signtext-"]').count(), 0);
  await page.getByRole('link', { name: 'Sign 1' }).click();
  assert.equal(await page.locator(':target').innerText(), sign);
});

test('malformed, partial and excessive searches are rejected', async () => {
  const path = origin + collection + '/search?';
  for (const query of ['type=query&q=QS10000junk', 'type=query&q=QS10000%0A', 'type=query&q=Q',
    'type=query&q=QR300t100', 'type=query&q=QS100uu490x490V999', 'type=query&q=QS00000oS10000',
    'type=query&q=Q' + 'S100uu'.repeat(17), 'type=query&q=QS10000&q=QS10011',
    'type=sign&q=M520x520S10000490x490xyz', 'type=symbol&q=100&fill=6',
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
  const page = await browser.newPage({ javaScriptEnabled: false });
  const response = await page.goto(origin + collection + '/search?type=sign&q=' + sign + '&mode=structural&sequence=1&locations=1');
  assert.equal(response.status(), 200);
  assert.equal(await page.locator('h2').innerText(), 'Entries (13)');
  assert.equal(await page.locator('main li').count(), 12);
  await page.locator('[rel=next]').click();
  assert.equal(await page.locator('main li').count(), 1);
  assert.equal(await page.getByLabel('Match').inputValue(), 'structural');
  assert.ok(await page.getByLabel('Sequence').isChecked());
  assert.ok(await page.getByLabel('Locations').isChecked());
  const original = page.url();
  assert.equal(original, origin + collection + '/search?type=sign&q=' + sign + '&mode=structural&sequence=1&locations=1&page=2');
  await page.getByRole('link', { name: 'Symbol frequency' }).click();
  const counts = () => page.locator('tbody tr').allInnerTexts();
  assert.deepEqual(await counts(), ['Spatial\tS100\t13\t13', 'Sequence\tS100\t13\t13']);
  const report = page.url();
  await page.locator('tbody tr').first().getByRole('link').click();
  await page.locator('[rel=next]').click();
  assert.equal(await page.locator('main li').count(), 1);
  await page.locator('[hreflang="pt-BR"]').click();
  assert.equal(page.url(), original.replace('/en/', '/pt-BR/') + '&frequency=base&returnPage=2&focus=spatial.S100');
  assert.equal(await page.locator('[name=q]').inputValue(), sign);
  assert.equal(await page.locator('[name=mode]').inputValue(), 'structural');
  assert.ok(await page.locator('[name=sequence]').isChecked());
  await page.locator('[hreflang="en"]').click();
  const last = rows.map(row => row.id).sort().at(-1);
  await page.getByRole('link', { name: 'Sign 1' }).click();
  assert.equal(await page.locator(':target').innerText(), sign);
  await page.getByRole('link', { name: 'Back to results' }).click();
  assert.equal(await page.locator(':target').innerText(), 'Sign 1');
  for (const name of ['Reader', 'Columns', 'Cards']) {
    await page.getByRole('link', { name, exact: true }).click();
    const options = new URL(page.url()).searchParams;
    assert.equal(options.get('selected'), last);
    assert.equal(options.get('hit'), 'sign-1');
    assert.equal(options.get('page'), '2');
    assert.equal(options.get('returnPage'), '2');
    assert.equal(options.get('focus'), 'spatial.S100');
    assert.equal(options.get('q'), sign);
  }
  await page.getByRole('link', { name: 'Back to search results' }).click();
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
  const response = await fetch(origin + collection + '/search?type=query&q=QS10011');
  assert.equal(response.status, 422);
  assert.match(await response.text(), /more specific pattern/);
});

async function frequencyBrowser(t) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ javaScriptEnabled: false, extraHTTPHeaders: { 'x-forwarded-for': '192.0.2.83' } });
  page.setDefaultTimeout(2500);
  return page;
}

async function openFrequency(t) {
  const page = await frequencyBrowser(t);
  await page.goto(origin + collection + '/search?q=Flo&mode=prefix');
  await page.getByRole('link', { name: 'Symbol frequency' }).click();
  return page;
}

test('frequency counts all occurrences once per matching Entry across spellings and fields', async t => {
  const page = await openFrequency(t);
  const counts = () => page.locator('tbody tr').allInnerTexts();
  assert.deepEqual(await counts(), ['Spatial\tS100\t3\t1', 'Sequence\tS100\t1\t1', 'Spatial\tS387\t1\t1']);
  await page.getByRole('link', { name: 'Complete symbol' }).click();
  assert.deepEqual(await counts(), ['Spatial\tS10000\t2\t1', 'Spatial\tS10011\t1\t1',
    'Sequence\tS10011\t1\t1', 'Spatial\tS38700\t1\t1']);
});

test('drill from group to rotation and remove constraints without JavaScript', async t => {
  const page = await openFrequency(t);
  const follow = name => page.getByRole('link', { name, exact: true }).click();
  await follow('ISWA group');
  const choose = async (code, occurrences) => {
    const row = page.locator('tbody tr').filter({ hasText: 'Spatial' }).filter({ hasText: code });
    assert.equal(await row.innerText(), 'Spatial\t' + code + '\t' + occurrences + '\t1');
    await row.getByRole('link').click();
  };
  await choose('G100', 3);
  assert.equal(await page.getByRole('link', { name: 'Complete symbol' }).count(), 0);
  await follow('Clear symbol filters');
  await choose('G100', 3);
  await choose('S100', 3);
  await choose('0', 2);
  await choose('0', 2);
  assert.equal(await page.locator('main li a.open').innerText(), 'Flor · Flower');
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
  await page.getByRole('link', { name: 'Symbol frequency' }).click();
  await page.getByRole('link', { name: 'Complete symbol' }).click();
  assert.equal(await page.locator('tbody tr').first().innerText(), 'Spatial\tS10000\t3\t2');
  await page.locator('[rel=next]').click();
  await page.getByRole('link', { name: 'Spatial Complete symbol S10011' }).click();
  assert.equal(await page.locator('main li').count(), 1);
  assert.match(await page.locator('main li').innerText(), /Flower/);
  await page.getByRole('link', { name: 'Back to search results' }).click();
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
