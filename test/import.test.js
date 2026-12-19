import { legacySnapshot } from '../support/legacy.js';
import { sample } from '../support/media.js';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, readdir, symlink, writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { before, beforeEach, test } from 'node:test';
import { promisify } from 'node:util';
import { Client } from 'pg';
import { grantVisits, startService } from '../support/service.js';

const exec = promisify(execFile);
let owner, url, origin;
before(async t => {
  t.after(() => owner?.end());
  const service = await startService(t);
  origin = service.origin;
  const { ownerUrl } = service;
  url = ownerUrl;
  await exec(process.execPath, ['dist/migrate.js'], { env: { DATABASE_URL: url } });
  owner = new Client({ connectionString: url });
  await owner.connect();
  await owner.query("CREATE ROLE signpuddle_import LOGIN PASSWORD 'synthetic-import'; GRANT CONNECT ON DATABASE health_test TO signpuddle_import");
  await owner.query(await readFile('db/import-grants.sql', 'utf8'));
  const operator = new URL(ownerUrl);
  operator.username = 'signpuddle_import';
  operator.password = 'synthetic-import';
  url = operator.href;
});

beforeEach(() => owner.query('TRUNCATE collections,legacy_catalogs CASCADE'));

const snapshot = (t, ...numbers) => legacySnapshot(t, url, ...numbers);

test('dry run isolates writes, apply scopes sid and publishes searchable Entries with original history', async t => {
  const { run, root } = await snapshot(t, 41, 42);
  const plan = await run('--dry-run', 41);
  assert.deepEqual(plan.entries, { source: 1, accepted: 1, skipped: 0, rejected: 0 });
  assert.deepEqual(await readdir(root), []);
  assert.equal((await owner.query('SELECT * FROM collections')).rowCount, 0);
  await run('--apply', 41);
  const { rows } = await owner.query(`SELECT legacy_sgn, legacy_sid, name, region, e.attribution, e.created_at, e.updated_at,
    terms, e.signtext, e.source, e.detail, e.text FROM public_entries e JOIN entries x ON x.id=e.id JOIN collections c ON c.id=e.collection_id`);
  assert.deepEqual(rows, [{ legacy_sgn: 41, legacy_sid: 9, name: 'Invented 41', region: 'BR-SP',
    attribution: 'Imaginary author', created_at: new Date('2010-01-01T12:00:00Z'), updated_at: new Date('2011-02-03T12:00:00Z'),
    terms: ['Flôr', 'Flower'], signtext: 'R520x520S10011490x490', source: 'Book', detail: 'Detail', text: 'Private phrase' }]);
  await run('--apply', 42);
  assert.equal((await owner.query("SELECT * FROM public_terms WHERE search_key='flôr'")).rowCount, 2);
  assert.equal((await owner.query("SELECT * FROM public_symbols WHERE part='sequence' AND base='100'")).rowCount, 2);
});

test('Split retains first public credit and only known revisions across snapshot updates and replay', async t => {
  const { source, run, dir } = await snapshot(t, 49);
  await grantVisits(owner);
  await owner.query('GRANT SELECT ON public_collections, public_entries, public_terms TO health_probe');
  source.exec("INSERT INTO puddleuser VALUES('sgn49','Secret evidence',3)");
  await run('--apply');
  const files = join(dir, 'media', 'sgn49', '9');
  await mkdir(files, { recursive: true });
  await writeFile(join(files, 'example.png'), sample('png'));
  source.exec(`UPDATE entries SET attribution='Current author', updated_at='2012-10-01T10:00:00Z';
    UPDATE terms SET language='pt-BR' WHERE ordinal=1;
    INSERT INTO attachments VALUES (49,9,'a','example.png','image/png')`);
  await run('--apply');
  assert.equal((await run('--resume')).entries.skipped, 1);
  const { rows: [item] } = await owner.query('SELECT collection_id, id FROM entries');
  const path = origin + '/en/collections/' + item.collection_id + '/entries/' + item.id;
  const response = await fetch(path);
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.deepEqual(html.match(/Revision [0-9]+/g), ['Revision 2', 'Revision 1']);
  assert.match(html, /Original credit.*Imaginary author/s);
  assert.match(html, /Attribution · .*Current author/);
  assert.match(html, /Revision 2.*2012-10-01.*Terms · Attribution · Attachments.*Revision 1.*2011-02-03.*Imported/s);
  assert.match(html, /Earlier revisions are unavailable/);
  assert.doesNotMatch(html, /Secret evidence|puddleuser|entry-import/);
  await owner.query("UPDATE collections SET archived_at=now()");
  const hidden = await fetch(path);
  assert.equal(hidden.status, 404);
  assert.doesNotMatch(await hidden.text(), /Imaginary author|Current author|Revision history/);
});

