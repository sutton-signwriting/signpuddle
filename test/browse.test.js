import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { before, test } from 'node:test';
import { promisify } from 'node:util';
import { Client } from 'pg';
import { clickAndNavigate, enterAndNavigate, navigate, tapAndNavigate } from '../support/navigation.js';
import { grantVisits, startService } from '../support/service.js';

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
  await grantVisits(owner);
  await owner.query('GRANT SELECT ON public_collections, public_entries, public_terms, legacy_ui TO health_probe');
});

test('migration retains only known original credit and leaves unrecorded revisions explicit', async t => {
  let admin;
  t.after(() => admin?.end());
  const service = await startService(t);
  admin = new Client({ connectionString: service.ownerUrl });
  await admin.connect();
  const migrate = () => promisify(execFile)(process.execPath, ['dist/migrate.js'], {
    env: { DATABASE_URL: service.ownerUrl },
  });
  // Apply the ownership trigger only after the original owner backfill.
  await admin.query('CREATE TABLE schema_migrations(version integer PRIMARY KEY); INSERT INTO schema_migrations VALUES (28),(29),(32)');
  await migrate();
  await admin.query(await readFile('db/demo.sql', 'utf8'));
  const { rows: [later] } = await admin.query(`INSERT INTO entries(collection_id, revision, sign, attribution)
    SELECT collection_id, 4, sign, 'Later attribution' FROM entries RETURNING id`);
  // Both the interactive author and an import approver have a creator record.
  await admin.query(`INSERT INTO principals (issuer, subject) VALUES ('local', 'writer');
    UPDATE entries SET created_by=(SELECT id FROM principals);
    INSERT INTO audit_events (actor_id, collection_id, action, revision, new_policy)
      SELECT created_by, collection_id, 'entry-create', 1, jsonb_build_object('entry_id', id)
      FROM entries WHERE revision=4;
    DELETE FROM schema_migrations WHERE version IN (28,29,32)`);
  await migrate();
  assert.deepEqual((await admin.query(`SELECT revision, owner_revision, owner_id=created_by AS owned
    FROM entries ORDER BY revision`)).rows, [{ revision: 1, owner_revision: 0, owned: null }, { revision: 4, owner_revision: 0, owned: true }]);
  await grantVisits(admin);
  await admin.query('GRANT SELECT ON public_collections, public_entries, public_terms TO health_probe');
  const original = await (await fetch(service.origin + entry)).text();
  assert.match(original, /Original credit.*Demo author/s);
  const edited = await (await fetch(service.origin + collection + '/entries/' + later.id)).text();
  assert.match(edited, /Attribution · .*Later attribution/);
  assert.match(edited, /Original credit.*Unknown contributor/s);
  assert.match(edited, /Current revision 4/);
  assert.match(edited, /Earlier revisions are unavailable/);
  assert.doesNotMatch(edited, /Revision [123]/);
});

test('Collection geography requires a real subdivision of its country', async () => {
  for (const region of ['US-CA', 'BR-XYZ']) {
    await assert.rejects(owner.query("UPDATE collections SET region=$1 WHERE country='BR'", [region]),
      { code: '23503' });
  }
});

const id = '00000000-0000-4000-8000-00000000000';
test('only published public Collections appear and direct links escape metadata', async () => {
  await owner.query("UPDATE collections SET region='BR-RJ', language='HiddenDialect', kind='encyclopedia' WHERE legacy_sgn IN (44,45,46)");
  await owner.query("UPDATE collections SET description='<script>alert(1)</script>' WHERE legacy_sgn=42");
  const browse = await fetch(origin + '/en/');
  assert.equal(browse.status, 200);
  const html = await browse.text();
  assert.match(html, /Collections \(2\)/);
  assert.ok(html.includes('href="/en/?country=BR">🇧🇷 Brazil</a>'));
  assert.match(html, /🇧🇷 Brazil/);
  assert.match(html, /São Paulo/);
  assert.ok(html.includes(`href="/en/collections/${id}1"`));
  assert.doesNotMatch(html, /Private|Archived|Unpublished|BR-RJ|Rio de Janeiro|HiddenDialect|Encyclopedia|<script>/);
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
  assert.match(first, /Clear filters/);
  assert.match(first, /São Paulo .*BR-SP/);
  assert.match(first, /Collections \(14\)/);
  assert.equal(first.match(/<article>/g)?.length, 12);
  assert.match(first, /000000000011"/);
  assert.doesNotMatch(first, /000000000012"|Jardim/);
  const second = await (await fetch(origin + path + '&page=2')).text();
  assert.ok(second.includes('/pt-BR/?country=US&amp;region=US-CA&amp;language=ASL&amp;kind=literature&amp;page=2'));
  assert.match(second, /000000000012"/);
  assert.equal(second.match(/<article>/g)?.length, 2);
  for (const filter of ['country=BR','region=BR-SP','language=Libras','kind=dictionary']) {
    const filtered = await (await fetch(origin + '/en/?' + filter)).text();
    assert.match(filtered, /Collections \(1\)/);
    assert.doesNotMatch(filtered, /Ocean stories/);
  }
});

test('directory recovery keeps usable filters and distinguishes empty results from a missing page', async () => {
  const empty = await fetch(origin + '/en/?country=BR&language=ASL');
  assert.equal(empty.status, 200);
  assert.match(await empty.text(), /No Collections match/);
  const beyond = await fetch(origin + '/en/?country=BR&page=999');
  assert.match(await beyond.text(), /href="\/en\/\?country=BR">First page/);
  const invalid = await fetch(origin + '/pt-BR/?country=BR&kind=secret');
  assert.equal(invalid.status, 422);
  const html = await invalid.text();
  assert.match(html, /href="\/pt-BR\/\?country=BR">Rever filtros/);
  assert.doesNotMatch(html, /secret/);
});

test('visitors filter and switch interface locale without JavaScript', async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ javaScriptEnabled: false, locale: 'pt-BR' });
  page.setDefaultTimeout(3000);
  await page.goto(origin + '/en/?returnTo=https://example.org');
  assert.equal(await page.locator('html').getAttribute('lang'), 'en');
  assert.equal(await page.locator('form').getAttribute('action'), '/en/');
  await page.getByLabel('Country').selectOption('BR');
  await clickAndNavigate(page.getByRole('button', { name: 'Filter' }));
  const language = page.locator('header summary');
  assert.equal(await page.locator('header details:not([open])').count(), 1);
  assert.equal(await language.innerText(), 'en');
  await language.press('Enter');
  await clickAndNavigate(page.locator('[hreflang="pt-BR"]'));
  assert.equal(page.url(), origin + '/pt-BR/?country=BR');
  assert.equal(await page.locator('h1').innerText(), 'Coleções (1)');
  assert.match(await page.locator('form').innerText(), /Língua de sinais/);
  await clickAndNavigate(page.getByRole('link', { name: /Jardim/ }));
  await page.locator('header summary').click();
  await clickAndNavigate(page.locator('[hreflang="ar"]'));
  assert.equal(page.url(), origin + '/ar/collections/' + id + '1');
  assert.equal(await page.locator('html').getAttribute('dir'), 'rtl');
  assert.match(await page.locator('article').innerText(), /Libras/);
  await clickAndNavigate(page.locator('li a').first());
  const arabic = entry.replace('/en/', '/ar/');
  assert.equal(page.url(), origin + arabic + '?from=browse');
  assert.equal(await page.locator('[rel=bookmark]').getAttribute('href'), arabic);
  assert.equal(await page.locator('form:has(#input-sign)').getAttribute('action'), arabic + '/preview');
  await clickAndNavigate(page.locator('[rel=up]'));
  await clickAndNavigate(page.locator('article a[href*="country="]'));
  assert.equal(page.url(), origin + '/ar/?country=BR');
  await page.goto(origin + '/en/collections/' + id + '3');
  assert.equal(await page.locator('[hreflang="ar"]').getAttribute('href'), '?switch=ar');
  await page.locator('header summary').click();
  await clickAndNavigate(page.locator('[hreflang="ar"]'));
  assert.equal(page.url(), origin + '/ar/collections/' + id + '3');
  assert.match(await page.locator('h1').innerText(), /المجموعة غير موجودة/);
});

