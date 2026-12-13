import { startDatabase } from '../support/service.js';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { promisify } from 'node:util';
import { collection, entry, openSnapshot, readCatalogs, readCollection, readGrants } from '../dist/legacy-snapshot.js';
import { sample } from '../support/media.js';

const exec = promisify(execFile);

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'snapshot-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const data = join(dir, 'data');
  const outputPath = join(dir, 'out.db');
  const spml = join(data, 'spml');
  await mkdir(spml, { recursive: true });
  await writeFile(join(spml, 'sgn.spml'), `<spml type="sgn">
    <entry id="4"><term><![CDATA[Dictionary US]]></term></entry></spml>`);
  await writeFile(join(spml, 'sgn4.spml'), `<spml type="sgn" puddle="4"><term>ASL</term>
    <entry id="9" cdt="1262347200" mdt="2011-02-03T12:00:00.123456Z" usr="Writer &amp; Co">
      <term><![CDATA[M520x520S10000490x490]]></term><term lang="en">A &amp; B</term>
      <term><![CDATA[Flôr <&>]]></term><text><![CDATA[line one
line two]]> &#x1F338;</text><src>Book &quot;3&quot;</src><video>https://example.org/?a=1&amp;b=2</video>
      <png>9.png</png><svg><text>ignore rendering</text></svg>
    </entry></spml>`);
  await writeFile(join(spml, 'sgn5.spml'), `<spml type="sgn" puddle="5"><term>Five</term>
    <entry id="9"><term>M520x520S10000490x490</term><text>R520x520S10011490x490</text></entry></spml>`);
  await writeFile(join(spml, 'ui1.spml'), `<spml type="ui" puddle="1">
    <entry id="1" reviewed="1"><term>search</term><text>Find &amp; view</text></entry>
    <entry id="2"><term>word</term><text>Unreviewed change</text></entry></spml>`);
  const security = new DatabaseSync(join(data, 'security.db'));
  security.exec(`CREATE TABLE puddleuser(puddle TEXT,user TEXT,security INTEGER,email TEXT,password TEXT);
    INSERT INTO puddleuser VALUES ('sgn4','invented',2,'synthetic@example.org','secret'),
      ('sgn5','other',3,NULL,NULL)`);
  security.close();
  async function convert(...args: string[]) {
    const { stdout } = await exec(process.execPath, ['dist/src/signpuddle-snapshot.js',
      '--sp20-data', data, '--out', outputPath, ...args]);
    return JSON.parse(stdout);
  }
  return { convert, dir, data, outputPath, spml };
}

test('snapshot selects only the requested Collection and preserves Entry fields and source bytes', async t => {
  const { convert, dir, data, outputPath } = await fixture(t);
  const media = join(data, 'sgn', '4');
  await mkdir(media, { recursive: true });
  const png = sample('png');
  await writeFile(join(media, '9.png'), png);
  await writeFile(join(media, '9.gif'), sample('gif'));
  await writeFile(join(media, '10.png'), png);
  async function contents() {
    const files = await readdir(data, { recursive: true, withFileTypes: true });
    return Promise.all(files.map(async f => [f.parentPath, f.name, f.isFile() && await readFile(join(f.parentPath, f.name))]));
  }
  const before = await contents();
  const extra = join(dir, 'extra');
  assert.deepEqual(await convert('--sgn', '4', '--attachments-dir', extra),
    { outputPath, collections: 1, entries: 1, terms: 2, attachments: 2, messages: 0, puddleuser: 0,
      skippedEntries: 0, skippedByReason: {} });
  assert.deepEqual(await contents(), before);
  for (const root of [join(dir, 'media'), extra]) assert.deepEqual(await readFile(join(root, 'sgn4/9/9.png')), png);
  const db = openSnapshot(outputPath);
  t.after(() => db.close());
  assert.equal(readGrants(db).size, 0);
  assert.equal(readCollection(db, 5).entries.length, 0);
  const rows = readCollection(db, 4);
  assert.equal(collection(rows.collections[0]).name, 'Dictionary US');
  assert.deepEqual(entry(rows.entries[0], rows.terms.get(9)), {
    sign: 'M520x520S10000490x490', signtext: null, spellings: ['A & B', 'Flôr <&>'], languages: ['en', null],
    text: 'line one\nline two 🌸', source: 'Book "3"', detail: 'https://example.org/?a=1&b=2', attribution: 'Writer & Co',
    created_at: '2010-01-01T12:00:00.000000Z', updated_at: '2011-02-03T12:00:00.123456Z',
  });
  assert.equal(rows.attachments.get(9)[1].mime, 'image/png');
});

test('explicit grants are scoped and replaced on --all, which includes available UI Catalogs', async t => {
  const { convert, outputPath } = await fixture(t);
  assert.equal((await convert('--sgn', '4', '--include-users', '--ui', '1')).puddleuser, 1);
  const first = openSnapshot(outputPath);
  assert.deepEqual({ ...readGrants(first).get('sgn4')[0] }, { puddle: 'sgn4', user: 'invented', security: 2 });
  assert.equal(readCatalogs(first).size, 1);
  first.close();
  assert.doesNotMatch((await readFile(outputPath)).toString(), /secret|synthetic@example/);
  assert.deepEqual(await convert('--all'),
    { outputPath, collections: 2, entries: 2, terms: 2, attachments: 0, messages: 1, puddleuser: 0,
      skippedEntries: 0, skippedByReason: {} });
  const db = openSnapshot(outputPath);
  t.after(() => db.close());
  assert.equal(readCollection(db, 5).entries[0].signtext, 'R520x520S10011490x490');
  assert.deepEqual({ ...readCatalogs(db).get(1)[0] },
    { ui: 1, locale: 'en', key: 'search', message: 'Find & view', reviewed: 1 });
});