test('restart skips durable checkpoints, reconciles deltas and protects local edits and retired identities', async t => {
  const { source, run } = await snapshot(t, 51, 52);
  await owner.query(`ALTER TABLE collections ADD CONSTRAINT interrupt CHECK (legacy_sgn<>52)`);
  await run('--apply', undefined, 1);
  await owner.query('ALTER TABLE collections DROP CONSTRAINT interrupt');
  const resumed = await run('--resume');
  assert.deepEqual(resumed.entries, { source: 2, accepted: 1, skipped: 1, rejected: 0 });
  assert.equal((await run('--apply')).collections.skipped, 2);
  source.exec("UPDATE entries SET text='Second version' WHERE sgn=51; UPDATE collections SET name='Edited' WHERE sgn=51");
  assert.equal((await run('--reconcile', 51, 2)).entries.rejected, 1);
  assert.equal((await run('--apply', 51)).entries.accepted, 1);
  assert.equal((await run('--reconcile')).entries.skipped, 2);
  const current = `SELECT e.id, text, revision, name FROM entries e JOIN collections c ON c.id=e.collection_id WHERE legacy_sgn=51`;
  const { rows: [edited] } = await owner.query(current);
  assert.equal(edited.text, 'Second version');
  assert.equal(edited.name, 'Edited');
  assert.equal(edited.revision, 2);
  await owner.query("UPDATE entries SET revision=revision+1, text='Local' WHERE id=$1", [edited.id]);
  source.exec("UPDATE entries SET text='Third version' WHERE sgn=51");
  const conflict = await run('--apply', 51, 2);
  assert.equal(conflict.conflicts, 1);
  assert.equal((await owner.query(current)).rows[0].text, 'Local');
  source.exec('DELETE FROM entries WHERE sgn=52; DELETE FROM terms WHERE sgn=52');
  assert.equal((await run('--reconcile', 52, 2)).missing, 1);
});

test('quarantine all duplicates, bad FSW and orphan terms, keep partial Collections unpublished and uncertain defaults closed', async t => {
  const { source, run } = await snapshot(t, 61, 62);
  source.exec(`
    UPDATE collections SET public_level=NULL WHERE sgn=62;
    INSERT INTO entries SELECT sgn,10,sign,NULL,NULL,NULL,NULL,NULL,created_at,updated_at FROM entries WHERE sgn=61;
    INSERT INTO entries SELECT * FROM entries WHERE sid=10;
    INSERT INTO entries SELECT sgn,11,'Secret invalid sign',NULL,NULL,NULL,NULL,NULL,created_at,updated_at FROM entries WHERE sid=9 AND sgn=61;
    INSERT INTO terms VALUES (61,12,1,'Secret orphan',NULL);
  `);
  const report = await run('--apply', undefined, 2);
  assert.equal(report.entries.rejected, 3);
  assert.equal(report.policyReview, 1);
  assert.equal(report.quarantine.length, 4);
  const { rows } = await owner.query(`SELECT legacy_sgn,published,public_level,registered_level FROM collections
    WHERE legacy_sgn IN (61,62) ORDER BY legacy_sgn`);
  assert.deepEqual(rows, [
    { legacy_sgn: 61, published: false, public_level: 1, registered_level: 2 },
    { legacy_sgn: 62, published: true, public_level: 0, registered_level: 0 },
  ]);
  source.exec('DELETE FROM entries WHERE sid<>9; DELETE FROM terms WHERE sid=12');
  assert.equal((await run('--resume', 61)).entries.skipped, 1);
  assert.equal((await owner.query("SELECT * FROM public_collections WHERE name='Invented 61'")).rowCount, 1);
  source.exec('INSERT INTO collections SELECT * FROM collections WHERE sgn=61');
  assert.equal((await run('--apply', 61, 2)).collections.rejected, 2);
});