test('unprefixed visits negotiate locale and keep only browse parameters', async () => {
  for (const [path, languages, target] of [
    ['/?country=BR&page=2&returnTo=//example.org', 'pt-BR, en;q=0.2', '/pt-BR/?country=BR&page=2'],
    ['/collections/' + id + '1', 'ar-EG', '/ar/collections/' + id + '1'],
    [entry.slice(3) + '?country=BR&page=bad', 'ar', '/ar' + entry.slice(3)],
    [collection.slice(3) + '?country=BR&page=1', 'pt', '/pt' + collection.slice(3)],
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
  const invalidPage = await fetch(origin + '/pt-BR/collections/' + id + '1?page=0');
  assert.equal(invalidPage.status, 422);
  assert.match(await invalidPage.text(), /Filtros inválidos/);
  for (const query of ['language=%00', 'language=A%5CB', 'country=US&country=BR', 'page=-1', 'kind=secret']) {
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
    const response = await fetch(origin + '/ar/?country=BR&token=secret');
    assert.equal(response.status, 503);
    const html = await response.text();
    assert.match(html, /lang="ar" dir="rtl"/);
    assert.match(html, /الخدمة غير متاحة/);
    assert.match(html, /href="\/pt-BR\/\?country=BR" hreflang="pt-BR"/);
    assert.match(html, /href="\/ar\/\?country=BR">إعادة المحاولة/);
    assert.doesNotMatch(html, /public_collections|health_probe|secret/);

    const unsafe = await fetch(origin + '/ar/?language=%3Cunsafe%3E');
    assert.equal(unsafe.status, 503);
    const recovery = await unsafe.text();
    assert.match(recovery, /href="\/pt-BR\/" hreflang="pt-BR"/);
    assert.doesNotMatch(recovery, /unsafe/);
  } finally {
    await owner.query('GRANT SELECT ON public_collections, public_entries, legacy_ui TO health_probe');
  }
});

test('stored sign languages fit the browse filter', async () => {
  for (const language of ['x'.repeat(101), 'a\nb']) {
    await assert.rejects(owner.query('UPDATE collections SET language=$1 WHERE legacy_sgn=42', [language]),
      { code: '23514' });
  }
});

test('legacy sid belongs to its Collection even after retirement and only FSW is stored', async () => {
  const insert = (cid, sign) => owner.query(
    'INSERT INTO entries(collection_id,legacy_sid,sign,deleted_at) VALUES ($1,99,$2,now())', [id + cid, sign]);
  const sign = 'M520x520S10000490x490';
  await insert(1, sign);
  await insert(2, sign);
  await assert.rejects(insert(1, sign), { code: '23505' });
  for (const bad of [null, sign + '!', '𝠀񀀒𝠂𝤚𝤚񀀁𝣼𝣼', 'M520x520S38b5f490x490']) {
    await assert.rejects(insert(3, bad), { code: '23514' });
  }
});

const collection = '/en/collections/' + id + '1';
const entry = collection + '/entries/10000000-0000-4000-8000-000000000001';

test('Collection links to active Entries with ordered terms and escaped public attribution', async () => {
  await owner.query("UPDATE entries SET attribution='<b>Writer</b>' WHERE legacy_sid=1");
  const html = await (await fetch(origin + collection)).text();
  assert.match(html, /Entries \(1\)/);
  assert.doesNotMatch(html, /Select Entry/);
  assert.doesNotMatch(await (await fetch(origin + collection + '?layout=columns')).text(), /Select Entry/);
  assert.match(await (await fetch(origin + collection + '?layout=reader')).text(), /#preview" aria-current="true">Select Entry/);
  assert.ok(html.includes('href="' + entry + '?from=browse"'));
  assert.ok(html.includes('src="' + entry + '/sign.svg"'));
  const detail = await (await fetch(origin + entry)).text();
  assert.match(detail, /Libras/);
  assert.match(detail, /Portuguese.*English/s);
  for (const expected of [/Flor.*Flower/s, /A sample passage/, /Demonstration/, /Left and right lanes/,
    /&lt;b&gt;Writer&lt;\/b&gt;/, /<time/, /AS10011L520x520/, /\/ar\/collections\/.*\/entries\//]) {
    assert.match(detail, expected);
  }
  assert.doesNotMatch(detail, /𝠀/);
  assert.equal((await fetch(origin + entry.replace(id + '1', id + '2'))).status, 404);
});

test('Notation returns only the requested selectable encoding', async () => {
  const response = await fetch(origin + entry + '/preview', {
    method: 'POST', body: new URLSearchParams({
      field: 'sign', sign: 'AS10011L520x520S10000490x490', signEncoding: 'FSW', signOutput: 'SWU',
    }),
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('cache-control'), /no-store/);
  assert.match(await response.text(), /𝠀񀀒𝠂𝤚𝤚񀀁𝣼𝣼/);
  const swu = '𝠀񀀒𝠂𝤚𝤚񀀁𝣼𝣼';
  for (const signtext of [swu + ' L520x520S10000490x490', swu + 'junk', Array(65).fill(swu).join(' ')]) {
    const denied = await fetch(origin + entry + '/preview', {
      method: 'POST', body: new URLSearchParams({ field: 'signtext', signtext, signtextEncoding: 'SWU' }),
    });
    assert.equal(denied.status, 422);
    assert.match(await denied.text(), /Invalid SignWriting/);
  }
});

test('no-JS preview converts only explicit SWU and offers selectable copy text', async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ javaScriptEnabled: false });
  page.setDefaultTimeout(4000);
  await page.goto(origin + entry);
  assert.ok(await page.locator('article img').first().evaluate(img => img.naturalWidth > 0));
  await page.getByRole('combobox', { name: 'Output encoding' }).first().selectOption('SWU');
  await clickAndNavigate(page.getByRole('button', { name: 'Preview' }).first());
  const swu = await page.getByLabel('Output encoding · SWU').inputValue();
  assert.equal(swu, '𝠀񀀒𝠂𝤚𝤚񀀁𝣼𝣼');
  await page.locator('[name=sign]').first().fill(swu);
  await clickAndNavigate(page.getByRole('button', { name: 'Preview' }).first());
  assert.ok(await page.getByRole('alert').isVisible());
  assert.equal(await page.locator(':focus').getAttribute('name'), 'sign');
  await page.locator('[name=signEncoding]').selectOption('SWU');
  await page.locator('[name=signOutput]').selectOption('FSW');
  await clickAndNavigate(page.getByRole('button', { name: 'Preview' }).first());
  assert.equal(await page.getByLabel('Output encoding · FSW').inputValue(), 'AS10011L520x520S10000490x490');
  await owner.query('UPDATE collections SET published=false WHERE legacy_sgn=42');
  try {
    await clickAndNavigate(page.getByRole('button', { name: 'Preview' }).first());
    assert.equal(await page.locator('h1').innerText(), 'Entry not found');
    assert.equal((await page.goto(origin + entry)).status(), 404);
  } finally {
    await owner.query('UPDATE collections SET published=true WHERE legacy_sgn=42');
  }
});

test('renders bounded SVG and PNG and rechecks visibility for every Entry route', async () => {
  for (const field of ['sign', 'signtext']) {
    const svg = await fetch(origin + entry + '/' + field + '.svg');
    assert.equal(svg.headers.get('content-type')?.split(';')[0], 'image/svg+xml');
    assert.match(await svg.text(), /<path /);
    const png = await fetch(origin + entry + '/' + field + '.png');
    assert.equal(png.headers.get('content-type'), 'image/png');
    assert.equal(Buffer.from(await png.arrayBuffer()).subarray(1,4).toString(), 'PNG');
  }
  const post = { method: 'POST', body: new URLSearchParams({
    field: 'signtext', signtext: Array(40).fill('M749x749S10000250x250').join(' '),
  }) };
  const fallback = await (await fetch(origin + entry + '/preview', post)).text();
  assert.match(fallback, /Image unavailable/);
  assert.match(fallback, /M749x749S10000250x250/);
  await owner.query('UPDATE collections SET public_level=0 WHERE legacy_sgn=42');
  try {
    for (const path of ['', '/preview', '/sign.svg', '/signtext.png']) {
      const options = path === '/preview' ? post : {};
      const hidden = await fetch(origin + entry + path, options);
      const absent = await fetch(origin + entry.slice(0, -1) + '9' + path, options);
      assert.equal(hidden.status, 404);
      assert.equal(await hidden.text(), await absent.text());
    }
  } finally {
    await owner.query('UPDATE collections SET public_level=1 WHERE legacy_sgn=42');
  }
});

test('Entry paging preserves locale links and keeps internal attribution private', async () => {
  const { rows: [actor] } = await owner.query(
    "INSERT INTO principals(issuer, subject) VALUES ('https://issuer.invalid', 'private-key') RETURNING id");
  await owner.query(`INSERT INTO entries (id, collection_id, sign, created_by, updated_by)
    SELECT ('20000000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid, $1, 'M520x520S10000490x490', $2, $2
    FROM generate_series(1,13) n`, [id + '2', actor.id]);
  const path = '/en/collections/' + id + '2';
  const page = await (await fetch(origin + path + '?page=2')).text();
  assert.match(page, /Entries \(13\)/);
  assert.ok(page.includes('/entries/20000000-0000-4000-8000-000000000001?from=browse&amp;page=2"'));
  assert.doesNotMatch(page, /entries\/20000000-0000-4000-8000-000000000002/);
  assert.ok(page.includes('/ar/collections/' + id + '2?page=2'));
  const item = await (await fetch(origin + path + '/entries/20000000-0000-4000-8000-000000000001')).text();
  assert.match(item, /M520x520/);
  assert.match(item, /tools\/signmaker/);
  assert.doesNotMatch(item, /tools\/signtext|tools\/columnmaker/);
  assert.ok(!item.includes(actor.id) && !item.includes('private-key'));
});

test('PostgreSQL and preview agree on complete glyphs and sequence markers', async () => {
  for (const [value, valid] of [
    ['AS10011S00000L520x520S10000490x490', true],
    ['M491x491S10000490x490', false], ['M520x520S00000490x490', false],
    ['M520x520S10000490x490junk', false], ['M520x520S38b5f490x490', false],
    ['M520x520S10000490x490 S38700463x496', true],
  ]) {
    const response = await fetch(origin + entry + '/preview', {
      method: 'POST', body: new URLSearchParams({ field: 'signtext', signtext: value }),
    });
    assert.equal(response.status, valid ? 200 : 422, value);
    const insert = owner.query('INSERT INTO entries(collection_id,signtext) VALUES ($1,$2)', [id + '3', value]);
    if (valid) await insert;
    else await assert.rejects(insert, { code: '23514' });
  }
});

test('term keys trim whitespace, normalize NFC and apply full Unicode case folding', async () => {
  const { rows } = await owner.query(`INSERT INTO terms(entry_id,ordinal,term)
    SELECT id,3,$1 FROM entries WHERE legacy_sid=1 RETURNING term, search_key`, ['\tStraße E\u0301\u00a0']);
  assert.deepEqual(rows, [{ term: '\tStraße E\u0301\u00a0', search_key: 'strasse é' }]);
});

test('oversized previews and missing images return localized errors', async () => {
  const path = origin + entry.replace('/en/', '/pt-BR/');
  const response = await fetch(path + '/preview', {
    method: 'POST', body: new URLSearchParams({ sign: 'x'.repeat(82000) }),
  });
  assert.equal(response.status, 413);
  assert.match(await response.text(), /muito grande/);
  const image = await fetch(path.slice(0, -1) + '9/sign.svg');
  assert.equal(image.status, 404);
  assert.match(await image.text(), /Entrada não encontrada/);
});

test('Entry editors retain their source across languages and send the edited preview privately to display tools', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ javaScriptEnabled: false });
  page.setDefaultTimeout(2500);
  for (const [editor, display, original] of [
    ['SignMaker', 'customize', 'AS10011L520x520S10000490x490'],
    ['SignText', 'columnmaker', 'L520x520S10000490x490 R520x520S10011490x490 S38700463x496'],
  ]) {
    await page.goto(origin + entry);
    await clickAndNavigate(page.getByRole('link', { name: editor, exact: true }));
    const path = collection + '/tools/' + editor.toLowerCase() + '?entry=' + entry.split('/').pop();
    assert.equal(page.url(), origin + path);
    await page.locator('header summary').click();
    await clickAndNavigate(page.locator('[hreflang=ar]'));
    assert.equal(page.url(), origin + path.replace('/en/', '/ar/'));
    assert.equal(await page.locator('textarea').inputValue(), original);
    assert.equal(await page.locator('a[href="' + entry.replace('/en/', '/ar/') + '"]').count(), 1);
    const edited = 'M520x520S10000490x490';
    await page.locator('textarea').fill(edited);
    await clickAndNavigate(page.getByRole('button', { name: 'معاينة', exact: true }));
    assert.equal(await page.locator('output').innerText(), edited);
    await clickAndNavigate(page.locator('form[action$="/tools/' + display + '"] button'));
    assert.equal(page.url(), origin + collection.replace('/en/', '/ar/') + '/tools/' + display);
    assert.equal(await page.locator('textarea').inputValue(), edited);
    assert.ok(await page.locator('.print-page').count());
  }
});

