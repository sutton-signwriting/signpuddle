import { randomBytes } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { AdminError, loadPolicy, requireLevel } from './administration.js';
import { levels } from './policy.js';
import { termLines } from './term-lines.js';
import { digest } from './session-store.js';

export type Target = { owner: string; cid: string; eid: string | null };
export const limits = { sign: 4096, signtext: 4096, terms: 4096, text: 8000, source: 2000, detail: 4000, attribution: 200 };
export type Fields = Record<keyof typeof limits, string>;
export type Draft = { id: string; revision: number; base_revision: number | null; payload: Fields };
export type Binding = {
  id: string; owner_id: string; draft_id: string | null; draft_revision: number | null; base_revision: number | null;
};

export function fields(body: Partial<Fields>) {
  const result = {} as Fields;
  for (const key of Object.keys(limits) as (keyof Fields)[]) {
    const value = body[key] ?? '';
    if (typeof value !== 'string' || value.includes('\0') || value.length > limits[key]) throw new AdminError(422);
    result[key] = value.replace(/\r\n?/g, '\n');
  }
  return result;
}

export async function listDrafts(db: Pool, owner: string) {
  const { rows } = await db.query(`
    WITH versions AS (
      SELECT collection_id, entry_id, updated_at FROM drafts WHERE owner_id=$1
      UNION ALL
      SELECT collection_id, entry_id, consumed_at FROM draft_recoveries WHERE owner_id=$1 AND consumed_at IS NOT NULL
    )
    SELECT c.name, collection_id, entry_id, max(updated_at) AS updated_at
    FROM versions JOIN collections c ON c.id=collection_id JOIN collection_access($1) a ON a.id=c.id
    WHERE (entry_id IS NULL OR EXISTS (SELECT 1 FROM active_entries e WHERE e.id=versions.entry_id))
      AND a.level>=CASE WHEN entry_id IS NULL THEN 2 ELSE 3 END
    GROUP BY c.name, collection_id, entry_id
    ORDER BY updated_at DESC`, [owner]);
  return rows;
}

export async function lockTarget(db: PoolClient, { cid, eid, owner }: Target, minimum: number = eid ? levels.edit : levels.add) {
  await db.query('SELECT id FROM collections WHERE id=$1 FOR UPDATE', [cid]);
  const item = await loadPolicy(db, cid, owner);
  if (!item) throw new AdminError(404);
  requireLevel(item, levels.view);
  type StoredEntry = Omit<Fields, 'terms'> & { created_by: string | null; revision: number; terms: string[] };
  const { rows: [row] } = await db.query<StoredEntry>(`
    SELECT e.created_by, e.revision, e.sign, e.signtext, e.text, e.source, e.detail, e.attribution,
      ARRAY(SELECT term FROM terms WHERE entry_id=e.id ORDER BY ordinal) AS terms
    FROM entries e WHERE e.collection_id=$1 AND e.id=$2 AND deleted_at IS NULL FOR UPDATE
  `, [cid, eid]);
  const entry = row && { ...row, terms: termLines(row.terms) };
  if (eid && !entry) throw new AdminError(404);
  requireLevel(item, minimum);
  const { rows: [draft] } = await db.query<Draft>(`
    SELECT * FROM drafts WHERE owner_id=$1 AND collection_id=$2 AND entry_id IS NOT DISTINCT FROM $3 FOR UPDATE
  `, [owner, cid, eid]);
  return { item, draft, entry };
}