test('only exact, unique authorized puddleuser mappings become pending, zero removes pending access', async t => {
  const { source, run } = await snapshot(t, 71, 72);
  source.exec(`CREATE TABLE users(user,password);
    INSERT INTO users VALUES('Secret administrator','Secret credential');
    INSERT INTO puddleuser VALUES ('sgn71','Secret',1),('sgn71','secret',2),('sgn71',' Secret ',3),
      ('sgn71','Secret B',4),('sgn71','Secret C',5),('sgn71','Secret D',0),
      ('sgn72','Secret',5),('sgn72','Secret',1),('sgn72','Secret E',6),('sgn72','Secret F','5');`);
  const result = await run('--apply', undefined, 2);
  assert.equal(result.pending, 5);
  assert.deepEqual(result.grants, { source: 10, accepted: 6, skipped: 0, rejected: 4 });
  const query = "SELECT username,level FROM pending_grants WHERE source='sp20' AND disposition='pending' ORDER BY level";
  assert.deepEqual((await owner.query(query)).rows.map(r => r.username), ['Secret', 'secret', ' Secret ', 'Secret B', 'Secret C']);
  assert.equal((await owner.query('SELECT * FROM principals')).rowCount, 0);
  assert.equal((await owner.query('SELECT * FROM collection_grants')).rowCount, 0);
  assert.equal((await run('--reconcile', 71)).grants.skipped, 6);
  source.exec("UPDATE puddleuser SET security=0 WHERE user='Secret C'");
  await run('--apply', 71);
  assert.equal((await run('--reconcile', 71)).pending, 4);
  await owner.query("UPDATE pending_grants SET disposition='revoked' WHERE level=1");
  source.exec("UPDATE puddleuser SET security=5 WHERE user='Secret' AND puddle='sgn71'");
  assert.equal((await run('--resume', 71, 2)).conflicts, 1);
  source.exec("DROP TABLE puddleuser; CREATE VIEW puddleuser AS SELECT 'sgn71' AS puddle,user,5 AS security FROM users");
  await run('--apply', 71, 1);
});

test('sniff attachments, isolate rehearsals, reconcile bytes and withdraw public paths on a policy delta', async t => {
  const { source, dir, root, run, file } = await snapshot(t, 81, 82);
  const files = join(dir, 'media', 'sgn81', '9');
  const other = join(dir, 'media', 'sgn82', '9');
  await mkdir(files, { recursive: true });
  await mkdir(other, { recursive: true });
  const png = sample('png');
  await writeFile(join(files, 'Secret.png'), png);
  await symlink(join(files, 'Secret.png'), join(other, 'link.png'));
  source.exec(`INSERT INTO attachments VALUES (81,9,'a','Secret.png','image/png'),(82,9,'a','link.png','image/png')`);
  const original = await readFile(file);
  await run('--dry-run', 81);
  assert.deepEqual(await readdir(root), []);
  const applied = await run('--apply', undefined, 2);
  assert.equal(applied.attachments.rejected, 1);
  assert.equal(applied.attachments.accepted, 1);
  assert.deepEqual(await readFile(file), original);
  const { rows: [media] } = await owner.query(`SELECT c.id AS cid,m.id,object_key,sha256,media_generation FROM media m
    JOIN entries e ON e.id=m.entry_id JOIN collections c ON c.id=e.collection_id WHERE legacy_sgn=81`);
  assert.deepEqual(media.sha256, createHash('sha256').update(png).digest());
  const path = join(root, 'public', media.cid, media.media_generation, media.id + '.png');
  assert.deepEqual(await readFile(path), png);
  assert.equal((await run('--resume', 81)).attachments.skipped, 1);
  assert.equal((await run('--reconcile', 81)).verified, 1);
  source.exec('UPDATE collections SET public_level=0,registered_level=0 WHERE sgn=81');
  await run('--apply', 81);
  await assert.rejects(readFile(path), { code: 'ENOENT' });
  await writeFile(join(root, 'objects', media.cid, media.object_key), 'broken');
  assert.equal((await run('--reconcile', 81, 2)).attachments.rejected, 1);
  await writeFile(join(other, 'fake.png'), 'Secret');
  source.exec("UPDATE attachments SET filename='fake.png' WHERE sgn=82");
  assert.equal((await run('--apply', 82, 2)).attachments.rejected, 1);
  source.exec("UPDATE attachments SET filename='../Secret.png' WHERE sgn=82");
  assert.equal((await run('--apply', 82, 2)).attachments.rejected, 1);
});