test('directory offers only usable language filters while keeping every readable Collection', async t => {
  await owner.query('UPDATE collections SET language=$1 WHERE legacy_sgn=43', ['CoastalDialect\\West']);
  t.after(() => owner.query("UPDATE collections SET language='ASL' WHERE legacy_sgn=43"));
  // Options cover all readable Collections, even when their cards are filtered out.
  const filtered = await (await fetch(origin + '/en/?country=BR')).text();
  assert.match(filtered, /Libras/);
  assert.doesNotMatch(filtered, /CoastalDialect/);
  const directory = await (await fetch(origin + '/en/')).text();
  assert.match(directory, /Ocean stories/);
  assert.match(directory, /CoastalDialect/);
});

test('Orbit directory works across screen sizes and locales with and without scripts', async t => {
  const name = 'Encyclopedia' + 'X'.repeat(80);
  await owner.query(`INSERT INTO collections (name,kind,icon,language,country,public_level,published)
    VALUES ($1,'encyclopedia','🌐',$2,'US',1,true)`, [name, 'L'.repeat(100)]);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const javaScriptEnabled of [false, true]) {
    for (const [width, height] of [[390, 844], [768, 1024], [1440, 900]]) {
      const page = await browser.newPage({ javaScriptEnabled, viewport: { width, height }, hasTouch: width < 1000 });
      page.setDefaultTimeout(3000);
      const fits = async () => assert.ok(await page.evaluate(() =>
        document.documentElement.scrollWidth <= innerWidth), page.url() + ' at ' + width);
      await page.goto(origin + '/en/');
      await fits();
      assert.ok(await page.getByRole('navigation', { name: 'Interface language' }).isVisible());
      assert.ok(await page.evaluate(async () => (await document.fonts.load('700 16px Manrope')).length > 0));
      const artwork = await page.evaluate(() => performance.getEntriesByType('resource')
        .filter(entry => entry.decodedBodySize > 0).map(entry => new URL(entry.name).pathname));
      assert.ok(artwork.includes('/assets/orbit/mark.svg'));
      assert.ok(artwork.includes('/assets/orbit/sky.svg'));
      assert.equal(await page.getByRole('main').evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(255, 255, 255)');
      await page.keyboard.press('Tab');
      const focused = page.locator(':focus');
      assert.equal(await focused.innerText(), 'SignPuddle');
      assert.equal(await focused.evaluate(el => getComputedStyle(el).outlineStyle), 'solid');
      const kind = page.getByRole('combobox', { name: 'Type' });
      await kind.selectOption({ label: 'Encyclopedia' });
      const filter = page.getByRole('button', { name: 'Filter' });
      assert.ok((await filter.boundingBox()).height >= 44);
      if (width < 1000) await tapAndNavigate(filter);
      else await enterAndNavigate(filter);
      await page.getByRole('link', { name }).waitFor();
      await fits();
      await page.locator('header summary').click();
      await clickAndNavigate(page.getByRole('link', { name: 'Português (Brasil)' }));
      assert.equal(page.url(), origin + '/pt-BR/?kind=encyclopedia');
      assert.equal(await page.getByLabel('Tipo').inputValue(), 'encyclopedia');
      assert.ok(await page.getByLabel('Língua de sinais').isVisible());
      await fits();
      await clickAndNavigate(page.getByRole('link', { name: 'Limpar filtros', exact: true }));
      assert.equal(page.url(), origin + '/pt-BR/');
      await clickAndNavigate(page.getByRole('link', { name: /🇧🇷 Brasil/ }));
      await page.locator('header summary').click();
      await clickAndNavigate(page.getByRole('link', { name: 'العربية' }));
      assert.equal(page.url(), origin + '/ar/?country=BR');
      assert.equal(await page.evaluate(() => getComputedStyle(document.body).direction), 'rtl');
      await fits();
      await clickAndNavigate(page.getByRole('link', { name: /Jardim/ }));
      assert.equal(page.url(), origin + '/ar/collections/' + id + '1');
      await page.goBack();
      assert.equal(await page.getByLabel('البلد').inputValue(), 'BR');
      await page.getByLabel('لغة الإشارة').selectOption('ASL');
      await clickAndNavigate(page.getByRole('button', { name: 'تصفية' }));
      await page.getByRole('status').waitFor();
      assert.match(await focused.innerText(), /لا توجد مجموعات/);
      await fits();
      await page.goto(origin + '/pt-BR/?page=0');
      await page.getByRole('heading', { name: 'Filtros inválidos' }).waitFor();
      assert.equal(await focused.innerText(), 'Filtros inválidos');
      await fits();
      await page.close();
    }
  }
});

