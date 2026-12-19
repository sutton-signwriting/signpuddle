import { lookupFolding } from 'unicode-case-folding';
import { readFile } from 'node:fs/promises';
import { Client } from 'pg';

if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
const db = new Client({ connectionString: process.env.DATABASE_URL });
await db.connect();
try {
  await db.query('BEGIN');
  await db.query('CREATE TABLE IF NOT EXISTS schema_migrations (version integer PRIMARY KEY)');
  await db.query('LOCK TABLE schema_migrations IN EXCLUSIVE MODE');
  const applied = await db.query('SELECT version FROM schema_migrations WHERE version = 1');
  if (!applied.rowCount) {
    await db.query(await readFile('db/001-collections.sql', 'utf8'));
    await db.query(`INSERT INTO countries SELECT alpha_2 FROM
      jsonb_to_recordset($1::jsonb->'3166-1') AS countries(alpha_2 text)`,
      [await readFile('vendor/iso-codes/iso_3166-1.json', 'utf8')]);
    await db.query(`INSERT INTO subdivisions SELECT left(code, 2), code, name FROM
      jsonb_to_recordset($1::jsonb->'3166-2') AS regions(code text, name text)`,
      [await readFile('vendor/iso-codes/iso_3166-2.json', 'utf8')]);
    await db.query('INSERT INTO schema_migrations VALUES (1)');
  }
  if (!(await db.query('SELECT version FROM schema_migrations WHERE version = 2')).rowCount) {
    const { inventory } = await import('./signwriting.js');
    await db.query(await readFile('db/002-entries.sql', 'utf8'));
    await db.query(`INSERT INTO iswa_symbols SELECT * FROM
      jsonb_to_recordset($1) AS glyph(symkey text, width integer, height integer)`, [JSON.stringify(inventory)]);
    const folds: Record<string, string> = {};
    for (let code = 1; code <= 0x10ffff; code++) {
      const mapping = lookupFolding(code);
      if (mapping) folds[String.fromCodePoint(code)] = String.fromCodePoint(...mapping);
    }
    await db.query('INSERT INTO case_folds SELECT * FROM jsonb_each_text($1)', [folds]);
    await db.query('INSERT INTO schema_migrations VALUES (2)');
  }
  for (const [version, file] of [
    [3, 'db/003-login.sql'],
    [4, 'db/004-renewal.sql'],
    [5, 'db/005-backchannel-logout.sql'],
    [6, 'db/006-collection-access.sql'],
    [7, 'db/007-local-accounts.sql'],
    [8, 'db/008-drafts.sql'],
    [9, 'db/009-word-search.sql'],
    [10, 'db/010-sign-search.sql'],
    [11, 'db/011-alphabet.sql'],
    [12, 'db/012-media.sql'],
    [13, 'db/013-legacy.sql'],
    [14, 'db/014-claims.sql'],
    [15, 'db/015-web-import.sql'],
    [16, 'db/016-exports.sql'],
    [17, 'db/017-bookmarks.sql'],
    [18, 'db/018-activity.sql'],
    [19, 'db/019-restore-fsw.sql'],
    [20, 'db/020-term-languages.sql'],
    [21, 'db/021-entry-topic.sql'],
    [22, 'db/022-visit-bookmarks.sql'],
    [23, 'db/023-saved-entries.sql'],
    [24, 'db/024-entry-reference.sql'],
    [25, 'db/025-return-save.sql'],
    [26, 'db/026-login-windows.sql'],
    [27, 'db/027-draft-term-languages.sql'],
    [28, 'db/028-entry-revisions.sql'],
    [29, 'db/029-entry-owner.sql'],
    [30, 'db/030-legacy-entry-owners.sql'],
    [31, 'db/031-legacy-entry-transfers.sql'],
    [32, 'db/032-entry-reassignment.sql'],
    [33, 'db/033-authorization-revision.sql'],
    [34, 'db/034-grant-reviews.sql'],
    [35, 'db/035-collection-creation.sql'],
    [36, 'db/036-collection-settings.sql'],
    [37, 'db/037-import-approval.sql'],
    [38, 'db/038-public-downloads.sql'],
    [39, 'db/039-partner-choices.sql'],
  ] as const) {
    if ((await db.query('SELECT version FROM schema_migrations WHERE version = $1', [version])).rowCount) continue;
    await db.query(await readFile(file, 'utf8'));
    await db.query('INSERT INTO schema_migrations VALUES ($1)', [version]);
  }
  await db.query('COMMIT');
} catch {
  await db.query('ROLLBACK');
  console.error('Database migration failed');
  process.exitCode = 1;
} finally {
  await db.end();
}