test('reviewed UI Catalog seeds map old UI numbers, ambiguous or unreviewed catalogs stay out', async t => {
  const { source, run } = await snapshot(t);
  source.exec(`INSERT INTO messages VALUES (18,'pt-BR','media','Secret seed',1),(18,'pt-BR','accept','Aceitar',1),
    (19,'pt','accept','Secret',0),(20,'pt','accept','Secret',1),(20,'ar','media','Secret',1)`);
  const report = await run('--apply', undefined, 2);
  assert.deepEqual(report.catalogs, { source: 3, accepted: 1, skipped: 0, rejected: 2 });
  assert.deepEqual((await owner.query('SELECT ui,locale,messages FROM legacy_catalogs')).rows,
    [{ ui: 18, locale: 'pt-BR', messages: { accept: 'Aceitar', media: 'Secret seed' } }]);
  await owner.query('GRANT SELECT ON legacy_ui TO health_probe');
  const response = await fetch(origin + '/?ui=18', { redirect: 'manual' });
  assert.equal(response.headers.get('location'), '/pt-BR/');
  source.exec('DELETE FROM messages WHERE ui<>18');
  assert.equal((await run('--reconcile')).catalogs.skipped, 1);
  await owner.query("UPDATE legacy_catalogs SET messages='{}'");
  assert.equal((await run('--apply', undefined, 2)).conflicts, 1);
});

test('reconciliation detects missing Collections, term drift and altered pending levels even without a revision bump', async t => {
  const { source, run } = await snapshot(t, 91, 92);
  source.exec("INSERT INTO puddleuser VALUES ('sgn91','Secret',2)");
  await run('--apply');
  source.exec('DELETE FROM collections WHERE sgn=92; DELETE FROM entries WHERE sgn=92; DELETE FROM terms WHERE sgn=92');
  await owner.query("UPDATE pending_grants SET level=5; UPDATE terms SET term='Local' WHERE ordinal=1");
  const report = await run('--reconcile', undefined, 2);
  assert.equal(report.missing, 1);
  assert.equal(report.entries.rejected, 1);
  assert.equal(report.grants.rejected, 1);
  source.exec("UPDATE entries SET text='Changed'; UPDATE puddleuser SET security=1");
  assert.equal((await run('--apply', 91, 2)).conflicts, 2);
});

test('embedded NULs cannot turn invalid records into valid identities, grants or FSW', async t => {
  const { run, source } = await snapshot(t, 101);
  source.exec(`INSERT INTO puddleuser VALUES ('sgn101'||char(0)||'extra','Secret',5),('sgn101','Secret'||char(0),3);
    UPDATE entries SET sign=sign||char(0)||'extra'`);
  const result = await run('--apply', undefined, 2);
  assert.equal(result.grants.rejected, 2);
  assert.equal(result.entries.rejected, 1);
  assert.equal(result.pending, 0);
});

test('quarantine accounts for every dependent once, including oversized integers and late failures', async t => {
  const { run, source } = await snapshot(t, 111, 112);
  source.exec(`INSERT INTO entries SELECT * FROM entries WHERE sgn=111;
    INSERT INTO attachments VALUES (111,9,'a','Secret.png','image/png');
    DELETE FROM collections WHERE sgn=112;
    INSERT INTO puddleuser VALUES ('sgn112','Secret B',1),('sgn111','Secret C',9223372036854775807);
    INSERT INTO collections(sgn) VALUES(9223372036854775807);
    WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<105)
      INSERT INTO terms SELECT 111,10,i,'Secret',NULL FROM n;`);
  const result = await run('--apply', undefined, 2);
  assert.equal(result.entries.rejected, 3);
  assert.equal(result.terms.rejected, 109);
  assert.equal(result.attachments.rejected, 1);
  assert.equal(result.grants.rejected, 2);
  assert.equal(result.quarantine.length, result.rejected);
});

test('unexpected pending access cannot pass reconciliation or be overwritten', async t => {
  const { run } = await snapshot(t, 121);
  await run('--apply');
  await owner.query(`INSERT INTO pending_grants(collection_id,source,username,level)
    SELECT id,'sp20','Secret additional',5 FROM collections`);
  const report = await run('--reconcile', 121, 2);
  assert.equal(report.pending, 1);
  assert.equal(report.missing, 1);
});