test('missing Collections, Entries and tools retain safe recovery links for GET and HEAD', async () => {
  const unknown = '10000000-0000-4000-8000-000000000009';
  for (const suffix of ['', '/entries/' + unknown, '/search?q=Flor', '/tools/signmaker', '/tools/customize',
    '/tools/signmaker?entry=' + unknown]) {
    const hiddenPath = '/ar/collections/' + id + '3' + suffix;
    const absentPath = '/ar/collections/' + id + '9' + suffix;
    const extra = suffix.includes('?') ? '&' : '?';
    const read = path => fetch(origin + path + extra + 'token=https://foreign.example');
    const hidden = await read(hiddenPath);
    const absent = await read(absentPath);
    assert.equal(hidden.status, 404, suffix);
    assert.equal(absent.status, 404, suffix);
    const html = await hidden.text();
    assert.equal(html, await absent.text());
    assert.match(html, /(?:\?|&amp;)switch=pt-BR"/);
    assert.match(html, /href="\/ar\/">تصفح المجموعات/);
    assert.doesNotMatch(html, /foreign\.example|Private garden|returnTo=/);
    for (const response of [hidden, absent]) {
      const head = await fetch(response.url, { method: 'HEAD' });
      assert.equal(head.status, 404);
      assert.equal(head.headers.get('content-length'), response.headers.get('content-length'));
      assert.equal(await head.text(), '');
    }
  }
  for (const path of ['/retired%3Cunsafe%3E', '/retired%ZZ', '/collections/%ZZ']) {
    const missing = await fetch(origin + '/pt-BR' + path);
    assert.equal(missing.status, 404);
    const html = await missing.text();
    assert.match(html, /Página não encontrada/);
    assert.match(html, /href="\/ar\/" hreflang="ar"/);
    assert.doesNotMatch(html, /unsafe|%ZZ/);
    const head = await fetch(missing.url, { method: 'HEAD' });
    assert.equal(head.status, 404);
    assert.equal(head.headers.get('content-length'), missing.headers.get('content-length'));
    assert.equal(await head.text(), '');
  }

  for (const [target, query] of [
    [collection.slice(3) + '/entries/' + unknown, '?from=browse&layout=reader'],
    [collection.slice(3) + '/entries/' + unknown, '?from=search&type=symbol&q=100&hit=sign-1'],
    ['/collections/' + id + '9/search', '?q=Flor&mode=prefix&page=2'],
    [collection.slice(3) + '/tools/signmaker', '?entry=' + unknown],
    [collection.slice(3) + '/tools/signmaker', '?entry=missing'],
  ]) {
    const response = await fetch(origin + '/en' + target + query, { redirect: 'manual' });
    assert.equal(response.status, 404);
    const body = await response.text();
    const link = /href="([^"]+)" hreflang="pt-BR"/.exec(body)[1].replaceAll('&amp;', '&');
    const recovered = await fetch(new URL(link, response.url));
    assert.equal(recovered.status, 404);
    const recoveryQuery = query.startsWith('?entry=') ? '?entry=missing' : query;
    assert.equal(recovered.url, origin + '/pt-BR' + target + recoveryQuery);
  }
  const tool = origin + collection + '/tools/signmaker?entry=';
  const missingSources = await Promise.all([fetch(tool + unknown), fetch(tool + unknown.replace(/9$/, '8'))]);
  assert.equal(missingSources[0].status, 404);
  assert.equal(missingSources[1].status, 404);
  assert.equal(await missingSources[0].text(), await missingSources[1].text());
  const markup = await fetch(origin + '/en/collections/' + id + '9/search?q=%3Cunsafe%3E');
  assert.equal(markup.status, 404);
  assert.doesNotMatch(await markup.text(), /unsafe/);
});

test('Chromium can switch languages and browse from localized recovery pages', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const path = '/collections/' + id + '9';
  for (const javaScriptEnabled of [false, true]) {
    for (const [width, height] of [[390, 844], [768, 1024], [1440, 900]]) {
      const page = await browser.newPage({ javaScriptEnabled, viewport: { width, height }, hasTouch: width < 1000 });
      try {
        page.setDefaultTimeout(3000);
        assert.equal((await page.goto(origin + '/en' + path)).status(), 404);
        for (const [locale, dir, language, feedback, browse] of [
          ['pt-BR', 'ltr', 'Português (Brasil)', 'Coleção não encontrada', 'Explorar coleções'],
          ['ar', 'rtl', 'العربية', 'المجموعة غير موجودة', 'تصفح المجموعات'],
        ]) {
          await page.locator('header summary').click();
          const languageLink = page.getByRole('link', { name: language, exact: true });
          await Promise.all([
            page.waitForURL(origin + '/' + locale + path),
            width < 1000 ? languageLink.tap() : languageLink.click(),
          ]);
          assert.equal(await page.locator('html').getAttribute('dir'), dir);
          const heading = page.getByRole('heading', { name: feedback });
          await heading.waitFor();
          assert.equal(await page.locator(':focus').innerText(), feedback);
          const recovery = page.getByRole('link', { name: browse, exact: true });
          await page.keyboard.press('Tab');
          assert.equal(await page.locator(':focus').innerText(), browse);
          assert.equal(await recovery.evaluate(el => getComputedStyle(el).outlineStyle), 'solid');
          assert.ok((await recovery.boundingBox()).height >= 44);
          assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        }
        await Promise.all([page.waitForURL(origin + '/ar/'), page.keyboard.press('Enter')]);
        await page.goBack();
        assert.equal(page.url(), origin + '/ar' + path);
        for (const [locale, message, retry] of [
          ['pt-BR', 'Serviço indisponível', 'Tentar novamente'],
          ['ar', 'الخدمة غير متاحة', 'إعادة المحاولة'],
        ]) {
          const directory = origin + '/' + locale + '/?country=BR';
          await owner.query('REVOKE SELECT ON public_collections FROM health_probe');
          try {
            assert.equal((await page.goto(directory + '&token=ignored')).status(), 503);
            assert.equal(await page.locator(':focus').innerText(), message);
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
          } finally {
            await owner.query('GRANT SELECT ON public_collections TO health_probe');
          }
          await page.keyboard.press('Tab');
          assert.equal(await page.locator(':focus').innerText(), retry);
          await Promise.all([page.waitForURL(directory), page.keyboard.press('Enter')]);
          assert.equal(await page.locator('select[name="country"]').inputValue(), 'BR');
        }
      } finally {
        await page.close();
      }
    }
  }
});

