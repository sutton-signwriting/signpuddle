import { randomBytes } from 'node:crypto';
import { orderedTerms } from './collections.js';
import type { Pool, PoolClient } from 'pg';
import { AdminError } from './administration.js';
import { matchTermLanguages, parseTerms, termLines, type TaggedTerm } from './term-lines.js';
import { writeCollection } from './write-auth.js';
import { digest, type Actor, type SessionStore } from './session-store.js';

export type Target = { owner: string; cid: string; eid: string | null; ownerRevision?: number };
export const limits = { sign: 4096, signtext: 4096, terms: 4096, text: 8000, source: 2000, detail: 4000, attribution: 200 };
export type Fields = Record<keyof typeof limits, string> & { topic?: string; editCredit?: string };
export const editorFields = ['terms', 'topic', 'sign', 'signtext', 'text', 'detail', 'source', 'attribution'] as const;
type TermContext = TaggedTerm[] | null;
type StoredFields = { payload: Fields; term_context: TermContext };
export type Draft = StoredFields & { id: string; revision: number; base_revision: number | null };
export type Binding = {
  id: string; owner_id: string; owner_revision: number; draft_id: string | null; draft_revision: number | null; base_revision: number | null;
};

export function fields(body: Partial<Fields>) {
  const result = {} as Fields;
  for (const key of Object.keys(limits) as (keyof typeof limits)[]) {
    const value = body[key] ?? '';
    if (typeof value !== 'string' || value.includes('\0')) throw new AdminError(422);
    result[key] = value.replace(/\r\n?/g, '\n');
    if (result[key].length > limits[key]) throw new AdminError(422);
  }
  return result;
}

export async function listDrafts(db: PoolClient, owner: string) {
  const { rows } = await db.query(`
    WITH versions AS (
      SELECT collection_id, entry_id, updated_at, revision FROM drafts WHERE owner_id=$1
      UNION ALL
      SELECT collection_id, entry_id, consumed_at, NULL FROM draft_recoveries WHERE owner_id=$1 AND consumed_at IS NOT NULL
    )
    SELECT c.name, v.collection_id, v.entry_id, e.entry_reference, max(v.updated_at) AS updated_at,
      max(v.revision) AS revision, bool_or(v.revision IS NULL) AS recovered
    FROM versions v JOIN collections c ON c.id=v.collection_id JOIN collection_access($1) a ON a.id=c.id
    LEFT JOIN entries e ON e.id=v.entry_id AND e.collection_id=c.id
    WHERE e.deleted_at IS NULL
      AND CASE WHEN v.entry_id IS NULL THEN a.level>=2 ELSE can_edit_entry(a.level, e.owner_id, $1) END
    GROUP BY c.name, v.collection_id, v.entry_id, e.entry_reference
    ORDER BY updated_at DESC`, [owner]);
  return rows;
}

export function writerRole({ eid }: Target) {
  return eid ? 'writer-edit' : 'add';
}

export async function lockPublishedEntry(db: PoolClient, { cid, eid }: Target) {
  type StoredEntry = Omit<Fields, 'terms'> & { entry_reference: string; created_by: string | null; revision: number; terms: TaggedTerm[] };
  const { rows: [row] } = await db.query<StoredEntry>(`
    SELECT e.entry_reference, e.created_by, e.revision, e.topic, e.sign, e.signtext, e.text, e.source, e.detail, e.attribution,
      ${orderedTerms('terms')} AS terms
    FROM entries e WHERE e.collection_id=$1 AND e.id=$2 AND deleted_at IS NULL FOR UPDATE
  `, [cid, eid]);
  if (!row) throw new AdminError(404);
  return row;
}

export async function prepareTarget(db: PoolClient, target: Target, binding?: Binding) {
  const { cid, eid, owner } = target;
  const row = eid ? await lockPublishedEntry(db, target) : undefined;
  const entry = row && {
    ...row, terms: termLines(row.terms.map(item => item.term)),
    // An empty array records known untagged terms. Only older edits lack a snapshot.
    term_context: row.terms.some(item => item.language) ? row.terms : [],
  };
  const { rows: [draft] } = await db.query<Draft>(`
    SELECT * FROM drafts WHERE owner_id=$1 AND collection_id=$2 AND entry_id IS NOT DISTINCT FROM $3 FOR UPDATE
  `, [owner, cid, eid]);
  const copy = binding && await lockRecovery(db, target, binding.id);
  if (binding && !copy) throw new AdminError(409);
  if (copy) checkRevision(copy, draft, entry);
  return { draft, entry, copy };
}