test('audit policy changes and preserve local withdrawal on replay', async t => {
  const { source, run } = await snapshot(t, 131);
  await run('--apply');
  source.exec("UPDATE collections SET region='BR-RJ',public_level=0,registered_level=0");
  await run('--apply');
  const { rows: [event] } = await owner.query('SELECT * FROM audit_events ORDER BY occurred_at DESC LIMIT 1');
  assert.equal(event.operator_name, 'signpuddle_import');
  assert.equal(event.old_policy?.region, 'BR-SP');
  assert.equal(event.new_policy.region, 'BR-RJ');
  assert.equal(event.old_policy.public_level, 1);
  assert.equal(event.new_policy.public_level, 0);
  await owner.query('UPDATE collections SET published=false');
  assert.equal((await run('--resume', 131, 2)).conflicts, 1);
  assert.equal((await owner.query('SELECT * FROM collections WHERE published')).rowCount, 0);
});

test('sp20 snapshot round-trips through dry run, apply and reconciliation', async t => {
  const { dir, file, run } = await snapshot(t);
  const data = join(dir, 'data');
  await mkdir(join(data, 'spml'), { recursive: true });
  await mkdir(join(data, 'sgn', '4'), { recursive: true });
  await writeFile(join(data, 'sgn', '4', '9.png'), sample('png'));
  await writeFile(join(data, 'spml', 'sgn4.spml'), `<spml type="sgn" puddle="4">
    <term>American Sign Language</term>
    <entry id="9" cdt="1262347200" mdt="1296734400" usr="Invented">
      <term>AS10011L520x520S10000490x490</term><term>Flower</term>
      <text>Private phrase</text><src>Book</src><video>clip</video>
    </entry></spml>`);
  await writeFile(join(data, 'spml', 'ui1.spml'), `<spml type="ui" puddle="1">
    <entry id="1"><term>search</term><text>Search</text></entry></spml>`);
  await exec(process.execPath, ['dist/src/signpuddle-snapshot.js', '--sp20-data', data, '--out', file, '--all']);
  const plan = await run('--dry-run');
  assert.equal(plan.owners.review, 1);
  assert.equal(plan.entries.accepted, 1);
  assert.equal(plan.catalogs.accepted, 1);
  assert.equal(plan.attachments.accepted, 1);
  assert.equal((await owner.query('SELECT * FROM entries')).rowCount, 0);
  assert.equal((await run('--apply')).entries.accepted, 1);
  const { rows } = await owner.query(`SELECT legacy_sgn, legacy_sid, name, sign, term, source, detail, attribution,
    e.created_at, e.updated_at FROM entries e JOIN collections c ON c.id=e.collection_id JOIN terms ON entry_id=e.id`);
  assert.deepEqual(rows, [{ legacy_sgn: 4, legacy_sid: 9, name: 'American Sign Language',
    sign: 'AS10011L520x520S10000490x490', term: 'Flower', source: 'Book', detail: 'clip', attribution: 'Invented',
    created_at: new Date('2010-01-01T12:00:00Z'), updated_at: new Date('2011-02-03T12:00:00Z') }]);
  const report = await run('--reconcile');
  assert.equal(report.entries.skipped, 1);
  assert.equal(report.verified, 1);
  assert.equal(report.catalogs.skipped, 1);
});

