import type { PoolClient } from 'pg';
import { AdminError, type CollectionPolicySnapshot } from './administration.js';
import type { Options } from './interchange.js';
import type { Actor, SessionStore } from './session-store.js';
import { writeCollection } from './write-auth.js';

type Status = 'queued' | 'running' | 'preview' | 'paused' | 'retryable' | 'succeeded' | 'failed' | 'expired';

export type Batch = Pick<Options, 'mode'> & { status: Status; id: string; actor_id: string; collection_id: string } & (
  | { digest: null; revision: null; policy_revision: null; total: null }
  | { digest: string; revision: number; policy_revision: number; total: number }
);

export function reviewedRevisions(job: Batch & { digest: string }) {
  return { revision: String(job.policy_revision), contentRevision: job.revision };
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
    async prepare({ db, item }) {
      const live = await lockBatch(db, actor, item.id, job);
      if (accepted(live)) return false;
      const permitted = retry ? live.status === 'retryable' : live.status === 'preview' || live.status === 'paused';
      if (!permitted || live.status !== job.status) throw new AdminError(409);
      return true;
    },
    async commit({ db, prepared: queue }) {
      if (!queue) return;
      await db.query(`UPDATE jobs SET status='queued', session_id=$2, attempts=0, progress=0,
        updated_at=clock_timestamp(), available_at=clock_timestamp() WHERE id=$1`, [job.id, actor.sessionId]);
    },
  });
}
