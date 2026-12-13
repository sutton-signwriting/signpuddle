import { lstat, mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Pool } from 'pg';
import { entries, type Format } from './export-data.js';
import { verify, write } from './export-file.js';
import { liveDirectory } from './export-paths.js';
import { inventory, publish, reconcilePublicExports } from './static-exports.js';
export { verifyPublication } from './static-exports.js';
import { isUuid } from './collections.js';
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
  const eligible = `expires_at>clock_timestamp() AND EXISTS (
    SELECT FROM collection_access(exports.actor_id) a JOIN collections c USING(id)
    WHERE c.id=exports.collection_id AND c.content_revision=exports.revision
      AND c.policy_revision=exports.policy_revision AND c.public_level=0 AND a.level>=1)`;
  const args = [job.id, job.lease];
  const path = join(dir, job.lease);
  const info = await transaction(pool, async db => {
    await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    if (!(await db.query(`SELECT FROM exports WHERE ${queue.owned} AND ${eligible}`, args)).rowCount) return;
    const info = await write(path, entries(db, job.collection_id, job.format), signal);
    if (!await verify(path, info)) throw Error('Export verification failed');
    return info;
  }).catch(async error => {
    await rm(path, { force: true });
    throw error;
  });
  const result = await pool.query(`UPDATE exports SET status='succeeded', manifest=$3,
    private_file=lease, progress=1, lease=NULL, lease_until=NULL
    WHERE ${queue.lockedOwner} AND ${eligible} AND $3::jsonb IS NOT NULL`, [...args, info]);
  if (!result.rowCount) {
    await rm(path, { force: true });
    const discarded = await pool.query(`DELETE FROM exports WHERE ${queue.lockedOwner}`, args);
    if (!discarded.rowCount) throw new LeaseLost();
  }
}

async function expire(pool: Pool, root: string) {
  const { rows } = await pool.query('DELETE FROM exports WHERE expires_at<=clock_timestamp() RETURNING private_file');
  for (const row of rows) {
    if (row.private_file) await rm(join(root, 'export-private', row.private_file), { force: true });
  }
}

export function exportWorker(pool: Pool, root: string) {
  const store = new DiskMedia(root);
  const context = { pool, store, root };
  return async () => {
    await checkStorage(pool, store);
    await expire(pool, root);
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

export async function reconcileExports(pool: Pool, root: string) {
  await reconcilePublicExports(pool, root);
  const live = liveDirectory(root);
  await expire(pool, root);
  for (const dir of [live, join(root, 'export-stage'), join(root, 'export-private')]) {
    for (const name of await inventory(dir)) {
      if (dir === live ? !name.startsWith('.') || !isUuid(name.slice(1)) : !isUuid(name)) continue;
      const path = join(dir, name);
      const info = await lstat(path).catch(error => {
        if (error.code !== 'ENOENT') throw error;
      });
      if (info && info.mtimeMs < Date.now() - 86_400_000) await rm(path, { recursive: true, force: true });
    }
  }
}