test('only approved original usr survives conversion as exact scoped ownership evidence', async t => {
  const { dir, file, run } = await snapshot(t);
  const data = join(dir, 'data');
  await mkdir(join(data, 'spml'), { recursive: true });
  const files = new Map([[41, ' Secret Café '], [42, 'secret Cafe\u0301']]);
  for (const [sgn, usr] of files) {
    await writeFile(join(data, 'spml', 'sgn' + sgn + '.spml'), `<spml type="sgn" puddle="${sgn}">
      <entry id="9" usr="${usr}"><term>M520x520S10000490x490</term></entry>
      <entry id="10" usr=" "><term>M520x520S10000490x490</term></entry></spml>`);
  }
  const convert = async (...options) => {
    const { stdout, stderr } = await exec(process.execPath, ['dist/signpuddle-snapshot.js',
      '--sp20-data', data, '--out', file, '--all', ...options]);
    assert.doesNotMatch(stdout + stderr, /secret|caf/i);
    return JSON.parse(stdout);
  };
  assert.equal((await convert()).entry_owners, undefined);
  for (let pass = 0; pass < 2; pass++) {
    assert.equal((await convert('--trust-usr')).entry_owners, 2);
    const db = new DatabaseSync(file, { readOnly: true });
    const rows = db.prepare('SELECT * FROM entry_owners ORDER BY sgn').all();
    db.close();
    assert.deepEqual(rows.map(row => ({ ...row })), [...files].map(([sgn, username]) => ({
      source: 'sp20', sgn, sid: 9, username, provenance: 'spml-usr',
      checkpoint: createHash('sha256').update(JSON.stringify(['sp20', sgn, 9, 'spml-usr', username])).digest('hex'),
    })));
    const original = await readFile(file);
    const expected = { accepted: pass ? 0 : 2, skipped: pass ? 2 : 0, review: 2, transferred: 0 };
    assert.deepEqual((await run('--dry-run')).owners, expected);
    if (!pass) assert.equal((await owner.query('SELECT * FROM entries')).rowCount, 0);
    assert.deepEqual((await run('--apply')).owners, expected);
    assert.deepEqual((await run('--reconcile')).owners, { accepted: 0, skipped: 2, review: 2, transferred: 0 });
    assert.deepEqual(await readFile(file), original);
  }
  const { rows } = await owner.query(`SELECT o.source, o.sgn, o.sid, o.username, o.provenance, e.attribution,
      e.original_credit, e.owner_id, e.revision, m.outcome
    FROM legacy_entry_owners o JOIN entries e ON e.id=o.entry_id AND e.legacy_sid=o.sid
    JOIN collections c ON c.id=e.collection_id AND c.legacy_sgn=o.sgn
    JOIN migration_items m ON m.source=o.source AND m.collection_id=c.id AND m.entity='entries'
      AND m.source_key=o.source_key AND m.revision=e.revision AND m.owner_digest IS NOT NULL ORDER BY o.sgn`);
  assert.deepEqual(rows, [...files].map(([sgn, username]) => ({ source: 'sp20', sgn, sid: 9,
    username, provenance: 'spml-usr', attribution: username, original_credit: username, owner_id: null,
    revision: 1, outcome: 'accepted' })));
  for (const table of ['principals', 'pending_grants', 'collection_grants', 'claim_bindings']) {
    assert.equal((await owner.query('SELECT * FROM ' + table)).rowCount, 0);
  }
});

function ownerExport(source) {
  source.exec('CREATE TABLE entry_owners(source,sgn,sid,username,provenance,checkpoint)');
  const add = source.prepare("INSERT INTO entry_owners VALUES ('sp20',?,9,?,?,?)");
  return (sgn, username, provenance = 'reviewed') => add.run(BigInt(sgn), username, provenance,
    createHash('sha256').update(JSON.stringify(['sp20', sgn, 9, provenance, username])).digest('hex'));
}

test('approved aliases backfill once without publishing evidence or changing credit, even after transfer', async t => {
  const { source, run } = await snapshot(t, 141);
  await run('--apply');
  const { rows: [entry] } = await owner.query('SELECT id,collection_id FROM entries');
  const add = ownerExport(source);
  const names = ['Secret', 'secret', ' Secret ', 'Secret Café', 'Secret Cafe\u0301'];
  for (const name of names) add(141, name);
  add(141, 'Secret');
  add(141, 'Secret', 'spml-usr');
  assert.equal((await run('--reconcile', 141, 2)).missing, 1);
  assert.equal((await run('--apply')).owners.accepted, 1);
  assert.equal((await run('--resume')).owners.skipped, 1);
  const stored = async () => (await owner.query('SELECT username FROM legacy_entry_owners')).rows.map(r => r.username).sort();
  assert.deepEqual(await stored(), names.sort());
  assert.deepEqual((await owner.query('SELECT revision,attribution,original_credit,owner_id FROM entries')).rows,
    [{ revision: 1, attribution: 'Imaginary author', original_credit: 'Imaginary author', owner_id: null }]);
  await grantVisits(owner);
  await owner.query('GRANT SELECT ON public_collections, public_entries, public_terms TO health_probe');
  const page = await fetch(origin + '/en/collections/' + entry.collection_id + '/entries/' + entry.id);
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /Imaginary author/);
  assert.doesNotMatch(html, /secret|spml-usr|reviewed/i);
  source.exec("UPDATE entries SET attribution='New display credit'");
  await run('--apply');
  assert.equal((await run('--reconcile')).owners.skipped, 1);
  const { rows: [recipient] } = await owner.query("INSERT INTO principals(issuer,subject) VALUES ('local','recipient') RETURNING id");
  await owner.query('UPDATE entries SET owner_id=$1', [recipient.id]);
  assert.equal((await run('--resume')).owners.transferred, 1);
  add(141, 'Secret replacement');
  assert.equal((await run('--apply', 141, 2)).conflicts, 1);
  assert.deepEqual(await stored(), names);
  assert.deepEqual((await owner.query('SELECT id,owner_id,revision,attribution,original_credit FROM entries')).rows,
    [{ id: entry.id, owner_id: recipient.id, revision: 2, attribution: 'New display credit', original_credit: 'Imaginary author' }]);
});

