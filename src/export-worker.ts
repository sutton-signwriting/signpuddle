import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Pool } from 'pg';
import { entries, type Format } from './export-data.js';
import { verify, write } from './export-file.js';
import { eligiblePrivateExport } from './private-export-jobs.js';
import { expirePrivateExports } from './export-cleanup.js';
import { publish } from './static-exports.js';
export { reconcileExports, verifyPublication } from './static-exports.js';
import { checkStorage } from './media-publication.js';
import { DiskMedia } from './media-storage.js';
import { transaction } from './transaction.js';
import { workerLease, LeaseLost, type Claim } from './worker-lease.js';

const queue = workerLease({ table: 'exports', filter: 'true', onClaim: 'failure=NULL' });
type ExportClaim = Claim & { collection_id: string; revision: number; phase?: 'switch' };
type PrivateJob = ExportClaim & { actor_id: string; format: Format };
type PublicJob = ExportClaim & { actor_id: null };
type Job = PrivateJob | PublicJob;
type ExportContext = { pool: Pool; store: DiskMedia; root: string };

async function prepare({ pool, root }: ExportContext, job: PrivateJob, signal: AbortSignal) {
  const dir = join(root, 'export-private');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const args = [job.id, job.lease];
  const path = join(dir, job.lease);
  const info = await transaction(pool, async db => {
    await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    if (!(await db.query(`SELECT FROM exports WHERE ${queue.owned} AND ${eligiblePrivateExport}`, args)).rowCount) return;
    const source = entries(db, job.collection_id, job.format, () => { job.progress++; });
    const info = await write(path, source, signal);
    if (!await verify(path, info)) throw Error('Export verification failed');
    return info;
  }).catch(async error => {
    await rm(path, { force: true });
    throw error;
  });
  const outcome = await transaction(pool, async db => {
    // Start the eligibility statement with a fresh snapshot after both lock waits.
    await db.query('SELECT FROM collections WHERE id=$1 FOR SHARE', [job.collection_id]);
    await db.query('SELECT FROM exports WHERE id=$1 FOR UPDATE', [job.id]);
    if (info) {
      const result = await db.query(`UPDATE exports SET status='succeeded', manifest=$3,
        private_file=lease, progress=$4, lease=NULL, lease_until=NULL
        WHERE ${queue.lockedOwner} AND ${eligiblePrivateExport}`, [...args, info, job.progress]);
      if (result.rowCount) return 'saved';
    }
    const discarded = await db.query(`DELETE FROM exports WHERE ${queue.lockedOwner}`, args);
    return discarded.rowCount ? 'discarded' : 'lost';
  });
  if (outcome !== 'saved') await rm(path, { force: true });
  if (outcome === 'lost') throw new LeaseLost();
}

export function exportWorker(pool: Pool, root: string) {
  const store = new DiskMedia(root);
  const context = { pool, store, root };
  return async () => {
    await checkStorage(pool, store);
    await expirePrivateExports(pool, root);
    await pool.query('UPDATE media_installation SET exports_enabled=true WHERE NOT exports_enabled');
    const job = await queue.claim<Job>(pool);
    if (!job) return false;
    try {
      if (job.exhausted) {
        await queue.fail(pool, job, { status: 'failed', fields: { failure: 'lease' } });
        return true;
      }
      await processExport(context, job);
    } catch (error) {
      if (!(error instanceof LeaseLost)) throw error;
    }
    return true;
  };
}

async function processExport(context: ExportContext, job: Job) {
  const { pool } = context;
  const heartbeat = queue.heartbeat(pool, job);
  try {
    if (job.actor_id !== null) await prepare(context, job, heartbeat.signal);
    else await publish(context, {
      cid: job.collection_id, revision: job.revision, generation: job.lease, signal: heartbeat.signal,
      progress: () => { job.progress++; },
      switching: () => { job.phase = 'switch'; },
      recordSuccess: (db, manifest) => queue.complete(db, job, "status='succeeded', generation=lease",
        { manifest, progress: job.progress }),
    });
  } catch (error) {
    if (error instanceof LeaseLost) throw error;
    await queue.fail(pool, job, {
      status: queue.retryStatus(job, 'failed'),
      fields: { progress: job.progress, failure: job.phase ?? 'build' },
    });
  } finally {
    heartbeat.stop();
  }
}