export async function issueForm(db: PoolClient, { owner, cid, eid }: Target, csrf: string,
  base: number | null, draft?: Draft, publishedTerms?: TermContext) {
  const token = randomBytes(32).toString('base64url');
  await db.query('DELETE FROM draft_recoveries WHERE consumed_at IS NULL AND expires_at <= clock_timestamp()');
  await db.query(`INSERT INTO draft_recoveries
    (binding_digest, owner_id, collection_id, entry_id, base_revision, draft_id, draft_revision, term_context, owner_revision)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,coalesce((SELECT owner_revision FROM entries WHERE id=$4),0))`,
    [digest(csrf + ':' + token), owner, cid, eid, base, draft?.id, draft?.revision,
      JSON.stringify(draft?.term_context ?? publishedTerms ?? undefined)]);
  return token;
}

// Claim before any call to Login. A late submission can only deposit fields
// for the original principal. It cannot read a draft or authorize a write.
export async function deposit(db: Pool, cid: string, eid: string | null, csrf: string, token: string, payload: Fields) {
  const { rows: [binding] } = await db.query<Binding>(`
    UPDATE draft_recoveries SET consumed_at=clock_timestamp(), payload=$4
    WHERE binding_digest=$1 AND collection_id=$2 AND entry_id IS NOT DISTINCT FROM $3
      AND consumed_at IS NULL AND expires_at>clock_timestamp()
    RETURNING id, owner_id, owner_revision, draft_id, draft_revision, base_revision
  `, [digest(csrf + ':' + token), cid, eid, payload]);
  if (!binding) throw new AdminError(403);
  return binding;
}

function checkRevision(binding: Binding, draft?: Draft, entry?: { revision: number }) {
  if ((draft?.id ?? null) !== binding.draft_id || (draft?.revision ?? null) !== binding.draft_revision ||
      (entry?.revision ?? null) !== binding.base_revision) throw new AdminError(409);
}

async function lockRecovery(db: PoolClient, { owner, cid, eid }: Target, id: string) {
  const { rows: [copy] } = await db.query<Binding & StoredFields>(`
    SELECT id, owner_id, owner_revision, draft_id, draft_revision, base_revision, payload, term_context FROM draft_recoveries
    WHERE id=$1 AND owner_id=$2 AND collection_id=$3 AND entry_id IS NOT DISTINCT FROM $4
      AND consumed_at IS NOT NULL FOR UPDATE
  `, [id, owner, cid, eid]);
  return copy;
}

export function saveDraft(sessions: SessionStore, actor: Actor, target: Target, binding: Binding,
  autosaveCsrf?: string) {
  return writeCollection(sessions, actor, {
    target, role: writerRole(target),
    async prepare({ db }) {
      const { draft, copy } = await prepareTarget(db, target, binding);
      if (!copy || (draft && draft.base_revision !== copy.base_revision)) throw new AdminError(409);
      return copy;
    },
    async commit({ db, item, prepared: copy }) {
      const saved = await storeDraft(db, target, copy.base_revision, copy, copy.id);
      const token = autosaveCsrf && await issueForm(db, target, autosaveCsrf, saved.base_revision, saved);
      return { item, saved, token };
    },
  });
}

async function storeDraft(db: PoolClient, { owner, cid, eid }: Target, base: number | null,
  { payload, term_context }: StoredFields, recovery?: string) {
  if (recovery) {
    const removed = await db.query(`DELETE FROM draft_recoveries WHERE id=$1 AND owner_id=$2
      AND collection_id=$3 AND entry_id IS NOT DISTINCT FROM $4 AND consumed_at IS NOT NULL`, [recovery, owner, cid, eid]);
    if (!removed.rowCount) throw new AdminError(409);
  }
  const { rows: [saved] } = await db.query<Draft>(`
    INSERT INTO drafts (owner_id, collection_id, entry_id, base_revision, payload, term_context) VALUES ($1,$2,$3,$4,$5,$6)
    ON CONFLICT (owner_id, collection_id, entry_id) DO UPDATE SET
      revision=drafts.revision+1, base_revision=excluded.base_revision, updated_at=clock_timestamp(),
      payload=excluded.payload, term_context=excluded.term_context
    RETURNING *`, [owner, cid, eid, base, payload, JSON.stringify(term_context ?? undefined)]);
  return saved;
}

