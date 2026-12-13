#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { dirname, join, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { DiskMedia } from './media-storage.js';
import { Pool } from 'pg';
import { openSnapshot, positive } from './legacy-snapshot.js';
import { verifyPublication } from './static-exports.js';
import { migrate } from './legacy-import.js';

async function run() {
  const { values } = parseArgs({ options: {
    snapshot: { type: 'string' }, sgn: { type: 'string' },
    cutover: { type: 'boolean' }, 'dry-run': { type: 'boolean' },
    apply: { type: 'boolean' }, resume: { type: 'boolean' }, reconcile: { type: 'boolean' },
  } });
  const url = process.env.DATABASE_URL;
  const selection = values.sgn === undefined ? undefined : Number(values.sgn);
  if (!url || !values.snapshot || (values.sgn !== undefined && (!positive(selection) || String(selection) !== values.sgn)) ||
      (values.cutover && (selection || !process.env.MEDIA_ROOT)) ||
      [values['dry-run'], values.apply, values.resume, values.reconcile, values.cutover].filter(Boolean).length !== 1) throw Error();
  const mode = values['dry-run'] ? 'dry-run' : values.reconcile || values.cutover ? 'reconcile' : 'apply';
  const file = await realpath(values.snapshot);
  const directory = dirname(file);
  const root = process.env.MEDIA_ROOT && await realpath(process.env.MEDIA_ROOT);
  if (root && ((root + sep).startsWith(directory + sep) || (directory + sep).startsWith(root + sep))) throw Error();
  const target = root ? new DiskMedia(root) : undefined;
  const scratch = mode === 'apply' && target ? undefined : await mkdtemp(join(tmpdir(), 'sp20-'));
  const pool = new Pool({ connectionString: url, max: 2 });
  pool.on('error', () => {});
  try {
    const staging = scratch ? new DiskMedia(scratch) : target!;
    const source = openSnapshot(file);
    try {
      const db = await pool.connect();
      db.on('error', () => {});
      try {
        if (values.cutover) {
          const { rows: [installation] } = await db.query('SELECT id FROM media_installation');
          await target!.checkInstance(installation.id, false);
        }
        const report = await migrate(pool, db, source, selection, mode, { directory, staging, target });
        if (!values.cutover) return report;
        // Ordinary replay intentionally ignores Entries created here. Never
        // mistake a clean replay for permission to discard those writes.
        const { rows: [counts] } = await db.query<{ additionalCollections: number; additionalEntries: number }>(`SELECT
          (SELECT count(*)::integer FROM collections c WHERE NOT EXISTS
            (SELECT FROM migration_items WHERE collection_id=c.id AND entity='collections' AND source='sp20')
          ) AS "additionalCollections",
          (SELECT count(*)::integer FROM entries WHERE legacy_sid IS NULL) AS "additionalEntries"`);
        return { ...report, ...counts, publication: await verifyPublication(db, root!) };
      } finally { db.release(true); }
    } finally { source.close(); }
  } finally {
    await pool.end();
    if (scratch) await rm(scratch, { recursive: true, force: true });
  }
}

try {
  const report = await run();
  console.log(JSON.stringify(report));
  if (report.rejected || report.missing) process.exitCode = 2;
  if ('publication' in report) {
    const { expected, verified, unexpected } = report.publication;
    if (report.additionalCollections || report.additionalEntries || !report.collections.source || !report.entries.source ||
        report.policyReview || report.verified !== report.attachments.source || !expected || expected !== verified || unexpected) process.exitCode = 2;
  }
} catch {
  console.error('Import failed. Check options, snapshot, database and storage.');
  process.exitCode = 1;
}
