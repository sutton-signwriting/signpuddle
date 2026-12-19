import { createHmac } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { AdminError, type CollectionPolicySnapshot } from './administration.js';
import type { Options } from './interchange.js';
import { levels } from './policy.js';
import type { Actor, SessionStore } from './session-store.js';
import { writeCollection } from './write-auth.js';

type Status = 'queued' | 'running' | 'preview' | 'paused' | 'retryable' | 'succeeded' | 'failed' | 'expired';

export type Batch = Pick<Options, 'mode'> & {
  status: Status; updated_at: Date; approval_marker: string | null;
  id: string; actor_id: string; collection_id: string;
} & (
  | { digest: null; revision: null; policy_revision: null; total: null }
  | { digest: string; revision: number; policy_revision: number; total: number }
);

export const importExpired = "j.updated_at <= clock_timestamp() - interval '24 hours'";

// Decide whether a review is still available in the same snapshot as the grant
// and sample. Cleanup can lag behind the deadline when the worker is offline.
export async function importStatus(db: Pool, actor: Actor, cid: string, id: string, write: boolean) {
  const { rows: [job] } = await db.query<Batch & {
    unavailable: 'expired' | 'staleImport' | null; samples: string[] | null;
  }>(`
    WITH receipt AS (
      SELECT j.*, CASE WHEN j.status IN ('preview','paused','retryable') THEN
        CASE WHEN ${importExpired} THEN 'expired'
          WHEN j.digest IS NOT NULL AND (j.revision<>c.content_revision OR j.policy_revision<>c.policy_revision)
            THEN 'staleImport' END
      END AS unavailable
      FROM jobs j JOIN collections c ON c.id=j.collection_id
      JOIN collection_access($3) a ON a.id=c.id AND a.level=$4
      WHERE j.id=$1 AND j.collection_id=$2 AND j.actor_id=$3 AND j.kind='import'
    )
    SELECT r.*, CASE WHEN NOT $5 AND r.unavailable IS NULL AND r.digest IS NOT NULL
      AND r.status IN ('preview','paused','retryable')
      THEN ARRAY(SELECT payload FROM import_rows WHERE job_id=r.id ORDER BY ordinal LIMIT 5)
    END AS samples FROM receipt r`, [id, cid, actor.id, levels.admin, write]);
  return job;
}

export function reviewedRevisions(job: Batch & { digest: string }) {
  return { revision: String(job.policy_revision), contentRevision: job.revision };
}

// Attempts and leases change across retries. The approved batch and the
// sign-in under which it was confirmed must survive unchanged.
export function approvedBatch(actor: Actor, job: Batch, authorizationRevision: number) {
  return createHmac('sha256', actor.sessionId).update(JSON.stringify([
    'import', actor.id, authorizationRevision, job.id, job.collection_id, job.mode, job.digest, job.total,
    job.revision, job.policy_revision,
  ])).digest('base64url');
}

export function importReview(actor: Actor, job: Batch, authorizationRevision: number) {
  return createHmac('sha256', actor.sessionId).update(JSON.stringify([
    'review', approvedBatch(actor, job, authorizationRevision), job.status, job.updated_at,
  ])).digest('base64url');
}

function accepted(job: Batch) {
  return job.status === 'queued' || job.status === 'running' || job.status === 'succeeded';
}

export async function lockBatch(db: PoolClient, actor: Actor, cid: string, job: Batch) {
  const { rows: [live] } = await db.query<Batch>(`SELECT * FROM jobs
    WHERE id=$1 AND kind='import' AND actor_id=$2 AND collection_id=$3 FOR UPDATE`, [job.id, actor.id, cid]);
  if (!live || live.mode !== job.mode || live.digest !== job.digest || live.total !== job.total ||
      live.revision !== job.revision || live.policy_revision !== job.policy_revision) throw new AdminError(409);
  return live;
}

export async function approveImport(sessions: SessionStore, actor: Actor, job: Batch, form: Record<string, string>,
  previous: CollectionPolicySnapshot) {
  const retry = form.action === 'retry';
  if (!(retry || form.action === 'approve') || (!job.digest && !retry) ||
      (job.digest && (form.digest !== job.digest || form.revision !== String(job.revision) ||
        form.policy_revision !== String(job.policy_revision)))) {
    throw new AdminError(409);
  }
  const expected = job.digest === null ? { validationRetry: true as const } : reviewedRevisions(job);
  await writeCollection(sessions, actor, {
    role: 'admin', previous, ...expected,
    async readReceipt({ db, item }) {
      if (!accepted(await lockBatch(db, actor, item.id, job))) throw new AdminError(409);
    },
    async prepare({ db, item, authority }) {
      const live = await lockBatch(db, actor, item.id, job);
      if (accepted(live)) return false;
      const permitted = retry ? live.status === 'retryable' : live.status === 'preview' || live.status === 'paused';
      if (!permitted || live.status !== job.status || form.review !== importReview(actor, live, authority.authorizationRevision)) {
        throw new AdminError(409);
      }
      return true;
    },
    async commit({ db, authority, prepared: queue }) {
      if (!queue) return;
      const marker = job.digest && approvedBatch(actor, job, authority.authorizationRevision);
      const queued = await db.query(`UPDATE jobs j SET status='queued', session_id=$2, approval_marker=$3, attempts=0, progress=0,
        updated_at=clock_timestamp(), available_at=clock_timestamp()
        WHERE id=$1 AND NOT (${importExpired})`, [job.id, actor.sessionId, marker]);
      if (!queued.rowCount) throw new AdminError(409);
    },
  });
}