export async function recoveries(db: PoolClient, { owner, cid, eid }: Target) {
  const { rows } = await db.query(`
    SELECT id, base_revision, consumed_at, payload FROM draft_recoveries
    WHERE owner_id=$1 AND collection_id=$2 AND entry_id IS NOT DISTINCT FROM $3 AND consumed_at IS NOT NULL
    ORDER BY consumed_at DESC LIMIT 10`, [owner, cid, eid]);
  return rows;
}

export function publishedFields(entry: Fields) {
  return { ...fields(entry), topic: entry.topic ?? '' };
}

function checkVersion(form: Record<string, string>, draft?: Draft, entry?: { revision: number }) {
  if (form.draft !== (draft?.id ?? '') || form.revision !== String(draft?.revision ?? '') ||
      form.base !== String(entry?.revision ?? '')) throw new AdminError(409);
}

export function checkComparison(form: Record<string, string>, draft?: Draft, entry?: { revision: number }) {
  checkVersion(form, draft, entry);
  if (!entry || !draft || draft.base_revision === entry.revision ||
      form.draftBase !== String(draft.base_revision)) throw new AdminError(409);
  return { draft, base: entry.revision };
}

type Publication = Fields & { term_context: TaggedTerm[] };

export function compareDraft(draft: Draft, entry: Publication) {
  const published = publishedFields(entry);
  const tags = (lines: string, context: TaggedTerm[]) =>
    matchTermLanguages(parseTerms(lines), context).map(item => item.language);
  const languages = {
    published: tags(published.terms, entry.term_context),
    draft: tags(draft.payload.terms, draft.term_context ?? entry.term_context),
  };
  const differences = editorFields.filter(field =>
    (draft.payload[field] ?? published[field]) !== published[field] ||
    (field === 'terms' && languages.draft.some((tag, i) => tag !== languages.published[i])));
  return { published, differences, languages };
}

function reconcile(form: Record<string, string>, draft: Draft, entry: Publication) {
  const { published, differences } = compareDraft(draft, entry);
  const allowed = new Set(['action', 'csrf', 'draft', 'revision', 'base', 'draftBase']);
  const payload = { ...published, editCredit: draft.payload.editCredit };
  for (const field of differences) {
    const key = 'keep-' + field;
    allowed.add(key);
    const choice = form[key];
    if (choice === 'draft') payload[field] = draft.payload[field] ?? published[field];
    else if (choice !== 'published') throw new AdminError(422);
  }
  if (Object.keys(form).some(key => !allowed.has(key))) throw new AdminError(422);
  return { payload, term_context: form['keep-terms'] === 'draft' ? draft.term_context ?? entry.term_context : entry.term_context };
}

export function selectVersion(sessions: SessionStore, actor: Actor, target: Target, form: Record<string, string>) {
  return writeCollection(sessions, actor, {
    target, role: writerRole(target),
    async prepare({ db }) {
      const { draft, entry } = await prepareTarget(db, target);
      if (form.action === 'reconcile') {
        if (!entry) throw new AdminError(409);
        const compared = checkComparison(form, draft, entry);
        return { selected: reconcile(form, compared.draft, entry), base: compared.base };
      }
      checkVersion(form, draft, entry);
      if (form.action === 'discard' && !form.recovery) {
        if (!draft) throw new AdminError(409);
        return { draft };
      }
      const copy = await lockRecovery(db, target, form.recovery);
      if (!copy) throw new AdminError(404);
      // Restoring a late edit must still compare against any intervening publication.
      return { copy };
    },
    async commit({ db, prepared }) {
      if (prepared.selected) {
        await storeDraft(db, target, prepared.base, prepared.selected);
      } else if (prepared.draft) {
        await db.query('DELETE FROM drafts WHERE id=$1', [prepared.draft.id]);
      } else if (form.action === 'discard') {
        await db.query('DELETE FROM draft_recoveries WHERE id=$1', [prepared.copy.id]);
      } else {
        await storeDraft(db, target, prepared.copy.base_revision, prepared.copy, prepared.copy.id);
      }
    },
  });
}