export async function issueForm(db: PoolClient, { owner, cid, eid }: Target, csrf: string, base: number | null, draft?: Draft) {
  const token = randomBytes(32).toString('base64url');
  await db.query('DELETE FROM draft_recoveries WHERE consumed_at IS NULL AND expires_at <= clock_timestamp()');
  await db.query(`INSERT INTO draft_recoveries
    (binding_digest, owner_id, collection_id, entry_id, base_revision, draft_id, draft_revision)
    VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [digest(csrf + ':' + token), owner, cid, eid, base, draft?.id, draft?.revision]);
  return token;
}

// Claim before any call to Login. A late submission can only deposit fields
// for the original principal. It cannot read a draft or authorize a write.
export async function deposit(db: Pool, cid: string, eid: string | null, csrf: string, token: string, payload: Fields) {
  const { rows: [binding] } = await db.query<Binding>(`
    UPDATE draft_recoveries SET consumed_at=clock_timestamp(), payload=$4
    WHERE binding_digest=$1 AND collection_id=$2 AND entry_id IS NOT DISTINCT FROM $3
      AND consumed_at IS NULL AND expires_at>clock_timestamp()
    RETURNING id, owner_id, draft_id, draft_revision, base_revision
  `, [digest(csrf + ':' + token), cid, eid, payload]);
  if (!binding) throw new AdminError(403);
  return binding;
}

export function checkRevision(binding: Binding, draft?: Draft, entry?: { revision: number }) {
  if ((draft?.id ?? null) !== binding.draft_id || (draft?.revision ?? null) !== binding.draft_revision ||
      (entry?.revision ?? null) !== binding.base_revision) throw new AdminError(409);
}

export async function saveDraft(db: PoolClient, target: Target, binding: Binding, payload: Fields, reconcile = false) {
  const { item, draft, entry } = await lockTarget(db, target);
  if (draft && !reconcile && draft.base_revision !== binding.base_revision) throw new AdminError(409);
  checkRevision(binding, draft, entry);
  return { item, saved: await storeDraft(db, target, binding.id, binding.base_revision, payload) };
}

async function storeDraft(db: PoolClient, { owner, cid, eid }: Target, recovery: string, base: number | null, payload: Fields) {
  const removed = await db.query(`DELETE FROM draft_recoveries WHERE id=$1 AND owner_id=$2
    AND collection_id=$3 AND entry_id IS NOT DISTINCT FROM $4 AND consumed_at IS NOT NULL`, [recovery, owner, cid, eid]);
  if (!removed.rowCount) throw new AdminError(409);
  const { rows: [saved] } = await db.query<Draft>(`
    INSERT INTO drafts (owner_id, collection_id, entry_id, base_revision, payload) VALUES ($1,$2,$3,$4,$5)
    ON CONFLICT (owner_id, collection_id, entry_id) DO UPDATE SET
      revision=drafts.revision+1, base_revision=excluded.base_revision, updated_at=clock_timestamp(), payload=excluded.payload
    RETURNING *`, [owner, cid, eid, base, payload]);
  return saved;
}

export async function recoveries(db: PoolClient, { owner, cid, eid }: Target) {
  const { rows } = await db.query(`
    SELECT id, base_revision, consumed_at, payload FROM draft_recoveries
    WHERE owner_id=$1 AND collection_id=$2 AND entry_id IS NOT DISTINCT FROM $3 AND consumed_at IS NOT NULL
    ORDER BY consumed_at DESC LIMIT 10`, [owner, cid, eid]);
  return rows;
}

export async function selectVersion(db: PoolClient, target: Target, form: Record<string, string>) {
  const { draft, entry } = await lockTarget(db, target);
  if (form.draft !== (draft?.id ?? '') || form.revision !== String(draft?.revision ?? '') ||
      form.base !== String(entry?.revision ?? '')) throw new AdminError(409);
  if (form.action === 'discard' && !form.recovery) {
    if (!draft) throw new AdminError(409);
    await db.query('DELETE FROM drafts WHERE id=$1', [draft.id]);
    return;
  }
  const { owner, cid, eid } = target;
  const { rows: [copy] } = await db.query(`
    SELECT payload FROM draft_recoveries WHERE id=$1 AND owner_id=$2 AND collection_id=$3
      AND entry_id IS NOT DISTINCT FROM $4 AND consumed_at IS NOT NULL FOR UPDATE
  `, [form.recovery, owner, cid, eid]);
  if (!copy) throw new AdminError(404);
  if (form.action === 'discard') {
    await db.query('DELETE FROM draft_recoveries WHERE id=$1', [form.recovery]);
    return;
  }
  await storeDraft(db, target, form.recovery, entry?.revision ?? null, copy.payload);
}