test('Cards page active Entries, prefer tagged terms and keep ordered originals on fallback', async () => {
  const { rows: [book] } = await owner.query(`INSERT INTO collections(name,kind,icon,language,country,public_level,published)
    VALUES ('Tales','literature','📚','ASL','US',1,true) RETURNING id`);
  const other = '/en/collections/' + book.id;
  const passage = 'L520x520S10000490x490 R520x520S10011490x490';
  await owner.query(`WITH added AS (
    INSERT INTO entries (id,collection_id,signtext,updated_at,deleted_at)
    SELECT ('30000000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid,$1,$2,now(),CASE WHEN n=14 THEN now() END
    FROM generate_series(1,14) n RETURNING id,deleted_at
  ) INSERT INTO terms(entry_id,ordinal,term,language)
    SELECT id,1,'Original ' || right(id::text,2),CASE WHEN deleted_at IS NOT NULL THEN 'de' END FROM added`,
  [book.id, passage]);
  const last = '30000000-0000-4000-8000-000000000001';
  await owner.query("INSERT INTO terms(entry_id,ordinal,term,language) VALUES ($1,2,'Onda','pt'),($1,3,'Wave','en')", [last]);
  const first = await (await fetch(origin + other + '?spoken=pt')).text();
  assert.match(first, /Entries \(13\)/);
  assert.match(first, /Original 13/);
  assert.match(first, /No term in/);
  assert.match(first, /signtext\.svg/);
  assert.match(first, /spoken=pt&amp;page=2/);
  assert.match(first, /value="en"/);
  assert.doesNotMatch(first, /Original 01|Original 14|value="de"|Private garden|HiddenDialect|entries\/new|\/admin/);
  const previews = [...first.matchAll(/src="([^"]+signtext\.svg)"/g)].map(match => match[1]);
  assert.equal(previews.length, 12);
  const images = await Promise.all([...previews, ...previews].map(path => fetch(origin + path)));
  assert.deepEqual(images.map(image => image.status), Array(24).fill(200));
  const second = await (await fetch(origin + other + '?spoken=pt&selected=' + last + '&page=2')).text();
  assert.match(second, /Onda.*Original 01.*Wave/s);
  assert.ok(second.includes('/ar' + other.slice(3) + '?spoken=pt&amp;selected=' + last + '&amp;page=2'));
  assert.match(second, /aria-current="true"/);
  const english = await (await fetch(origin + other + '?page=2')).text();
  assert.match(english, />Wave<.*Original 01.*Onda/s);
  const original = await (await fetch(origin + other + '?spoken=ar&page=2')).text();
  assert.match(original, /Original 01.*Onda.*Wave/s);
  assert.match(original, /No term in/);
  const foreign = entry.split('/').at(-1);
  const missing = await fetch(origin + other + '?selected=' + foreign);
  assert.equal(missing.status, 404);
  assert.ok(!(await missing.text()).includes(foreign));
  assert.equal((await fetch(origin + other + '?spoken=pt&spoken=en')).status, 422);
  assert.match(await (await fetch(origin + other + '?page=9')).text(), /First page/);
  const moving = '30000000-0000-4000-8000-000000000002';
  const bookmark = origin + other + '?spoken=pt&selected=' + moving;
  assert.equal((await fetch(bookmark)).status, 200);
  await owner.query('INSERT INTO entries(collection_id,signtext) VALUES ($1,$2)', [book.id, passage]);
  const moved = await fetch(bookmark);
  assert.equal(moved.url, bookmark + '&page=2');
  assert.match(await moved.text(), /Original 02/);
  const invalid = await fetch(origin + other + '?spoken=bad_tag&selected=' + moving + '&page=2');
  assert.equal(invalid.status, 422);
  assert.ok((await invalid.text()).includes(other + '?selected=' + moving + '&amp;page=2'));
});

test('Cards keep term choices across interface and signed language changes with or without scripts', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const javaScriptEnabled of [false, true]) {
    for (const [width, height] of [[390, 844], [768, 1024], [1440, 900]]) {
      const page = await browser.newPage({ javaScriptEnabled, viewport: { width, height }, hasTouch: width < 1000 });
      page.setDefaultTimeout(4000);
      const fits = async () => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.route('**/signtext.svg', route => route.abort());
      await page.goto(origin + collection);
      const sign = page.getByRole('img', { name: /Sign · AS10011/ });
      await sign.scrollIntoViewIfNeeded();
      await page.waitForFunction(() => document.querySelector('img[src$="/sign.svg"]').complete);
      assert.ok(await sign.evaluate(image => image.naturalWidth > 0));
      assert.ok(await page.getByAltText(/Passage · L520x520/).evaluate(image => !image.naturalWidth));
      await fits();
      await enterAndNavigate(page.locator('.open'));
      await page.locator('[rel=up]').press('Enter');
      await page.waitForURL(/selected=/);
      await page.locator('.result-filters summary').click();
      const preference = page.getByLabel('Term language');
      await preference.focus();
      await preference.selectOption('pt');
      await page.keyboard.press('Tab');
      assert.equal(await page.locator(':focus').innerText(), 'Show terms');
      assert.equal(await page.locator(':focus').evaluate(el => getComputedStyle(el).outlineStyle), 'solid');
      await page.keyboard.press('Enter');
      await page.waitForURL(/spoken=pt&selected=/);
      for (const language of ['Português (Brasil)', 'العربية']) {
        await page.locator('header summary').click();
        await clickAndNavigate(page.getByRole('link', { name: language, exact: true }));
        assert.equal(await page.locator('select[name=spoken]').inputValue(), 'pt');
        assert.match(await page.getByRole('listitem').innerText(), /Flor.*Flower/s);
        assert.match(page.url(), /spoken=pt&selected=/);
        await fits();
      }
      assert.equal(await page.locator('html').getAttribute('dir'), 'rtl');
      const summary = page.locator('article details:has(nav) summary');
      assert.ok((await summary.boundingBox()).height >= 44);
      if (width < 1000) await summary.tap();
      else await summary.press('Enter');
      await fits();
      await clickAndNavigate(page.getByRole('link', { name: /ASL.*Ocean stories/ }));
      assert.equal(page.url(), origin + '/ar/collections/' + id + '2?spoken=pt');
      await page.goBack();
      assert.match(page.url(), /spoken=pt&selected=/);
      await page.goto(origin + collection + '?spoken=ar');
      await page.locator('.result-filters summary').click();
      assert.equal(await page.getByLabel('Term language').inputValue(), 'ar');
      await clickAndNavigate(page.getByRole('button', { name: 'Show terms' }));
      assert.equal(page.url(), origin + collection + '?spoken=ar');
      assert.match(await page.getByRole('listitem').innerText(), /Flor.*Flower.*No term in Arabic/s);
      await page.goto(origin + collection.replace('/en/', '/pt-BR/') + '?spoken=bad_tag');
      assert.equal(await page.locator(':focus').innerText(), 'Filtros inválidos');
      await page.close();
    }
  }
});

