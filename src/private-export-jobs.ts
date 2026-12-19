import type { Pool, PoolClient } from 'pg';
import type { Format } from './export-data.js';

function privateView(actor: string, cid: string) {
  return `FROM collection_access(${actor}) a JOIN collections c USING(id)
    WHERE c.id=${cid} AND a.level>=1 AND c.public_level=0`;
}

export const privateAccess = privateView('$1', '$2');

// Both the worker and the receipt must still refer to the requester's accessible snapshot.
export const eligiblePrivateExport = `expires_at>clock_timestamp() AND EXISTS (
  SELECT ${privateView('exports.actor_id', 'exports.collection_id')}
    AND c.content_revision=exports.revision AND c.policy_revision=exports.policy_revision)`;

type Request = { actor: string; cid: string; format: Format };
export type Receipt = {
  id: string; name: string; status: 'queued' | 'running' | 'succeeded' | 'failed';
  revision: number; expires_at: Date; attempts: number; progress: number;
  failure: string | null; private_file: string | null;
};

export async function privateReceipt(db: Pool | PoolClient, { actor, cid, format }: Request, id: string) {
  const result = await db.query<Receipt>(`SELECT c.name, exports.id, status, attempts, progress, failure,
    revision, expires_at, private_file FROM exports JOIN collections c ON c.id=collection_id
    WHERE actor_id=$1 AND collection_id=$2 AND format=$3 AND exports.id=$4 AND ${eligiblePrivateExport}`,
    [actor, cid, format, id]);
  return result.rows.at(0);
}

export async function enqueue(db: PoolClient, request: Request, recheck: () => Promise<void>, retry?: string) {
  const { actor, cid, format } = request;
  await db.query('SELECT id FROM collections WHERE id=$1 FOR UPDATE', [cid]);
  await db.query(`SELECT id FROM exports WHERE actor_id=$1 AND collection_id=$2 AND format=$3 FOR UPDATE`,
    [actor, cid, format]);
  const { rows: [item] } = await db.query('SELECT content_revision, policy_revision ' + privateAccess, [actor, cid]);
  if (!item) return;
  await recheck();
  if (retry && (await privateReceipt(db, request, retry))?.status !== 'failed') return;
  const args = [actor, cid, format, item.content_revision, item.policy_revision];
  const removed = await db.query<{ private_file: string | null }>(`DELETE FROM exports WHERE actor_id=$1 AND collection_id=$2 AND format=$3
    AND (revision<>$4 OR policy_revision<>$5 OR expires_at<=clock_timestamp() OR status='failed') RETURNING private_file`, args);
  const { rows: [job] } = await db.query(`INSERT INTO exports(actor_id,collection_id,format,revision,policy_revision,expires_at)
    VALUES ($1,$2,$3,$4,$5,clock_timestamp()+interval '1 hour')
    ON CONFLICT (collection_id,actor_id,format) DO UPDATE SET revision=excluded.revision RETURNING id`, args);
  return { id: job.id as string, replaced: removed.rows.at(0)?.private_file };
}
