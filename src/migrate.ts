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
  if (!(await db.query('SELECT version FROM schema_migrations WHERE version = 3')).rowCount) {
    await db.query(await readFile('db/003-login.sql', 'utf8'));
    await db.query('INSERT INTO schema_migrations VALUES (3)');
  }
  if (!(await db.query('SELECT version FROM schema_migrations WHERE version = 4')).rowCount) {
    await db.query(await readFile('db/004-renewal.sql', 'utf8'));
    await db.query('INSERT INTO schema_migrations VALUES (4)');
  }
  if (!(await db.query('SELECT version FROM schema_migrations WHERE version = 5')).rowCount) {
    await db.query(await readFile('db/005-backchannel-logout.sql', 'utf8'));
    await db.query('INSERT INTO schema_migrations VALUES (5)');
  }
  await db.query('COMMIT');
} catch {
  await db.query('ROLLBACK');
  console.error('Database migration failed');
  process.exitCode = 1;
} finally {
  await db.end();
}