test('Split keeps writing beside the meaning, enlarges by keyboard and shares without the reading position', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const javaScriptEnabled of [false, true]) {
    const page = await browser.newPage({ javaScriptEnabled, hasTouch: true });
    page.setDefaultTimeout(3000);
    for (const [locale, field, enlarge, share] of [
      ['en', 'Sign', 'Enlarge Sign', 'Share Entry'], ['pt-BR', 'Sinal', 'Ampliar Sinal', 'Compartilhar entrada'],
      ['ar', 'إشارة', 'تكبير إشارة', 'مشاركة المدخل'],
    ]) {
      const path = entry.replace('/en/', '/' + locale + '/');
      await page.goto(origin + path + '#signtext-2');
      assert.equal(await page.locator(':target').innerText(), 'R520x520S10011490x490');
      assert.equal(await page.getByRole('link', { name: share }).getAttribute('href'), path);
      assert.equal(await page.locator('h1').getByText('Flor', { exact: true }).getAttribute('lang'), 'pt');
      assert.equal(await page.locator('h1').getByText('Flower', { exact: true }).getAttribute('lang'), 'en');
      for (const format of ['SVG', 'PNG']) {
        const downloads = page.getByRole('link', { name: format, exact: true });
        assert.deepEqual(await downloads.evaluateAll(links => links.map(a => a.hasAttribute('download') && a.pathname)),
          [path + '/sign.' + format.toLowerCase(), path + '/signtext.' + format.toLowerCase()]);
      }
      const zoom = page.getByRole('button', { name: enlarge, exact: true });
      const sign = page.getByRole('region', { name: field, exact: true }).getByRole('img');
      for (const [width, height] of [[390, 844], [768, 1024], [1440, 900]]) {
        await page.setViewportSize({ width, height });
        const heading = await page.getByRole('heading', { level: 1 }).boundingBox();
        const image = await sign.boundingBox();
        if (width === 390) assert.ok(heading.y >= image.y + image.height);
        else if (locale === 'ar') assert.ok(heading.x + heading.width <= image.x);
        else assert.ok(heading.x >= image.x + image.width);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        await zoom.press('Enter');
        const dialog = page.getByRole('dialog');
        const glyph = await dialog.getByRole('img').boundingBox();
        const close = await dialog.getByRole('button').boundingBox();
        assert.ok(glyph.width > image.width);
        assert.ok(glyph.y > close.y + close.height);
        assert.match(await dialog.innerText(), /Flor/);
        await page.keyboard.press('Escape');
        assert.ok(await zoom.evaluate(button => button === document.activeElement && getComputedStyle(button).outlineWidth !== '0px'));
      }
      await page.getByRole('link', { name: share }).tap();
      await page.waitForURL(origin + path);
      assert.equal(page.url(), origin + path);
      await page.goBack();
      assert.equal(page.url(), origin + path + '#signtext-2');
    }
    await page.close();
  }
});

test('Arabic literature reads down then right and keeps a textual passage when rendering fails', async t => {
  const sign = 'M520x520S10000490x490';
  const { rows: [book] } = await owner.query(`INSERT INTO collections(name,kind,icon,language,country,public_level,published)
    VALUES ('Stories','literature','📚','ASL','US',1,true) RETURNING id`);
  const { rows: [story] } = await owner.query(`INSERT INTO entries(collection_id,signtext,attribution)
    VALUES ($1,$2,$3) RETURNING id`, [book.id, Array(32).fill(sign).join(' '), 'Storyteller'.repeat(20)]);
  const url = origin + '/ar/collections/' + book.id + '/entries/' + story.id;
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ javaScriptEnabled: false, viewport: { width: 390, height: 844 } });
  await page.goto(url);
  assert.equal(await page.getByRole('link', { name: 'SignMaker' }).count(), 0);
  assert.equal(await page.getByRole('link', { name: 'SignText' }).count(), 1);
  const passage = page.getByRole('region', { name: 'مقطع' });
  assert.ok(await passage.evaluate(node => getComputedStyle(node).direction === 'ltr' && node.scrollLeft === 0 &&
    node.scrollWidth > node.clientWidth && document.documentElement.scrollWidth <= innerWidth));
  await page.getByRole('button', { name: 'تكبير مقطع' }).press('Enter');
  const enlarged = page.getByRole('dialog');
  assert.ok(await enlarged.evaluate(panel => {
    const image = panel.querySelector('img');
    const start = image.getBoundingClientRect();
    const canvas = image.parentElement;
    canvas.scrollLeft = canvas.scrollWidth;
    canvas.scrollTop = canvas.scrollHeight;
    return panel.querySelector('button').getBoundingClientRect().bottom <= canvas.getBoundingClientRect().top &&
      start.left >= 0 && start.right > innerWidth && image.getBoundingClientRect().right <= innerWidth;
  }));
  await page.keyboard.press('Escape');
  const svg = await (await fetch(url + '/signtext.svg')).text();
  assert.match(svg, /<svg x="0" .*?translate\(60,20\).*?translate\(60,510\).*?<svg x="140" .*?translate\(60,20\)/s);
  const large = Array(40).fill('M749x749S10000250x250').join(' ');
  await owner.query('UPDATE entries SET signtext=$1 WHERE id=$2', [large, story.id]);
  const failed = await fetch(url + '/signtext.svg');
  assert.equal(failed.status, 503);
  assert.match(await failed.text(), /الصورة غير متوفرة/);
  for (const reader of [page, await browser.newPage()]) {
    await reader.goto(url);
    assert.equal(await reader.getByRole('textbox', { name: 'مقطع' }).inputValue(), large);
    const fallback = reader.getByRole('img', { name: /مقطع · الصورة غير متوفرة/ });
    assert.ok(await fallback.isVisible());
    assert.equal(await fallback.evaluate(img => img.naturalWidth), 0);
    assert.match(await fallback.getAttribute('alt'), /FSW/);
  }
  await owner.query('UPDATE entries SET deleted_at=now() WHERE id=$1', [story.id]);
  for (const suffix of ['', '/signtext.svg', '/signtext.png']) {
    const missing = await fetch(url + suffix);
    assert.equal(missing.status, 404);
    assert.doesNotMatch(await missing.text(), /Storyteller|M749/);
  }
});

test('Reader offers the same selected Entry in Columns and a contextual Split', async () => {
  const selected = entry.split('/').pop();
  const path = collection + '?selected=' + selected + '&layout=reader';
  const initial = await (await fetch(origin + collection + '?layout=reader')).text();
  assert.ok(initial.includes('href="' + collection + '?selected=' + selected + '&amp;layout=columns#card-' + selected + '"'));
  const html = await (await fetch(origin + path)).text();
  assert.ok(html.includes('href="' + path.replace('&', '&amp;').replace('reader', 'columns') + '#card-' + selected + '"'));
  assert.ok(html.includes('href="' + entry + '?from=browse&amp;layout=reader"'));
  const detail = await (await fetch(origin + entry + '?from=browse&layout=reader')).text();
  assert.ok(detail.includes('href="' + path.replace('&', '&amp;') + '#card-' + selected + '"'));
  assert.ok(detail.includes('rel="bookmark" href="' + entry + '"'));
  assert.equal((await fetch(origin + entry + '?from=browse&layout=reader&layout=columns')).status, 422);
});

// Navigation can commit before the stylesheet for the new document arrives.
async function assertPageFits(page) {
  await page.waitForLoadState();
  assert.ok(await page.evaluate(async () => {
    await document.fonts.ready;
    return document.documentElement.scrollWidth <= innerWidth;
  }), page.url());
}

