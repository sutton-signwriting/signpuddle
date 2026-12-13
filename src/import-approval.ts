import type { PoolClient } from 'pg';
import { AdminError, type CollectionPolicySnapshot } from './administration.js';
import type { Options } from './interchange.js';
import type { Actor, SessionStore } from './session-store.js';
import { writeCollection } from './write-auth.js';

export type Batch = Pick<Options, 'mode'> & { status: string; id: string; actor_id: string; collection_id: string } & (
  | { digest: null; revision: null; policy_revision: null; total: null }
  | { digest: string; revision: number; policy_revision: number; total: number }
);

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
  const accepted = ['queued', 'running', 'succeeded'];
  // A receipt can outlive the reviewed revision, including the import's own content change.
  const receipt = accepted.includes(job.status);
  const expected = job.digest === null ? { validationRetry: true as const }
    : receipt ? { revision: String(previous.policy_revision) }
    : { revision: String(job.policy_revision), contentRevision: job.revision };
  await writeCollection(sessions, actor, {
    role: 'admin', previous, ...expected,
    async prepare({ db, item }) {
      const live = await lockBatch(db, actor, item.id, job);
      if (accepted.includes(live.status)) return false;
      if (receipt || (retry ? live.status !== 'retryable' : !['preview', 'paused'].includes(live.status))) {
        throw new AdminError(409);
      }
      return true;
    },
    async commit({ db, prepared: queue }) {
      if (!queue) return;
      await db.query(`UPDATE jobs SET status='queued', session_id=$2, attempts=0, progress=0,
        updated_at=clock_timestamp(), available_at=clock_timestamp() WHERE id=$1`, [job.id, actor.sessionId]);
    },
  });
}