test('missing, inconsistent or ambiguous evidence leaves the whole Entry unowned for review', async t => {
  const { source, run } = await snapshot(t, 151, 152, 153, 154, 155, 156, 157);
  const add = ownerExport(source);
  for (let n = 151; n <= 157; n++) add(n, 'Secret original', 'spml-usr');
  add(151, 'Secret other', 'spml-usr');
  add(152, 'Secret other');
  source.exec(`UPDATE entry_owners SET provenance=NULL WHERE sgn=152 AND username='Secret other';
    UPDATE entry_owners SET source='other' WHERE sgn=153;
    UPDATE entry_owners SET username=username||char(0)||'extra' WHERE sgn=154;
    UPDATE entry_owners SET username=CAST(x'80' AS TEXT) WHERE sgn=155;
    UPDATE entry_owners SET checkpoint=(SELECT checkpoint FROM entry_owners WHERE sgn=153) WHERE sgn=156;
    UPDATE entry_owners SET checkpoint=NULL WHERE sgn=157;
    INSERT INTO entry_owners SELECT source,158,sid,username,provenance,checkpoint FROM entry_owners WHERE sgn=157`);
  assert.equal((await run('--dry-run', 152)).owners.review, 1);
  assert.equal((await run('--apply')).owners.review, 8);
  assert.equal((await owner.query('SELECT * FROM legacy_entry_owners')).rowCount, 0);
  assert.equal((await owner.query(`SELECT * FROM entries WHERE owner_id IS NULL
    AND attribution='Imaginary author' AND original_credit=attribution`)).rowCount, 7);
  source.exec('ALTER TABLE entry_owners RENAME TO unchecked; CREATE VIEW entry_owners AS SELECT * FROM unchecked');
  await run('--apply', undefined, 1);
});

test('local edits, invalid checkpoints and drifted owner sets cannot be blessed by replay', async t => {
  const { source, run } = await snapshot(t, 161, 162, 163, 164);
  await run('--apply');
  const add = ownerExport(source);
  for (let n = 161; n <= 164; n++) add(n, 'Secret original');
  await owner.query(`UPDATE entries SET attribution='Local', revision=revision+1
      WHERE collection_id=(SELECT id FROM collections WHERE legacy_sgn=161);
    UPDATE migration_items SET outcome='partial' WHERE entity='entries'
      AND collection_id=(SELECT id FROM collections WHERE legacy_sgn=162);
    INSERT INTO principals(issuer,subject) VALUES ('local','earlier');
    UPDATE entries SET owner_id=(SELECT id FROM principals WHERE subject='earlier')
      WHERE collection_id=(SELECT id FROM collections WHERE legacy_sgn=164)`);
  assert.equal((await run('--apply', 161, 2)).conflicts, 1);
  assert.equal((await run('--resume', 162, 2)).conflicts, 1);
  await run('--apply', 163);
  await owner.query("UPDATE legacy_entry_owners SET username='Secret drift'");
  assert.equal((await run('--reconcile', 163, 2)).conflicts, 1);
  source.exec("UPDATE entries SET text='Changed' WHERE sgn=163");
  assert.equal((await run('--apply', 163, 2)).conflicts, 1);
  assert.equal((await run('--apply', 164)).owners.transferred, 1);
  assert.deepEqual((await owner.query('SELECT sgn,username FROM legacy_entry_owners')).rows,
    [{ sgn: 163, username: 'Secret drift' }]);
  assert.equal((await owner.query("SELECT FROM entries WHERE attribution='Local' AND original_credit='Imaginary author'")).rowCount, 1);
  assert.equal((await owner.query("SELECT FROM entries WHERE text='Changed'")).rowCount, 0);
});