test('page two keeps its selection through Cards, Reader, Columns, Split and Back', async t => {
  const { rows: [book] } = await owner.query(`INSERT INTO collections(name,kind,icon,language,country,public_level,published)
    VALUES ('Reading','literature','📚','ASL','US',1,true) RETURNING id`);
  const passage = Array(60).fill('M520x520S10000490x490').join(' ');
  await owner.query(`WITH added AS (
    INSERT INTO entries(collection_id,signtext,updated_at)
    SELECT $1,CASE WHEN n=1 THEN $2 ELSE 'M520x520S10000490x490' END,now()+n*interval '1 day'
    FROM generate_series(1,14) n RETURNING id
  ) INSERT INTO terms(entry_id,ordinal,term,language)
    SELECT id,1,repeat('Wave',22),'pt' FROM added`, [book.id, passage]);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const javaScriptEnabled of [false, true]) {
    for (const [width, height] of [[390, 844], [768, 1024], [1440, 900]]) {
      const page = await browser.newPage({ javaScriptEnabled, viewport: { width, height }, hasTouch: width < 1000 });
      page.setDefaultTimeout(4000);
      await page.goto(origin + '/en/collections/' + book.id + '?spoken=pt');
      await clickAndNavigate(page.locator('[rel=next]'));
      const rows = page.locator('.cards li');
      const order = () => rows.evaluateAll(items => items.map(item => item.id));
      const ids = await order();
      assert.equal(ids.length, 2);
      await enterAndNavigate(rows.last().locator('.open'));
      await page.locator('[rel=up]').press('Enter');
      await page.waitForURL(/selected=.*page=2/);
      for (const [index, locale] of [[1, 'pt-BR'], [2, 'ar'], [0, 'en']]) {
        await page.locator('header summary').click();
        await clickAndNavigate(page.locator('[hreflang="' + locale + '"]'));
        await page.locator('.layouts a').nth(index).press('Enter');
        await page.waitForURL(index === 1 ? /#preview$/ : /#card-/);
        assert.equal(await page.locator('.layouts a').nth(index).getAttribute('aria-current'), 'page');
        assert.deepEqual(await order(), ids);
        assert.equal(await rows.last().locator('[aria-current]').count(), 1);
        await assertPageFits(page);
        if (index === 1) {
          const panel = page.locator('#preview');
          assert.equal(await rows.locator('a[href$="#preview"]').count(), 2);
          assert.ok(await panel.isVisible());
          assert.equal(await rows.first().isVisible(), width > 640);
          if (width > 640) assert.ok((await panel.boundingBox()).x > (await rows.first().boundingBox()).x);
          await page.waitForFunction(() => document.querySelector('#preview img').naturalWidth > 0);
          assert.ok(await panel.locator('.surface').evaluate(el => el.scrollWidth > el.clientWidth));
          if (javaScriptEnabled && width === 390) {
            await panel.locator('.surface').press('Escape');
            await page.waitForURL(/#card-/);
            assert.ok(await rows.last().locator('[aria-current]').evaluate(el => el === document.activeElement));
          } else {
            await panel.locator('a').first().click();
            await page.waitForURL(/#card-/);
          }
          assert.ok(await rows.last().isVisible());
        }
        const open = rows.last().locator('a.open');
        await open.focus();
        const y = await page.evaluate(() => scrollY);
        await open.press('Enter');
        await page.waitForURL(/entries\//);
        assert.ok(!(await page.locator('[rel=bookmark]').getAttribute('href')).includes('?'));
        await page.goBack();
        assert.deepEqual(await order(), ids);
        if (javaScriptEnabled) {
          await page.waitForFunction(id => document.activeElement.closest('li')?.id === id && document.activeElement.matches('a.open'), ids[1]);
          assert.ok(Math.abs(await page.evaluate(() => scrollY) - y) < 3);
        }
        await clickAndNavigate(open);
        await clickAndNavigate(page.locator('[rel=up]'));
        assert.equal(new URL(page.url()).hash, '#' + ids[1]);
        assert.match(page.url(), /spoken=pt&selected=.*page=2/);
        await assertPageFits(page);
      }
      await page.goto(origin + '/ar/collections/' + book.id + '?layout=reader&selected=' + entry.split('/').pop());
      assert.equal(await page.locator(':focus').evaluate(el => el.tagName), 'H1');
      await page.close();
    }
  }
});

async function publicDictionary(name) {
  const { rows: [book] } = await owner.query(`INSERT INTO collections(name,kind,icon,language,country,public_level,published)
    VALUES ($1,'dictionary','📘','ASL','US',1,true) RETURNING id`, [name]);
  return book;
}

for (const [layout, width, height] of [['cards', 390, 844], ['reader', 1440, 900]]) {
  test(`Back restores the page position in ${layout} while a passage is loading`, async t => {
    const book = await publicDictionary('Reading');
    await owner.query(`INSERT INTO entries(collection_id, sign, signtext, updated_at)
      VALUES ($1, NULL, $2, now()), ($1, $2, NULL, now() - interval '1 day')`,
      [book.id, 'M520x520S10000490x490']);
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width, height } });
    await page.goto(origin + '/en/collections/' + book.id + '?layout=' + layout);
    const image = page.locator(layout === 'reader' ? '#preview img.signtext' : '.cards img.signtext');
    const decode = () => image.evaluate(img => img.decode());
    await decode();
    const open = page.locator('.cards a.open').last();
    await open.focus();
    const y = await page.evaluate(() => {
      scrollTo(0, document.documentElement.scrollHeight);
      return scrollY;
    });
    assert.ok(y > 0);
    await enterAndNavigate(open);

    // The passage is above the link in Cards and beside it in the Reader preview.
    const passage = Promise.withResolvers();
    await page.route('**/signtext.svg', async route => {
      await passage.promise;
      await route.continue();
    });
    await page.goBack();
    await open.and(page.locator(':focus')).waitFor();
    assert.equal(await image.evaluate(img => img.complete), false);
    assert.equal(await page.evaluate(() => scrollY), y);
    const position = await open.boundingBox();
    passage.resolve();
    await decode();
    assert.equal(await page.evaluate(() => scrollY), y);
    assert.equal((await open.boundingBox()).y, position.y);
  });
}

