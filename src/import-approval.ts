import type { PoolClient } from 'pg';
import { AdminError, loadPolicy, requireLevel } from './administration.js';
import { covers, levels } from './policy.js';
import type { Actor, Authority, SessionStore } from './session-store.js';

export type Batch = { id: string; actor_id: string; collection_id: string } & (
  | { digest: null; revision: null; policy_revision: null; total: null }
  | { digest: string; revision: number; policy_revision: number; total: number }
);

export async function lockImportAdmin(db: PoolClient, cid: string, actor: string) {
  await db.query('SELECT id FROM collections WHERE id=$1 FOR UPDATE', [cid]);
  const item = await loadPolicy(db, cid, actor);
  if (!item) throw new AdminError(404);
  requireLevel(item, levels.admin);
  return item;
}

export async function authorizeImport(db: PoolClient, job: Batch, authority: Authority) {
  const item = await lockImportAdmin(db, job.collection_id, job.actor_id);
  if (job.digest === null) return;
  if (item.require_site_grant && !covers(authority.grants, 'admin', item)) throw new AdminError(403);
  if (item.content_revision !== job.revision || item.policy_revision !== job.policy_revision) throw new AdminError(409);
}

export async function approveImport(sessions: SessionStore, actor: Actor, job: Batch, form: Record<string, string>) {
  const retry = form.action === 'retry';
  if (!(retry || form.action === 'approve') || (!job.digest && !retry) ||
      (job.digest && (form.digest !== job.digest || form.revision !== String(job.revision)))) {
    throw new AdminError(409);
  }
  await sessions.privileged(actor, async (db, authority) => {
    const { rows: [live] } = await db.query(`SELECT status FROM jobs
      WHERE id=$1 AND digest IS NOT DISTINCT FROM $2 AND revision IS NOT DISTINCT FROM $3 FOR UPDATE`,
      [job.id, job.digest, job.revision]);
    if (!live) throw new AdminError(409);
    if (['queued', 'running', 'succeeded'].includes(live.status)) return;
    if (retry ? live.status !== 'retryable' : !['preview', 'paused'].includes(live.status)) throw new AdminError(409);
    await authorizeImport(db, job, authority);
    await db.query(`UPDATE jobs SET status='queued', session_id=$2, attempts=0, progress=0,
      updated_at=clock_timestamp(), available_at=clock_timestamp() WHERE id=$1`, [job.id, actor.sessionId]);
  });
}