test('large CDATA streams across chunks and failed conversions preserve the last snapshot', async t => {
  const { convert, spml, data, dir, outputPath } = await fixture(t);
  const file = join(spml, 'sgn5.spml');
  await writeFile(file, `<spml><entry id="1"><png><![CDATA[${'x'.repeat(10_000_000)}]]></png>
    <term>M520x520S10000490x490</term></entry></spml>`);
  assert.equal((await convert('--sgn', '4,5')).entries, 2);
  const good = await readFile(outputPath);
  await writeFile(file, '<spml><entry>');
  await assert.rejects(convert('--all'));
  await assert.rejects(convert('--sgn', '0'));
  await assert.rejects(convert('--all', '--sgn', '4'));
  await symlink(data, join(dir, 'alias'));
  await assert.rejects(convert('--sgn', '4', '--out', join(dir, 'alias/new/file.db')));
  await assert.rejects(convert('--all', '--report', join(dir, 'alias/new/report.json')), /Output overlaps input/);
  await assert.rejects(convert('--all', '--report', outputPath), /Report overlaps snapshot/);
  assert.ok(!(await readdir(data)).includes('new'));
  assert.deepEqual(await readFile(outputPath), good);
});

test('snapshot reports invalid Entries and imports only valid Entries and their attachments', async t => {
  const { convert, data, dir, outputPath, spml } = await fixture(t);
  const sign = 'M520x520S10000490x490';
  const bad = 'M520x520S10000900x490';
  await writeFile(join(spml, 'sgn4.spml'), `<spml>
    <entry id="9"><term>${sign}</term><term>ASL</term></entry>
    <entry id="251"><term>word</term><term>M500x500</term></entry>
    <entry id="252"><term>${sign}</term><text>${bad}</text></entry>
    <entry id="253"><term>${bad}</term><term>${sign}</term></entry>
    <entry id="254"><term>${sign}</term><text>${Array(200).fill(sign).join(' ')}</text></entry>
    <entry id="255"><term>${sign}</term><detail>note</detail><video>${'v'.repeat(4000)}</video></entry>
    <entry id="bilingue"><term>${sign}</term></entry>
    <entry id="10"><text>${sign} ${sign}</text></entry></spml>`);
  const media = join(data, 'sgn/4');
  await mkdir(media, { recursive: true });
  const ids = ['251', '252', '253', '254', '255', 'bilingue'];
  for (const sid of ['9', ...ids]) await writeFile(join(media, sid + '.png'), sample('png'));
  const reportPath = join(dir, 'report.json');
  const byReason = { no_fsw: 1, invalid_signtext: 1, invalid_sign: 1, signtext_too_long: 1,
    detail_too_long: 1, invalid_id: 1 };
  const extra = join(dir, 'extra');
  assert.deepEqual(await convert('--sgn', '4', '--report', reportPath, '--attachments-dir', extra),
    { outputPath, collections: 1, entries: 2, terms: 1, attachments: 1, messages: 0, puddleuser: 0,
      skippedEntries: 6, skippedByReason: byReason, reportPath });
  const report = JSON.parse(await readFile(reportPath, 'utf8'));
  assert.equal(report.skippedCount, 6);
  assert.deepEqual(report.byReason, byReason);
  assert.deepEqual(report.skipped.map(({ puddle, entryId, reason, message }) => {
    assert.match(message, /\S/);
    return [puddle, entryId, reason];
  }), Object.keys(byReason).map((reason, i) => [4, ids[i], reason]));
  for (const root of [join(dir, 'media'), extra]) assert.deepEqual(await readdir(join(root, 'sgn4')), ['9']);

  const { ownerUrl } = await startDatabase(t);
  const root = await mkdtemp(join(tmpdir(), 'import-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const env = { DATABASE_URL: ownerUrl, MEDIA_ROOT: root, PATH: process.env.PATH };
  await exec(process.execPath, ['dist/migrate.js'], { env });
  for (const mode of ['--dry-run', '--apply', '--reconcile']) {
    const { stdout } = await exec(process.execPath, ['dist/signpuddle-import.js', mode, '--snapshot', outputPath], { env });
    const result = JSON.parse(stdout);
    const outcome = mode === '--reconcile' ? 'skipped' : 'accepted';
    assert.equal(result.entries[outcome], 2);
    assert.equal(result.attachments[outcome], 1);
  }
});

test('strict conversion stops at the first invalid Entry and preserves the previous snapshot', async t => {
  const { convert, spml, outputPath } = await fixture(t);
  await convert('--sgn', '4');
  const previous = await readFile(outputPath);
  await writeFile(join(spml, 'sgn4.spml'), `<spml><entry id="7"><term>words only</term></entry>
    <entry id="8"/></spml>`);
  await assert.rejects(convert('--sgn', '4', '--strict'), { code: 1, stderr: /Invalid Entry sgn4\/7.*no_fsw/ });
  assert.deepEqual(await readFile(outputPath), previous);
  assert.deepEqual((await convert('--sgn', '4')).skippedByReason, { no_fsw: 2 });
});