test('Reader keeps the exact list position when a passage loads above the focused Entry after Back', async t => {
  const book = await publicDictionary('Reading');
  // Delay a passage above the visible rows so its height affects the restored position.
  await owner.query(`INSERT INTO entries(collection_id, sign, signtext, updated_at)
    SELECT $1, CASE WHEN n <> 4 THEN $2 END, CASE WHEN n = 4 THEN $2 END, now() + n * interval '1 day'
    FROM generate_series(1, 6) n`, [book.id, 'M520x520S10000490x490']);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(4000);
  const passage = Promise.withResolvers();
  await page.route('**/signtext.svg', async route => {
    await passage.promise;
    await route.continue();
  });
  await page.goto(origin + '/en/collections/' + book.id + '?layout=reader');
  const list = page.locator('.cards');
  const last = list.locator('li').last().locator('a.open');
  await last.focus();
  const offset = await list.evaluate(el => el.scrollTop);
  assert.ok(offset > 0);
  await last.press('Enter');
  await page.waitForURL(/entries\//);
  await page.goBack();
  await last.and(page.locator(':focus')).waitFor();
  assert.equal(await list.evaluate(el => el.scrollTop), offset);

  const { y } = await last.boundingBox();
  passage.resolve();
  await list.locator('img.signtext').evaluate(image => image.decode());
  assert.equal(await list.evaluate(el => el.scrollTop), offset);
  assert.equal((await last.boundingBox()).y, y);
});

test('topic choices, counts, previews and pages cover only readable Entries of this Collection', async () => {
  const book = await publicDictionary('Birds');
  const root = origin + '/en/collections/' + book.id;
  await owner.query(`INSERT INTO entries (collection_id, sign, topic, updated_at)
    SELECT $1, 'M520x520S10000490x490', CASE WHEN n=14 THEN 'Elsewhere' WHEN n<14 THEN 'Garden' END,
      now() + n * interval '1 second' FROM generate_series(1,15) n`, [book.id]);
  await owner.query(`INSERT INTO entries (collection_id,sign,topic)
    VALUES ($1,'M520x520S10000490x490','Private birds')`, [id + '3']);
  const first = await (await fetch(root + '?topic=Garden')).text();
  assert.match(first, /Entries \(13\)/);
  assert.match(first, /Elsewhere/);
  assert.doesNotMatch(first, /Private birds/);
  assert.match(first, /topic=Garden&amp;page=2/);
  const second = await (await fetch(root + '?topic=Garden&page=2')).text();
  assert.equal(second.match(/sign\.svg/g)?.length, 1);
  const selected = /entries\/([a-f0-9-]+)\/sign\.svg/.exec(second)[1];
  assert.equal((await fetch(root + '?topic=Elsewhere&selected=' + selected)).status, 404);
  await owner.query("UPDATE entries SET deleted_at=now() WHERE collection_id=$1 AND topic='Garden'", [book.id]);
  const remaining = await (await fetch(root)).text();
  assert.doesNotMatch(remaining, /Garden|Private birds/);
  assert.match(remaining, /Entries \(2\)/);
  await owner.query('UPDATE collections SET public_level=0 WHERE id=$1', [book.id]);
  const hidden = await fetch(root);
  assert.equal(hidden.status, 404);
  assert.doesNotMatch(await hidden.text(), /Elsewhere/);
});

test('term order uses the first displayed spelling, stable ID ties and the same order to locate a selection', async () => {
  const book = await publicDictionary('Fruit');
  const prefix = '60000000-0000-4000-8000-';
  const key = n => prefix + String(n).padStart(12, '0');
  await owner.query(`INSERT INTO entries(id,collection_id,sign,topic,updated_at)
    SELECT ($1 || lpad(n::text,12,'0'))::uuid,$2,'M520x520S10000490x490','Food',now()
    FROM generate_series(15,1,-1) n`, [prefix, book.id]);
  await owner.query(`INSERT INTO terms(entry_id,ordinal,term,language)
    SELECT id,1,'Mango',NULL FROM entries WHERE collection_id=$1 AND id NOT IN ($2,$3,$4)`,
  [book.id, key(1), key(2), key(15)]);
  await owner.query(`INSERT INTO terms(entry_id,ordinal,term,language) VALUES
    ($1,1,'Água','pt'), ($1,2,'water','EN'), ($1,3,'Aqua','en'),
    ($2,1,'Uva','pt'), ($2,2,'Grape','en')`, [key(1), key(2)]);
  const url = (query, locale = 'en') => origin + '/' + locale + '/collections/' + book.id + '?topic=Food&' + query;
  async function page(query, locale) {
    const html = await (await fetch(url(query, locale))).text();
    return [...html.matchAll(/entries\/([a-f0-9-]+)\/sign\.svg/g)].map(match => Number(match[1].slice(-2)));
  }
  const tied = [3,4,5,6,7,8,9,10,11,12,13];
  assert.deepEqual(await page('sort=featured&page=2'), [3,2,1]);
  assert.deepEqual(await page('sort=asc'), [2,...tied]);
  assert.deepEqual(await page('sort=asc&page=2'), [14,1,15]);
  assert.deepEqual(await page('sort=desc'), [1,...tied]);
  assert.deepEqual(await page('sort=desc&page=2'), [14,2,15]);
  assert.deepEqual(await page('sort=asc', 'pt-BR'), [1,...tied]);
  assert.deepEqual(await page('sort=asc&spoken=en', 'pt-BR'), [2,...tied]);
  assert.deepEqual(await page('sort=desc&spoken=ar&page=2'), [14,1,15]);
  const moved = await fetch(url('sort=asc&selected=' + key(1)));
  assert.equal(moved.url, url('sort=asc&selected=' + key(1) + '&page=2'));
  assert.match(await moved.text(), /water.*Aqua.*Água/s);
});

test('readers filter, sort and clear a topic across layouts and languages with or without scripts', async t => {
  const book = await publicDictionary('Nature');
  const topic = 'Chá & ' + '森'.repeat(94);
  await owner.query(`WITH added AS (
    INSERT INTO entries(collection_id,sign,topic)
    SELECT $1,'M520x520S10000490x490',CASE WHEN n<=13 THEN $2 END
    FROM generate_series(1,14) n RETURNING id
  ) INSERT INTO terms(entry_id,ordinal,term,language) SELECT id,1,'Árvore','pt' FROM added`, [book.id, topic]);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const javaScriptEnabled of [false, true]) {
    for (const [width, height] of [[390, 844], [768, 1024], [1440, 900]]) {
      const page = await browser.newPage({ javaScriptEnabled, viewport: { width, height }, hasTouch: width < 1000 });
      page.setDefaultTimeout(4000);
      const params = () => new URL(page.url()).searchParams;
      await page.goto(origin + '/en/collections/' + book.id + '?spoken=pt&page=2');
      await page.locator('.result-filters summary').click();
      await page.getByLabel('Topic').selectOption(topic);
      const sort = page.getByLabel('Sort by');
      assert.equal(await sort.inputValue(), 'featured');
      await sort.focus();
      await sort.selectOption('asc');
      await page.keyboard.press('Tab');
      assert.equal(await page.locator(':focus').innerText(), 'Filter');
      assert.equal(await page.locator(':focus').evaluate(el => getComputedStyle(el).outlineStyle), 'solid');
      await navigate(page, () => page.keyboard.press('Enter'));
      await page.getByRole('heading', { name: 'Entries (13)' }).waitFor();
      assert.ok(!params().has('page'));
      assert.equal(params().get('spoken'), 'pt');
      await assertPageFits(page);
      await clickAndNavigate(page.getByRole('link', { name: 'Next', exact: true }));
      await page.locator('header summary').click();
      await clickAndNavigate(page.getByRole('link', { name: 'Português (Brasil)' }));
      assert.equal(await page.getByLabel('Tema').inputValue(), topic);
      assert.equal(await page.getByLabel('Ordenar por').inputValue(), 'asc');
      await clickAndNavigate(page.getByRole('link', { name: 'Colunas' }));
      await assertPageFits(page);
      await page.locator('header summary').click();
      await clickAndNavigate(page.getByRole('link', { name: 'العربية' }));
      assert.equal(await page.locator('html').getAttribute('dir'), 'rtl');
      assert.equal(await page.getByLabel('الموضوع').inputValue(), topic);
      assert.equal(await page.getByRole('listitem').count(), 1);
      assert.equal(params().get('page'), '2');
      await assertPageFits(page);
      await page.locator('.result-filters summary').click();
      const clear = page.getByRole('link', { name: 'مسح الموضوع' });
      if (width < 1000) await tapAndNavigate(clear);
      else await clickAndNavigate(clear);
      await page.getByRole('heading', { name: 'المدخلات (14)' }).waitFor();
      assert.equal(params().get('topic'), null);
      assert.equal(params().get('page'), null);
      assert.equal(params().get('layout'), 'columns');
      assert.equal(params().get('sort'), 'asc');
      assert.equal(await page.getByRole('listitem').count(), 12);
      await page.goBack();
      assert.equal(await page.getByLabel('الموضوع').inputValue(), topic);
      await page.goto(origin + '/ar/collections/' + book.id + '?topic=Withdrawn');
      assert.match(await page.locator(':focus').innerText(), /لا توجد مداخل/);
      await assertPageFits(page);
      await page.close();
    }
  }
});

test('Orbit favicons are served at the site root with static asset caching', async () => {
  const svg = await fetch(origin + '/favicon.svg');
  assert.equal(svg.status, 200);
  assert.match(svg.headers.get('content-type'), /^image\/svg\+xml(?:;|$)/);
  assert.equal(svg.headers.get('cache-control'), 'public, max-age=0');
  const artwork = await svg.text();
  assert.match(artwork, /^<svg xmlns="http:\/\/www.w3.org\/2000\/svg"/);
  assert.match(artwork, /<rect .*fill="#513ccc"/);
  assert.equal(artwork.match(/<g fill="#ffffff"/g)?.length, 2);

  const ico = await fetch(origin + '/favicon.ico');
  assert.equal(ico.status, 200);
  assert.equal(ico.headers.get('content-type'), 'image/x-icon');
  assert.equal(ico.headers.get('cache-control'), 'public, max-age=0');
  const bytes = Buffer.from(await ico.arrayBuffer());
  assert.deepEqual([...bytes.subarray(0, 6)], [0, 0, 1, 0, 2, 0]);
  for (const [offset, size] of [[6, 32], [22, 16]]) {
    assert.equal(bytes[offset], size);
    assert.equal(bytes[offset + 1], size);
    const start = bytes.readUInt32LE(offset + 12);
    assert.equal(bytes.toString('hex', start, start + 8), '89504e470d0a1a0a');
    assert.equal(bytes.readUInt32BE(start + 16), size);
    assert.equal(bytes.readUInt32BE(start + 20), size);
  }
});

test('localized pages advertise both Orbit favicons in the head', async () => {
  for (const path of ['/en/', '/ar/']) {
    const page = await fetch(origin + path);
    assert.equal(page.status, 200);
    const head = (await page.text()).split('</head>')[0];
    assert.ok(head.includes('<link rel="icon" type="image/svg+xml" href="/favicon.svg">'));
    assert.ok(head.includes('<link rel="icon" href="/favicon.ico" sizes="32x32">'));
  }
});