test('trusted conversion rejects duplicate attributes or skipped duplicate IDs without replacing the snapshot', async t => {
  const { dir, file } = await snapshot(t);
  const data = join(dir, 'data');
  await mkdir(join(data, 'spml'), { recursive: true });
  const before = await readFile(file);
  for (const entries of [
    '<entry id="9" usr="Secret one" usr="Secret two"><term>M520x520S10000490x490</term></entry>',
    '<entry id="9" usr="Secret one"/><entry id="9" usr="Secret two"><term>M520x520S10000490x490</term></entry>',
  ]) {
    await writeFile(join(data, 'spml', 'sgn4.spml'), `<spml type="sgn" puddle="4">${entries}</spml>`);
    const result = await exec(process.execPath, ['dist/signpuddle-snapshot.js',
      '--sp20-data', data, '--out', file, '--all', '--trust-usr']).catch(e => e);
    assert.equal(result.code, 1);
    assert.doesNotMatch(result.stdout + result.stderr, /Secret/);
    assert.deepEqual(await readFile(file), before);
  }
});

test('a verified usr longer than public attribution survives intact as private evidence', async t => {
  const { dir, file, run } = await snapshot(t);
  const data = join(dir, 'data');
  await mkdir(join(data, 'spml'), { recursive: true });
  const username = 'Secret'.padEnd(201, 'é');
  await writeFile(join(data, 'spml', 'sgn4.spml'), `<spml type="sgn" puddle="4">
    <entry id="9" usr="${username}"><term>M520x520S10000490x490</term></entry></spml>`);
  const { stdout, stderr } = await exec(process.execPath, ['dist/signpuddle-snapshot.js',
    '--sp20-data', data, '--out', file, '--all', '--trust-usr']);
  assert.doesNotMatch(stdout + stderr, /Secret/);
  assert.equal(JSON.parse(stdout).skippedEntries, 0);
  assert.equal((await run('--apply')).owners.accepted, 1);
  assert.deepEqual((await owner.query(`SELECT username,attribution,original_credit FROM entries e
    JOIN legacy_entry_owners o ON o.entry_id=e.id`)).rows, [{ username, attribution: null, original_credit: null }]);
});

test('an ownership conflict cannot advance the Entry checkpoint of a partial Collection', async t => {
  const { source, run } = await snapshot(t, 171);
  const add = ownerExport(source);
  add(171, 'Secret first');
  source.exec("INSERT INTO terms VALUES (171,10,1,'Orphan',NULL)");
  assert.equal((await run('--apply', 171, 2)).owners.accepted, 1);
  source.exec("DELETE FROM terms WHERE sid=10; DELETE FROM entry_owners; UPDATE entries SET text='Conflict'");
  add(171, 'Secret replacement');
  assert.equal((await run('--resume', 171, 2)).conflicts, 1);
  const query = `SELECT e.text,e.revision,m.revision AS checkpoint,c.published,o.username
    FROM entries e JOIN collections c ON c.id=e.collection_id
    JOIN legacy_entry_owners o ON o.entry_id=e.id
    JOIN migration_items m ON m.collection_id=c.id AND m.source_key=o.source_key`;
  assert.deepEqual((await owner.query(query)).rows,
    [{ text: 'Private phrase', revision: 1, checkpoint: 1, published: false, username: 'Secret first' }]);
  source.exec('DELETE FROM entry_owners');
  add(171, 'Secret first');
  assert.equal((await run('--resume')).owners.skipped, 1);
  assert.deepEqual((await owner.query(query)).rows,
    [{ text: 'Conflict', revision: 2, checkpoint: 2, published: true, username: 'Secret first' }]);
});

test('adding only ownership evidence preserves published media and the previous Static Export', async t => {
  const { source, run, dir } = await snapshot(t, 181);
  const files = join(dir, 'media', 'sgn181', '9');
  await mkdir(files, { recursive: true });
  await writeFile(join(files, 'example.png'), sample('png'));
  source.exec("INSERT INTO attachments VALUES (181,9,'a','example.png','image/png')");
  await run('--apply');
  await owner.query("UPDATE exports SET generation=gen_random_uuid(), status='succeeded', manifest='{}'");
  const publication = async () => (await owner.query(`SELECT c.content_revision,c.media_generation,
    x.generation,x.status,x.manifest FROM collections c JOIN exports x ON x.collection_id=c.id`)).rows;
  const before = await publication();
  assert.ok(before[0].generation);
  ownerExport(source)(181, 'Secret');
  assert.equal((await run('--apply')).owners.accepted, 1);
  assert.deepEqual(await publication(), before);
  assert.equal((await owner.query("SELECT FROM audit_events WHERE action='legacy-import'")).rowCount, 2);
});
