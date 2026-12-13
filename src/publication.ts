import type { PoolClient } from 'pg';
import { covers, levels } from './policy.js';
import type { Authority } from './session-store.js';
import { AdminError, type CollectionPolicySnapshot, type Withdraw } from './administration.js';
import { lockTarget, type Draft, type Fields, type Target } from './drafts.js';
import { parseTerms } from './term-lines.js';
import { canonical } from './signwriting.js';

export class InvalidField extends AdminError {
  constructor(readonly field: 'sign' | 'signtext' | 'terms') { super(422); }
}

export function validateEntry(payload: Fields) {
  const { sign, signtext } = payload;
  const terms = parseTerms(payload.terms);
  if (!sign && !signtext) throw new InvalidField('sign');
  if (terms.length > 100 || terms.some(term => term.length > 256)) throw new InvalidField('terms');
  for (const field of ['sign', 'signtext'] as const) {
    try {
      if (payload[field]) canonical(field, payload[field]);
    } catch {
      throw new InvalidField(field);
    }
  }
  return terms;
}

async function replaceTerms(db: PoolClient, id: string, terms: string[]) {
  // Preserve language tags on unchanged terms, including repeated spellings.
  const { rows } = await db.query('SELECT term, language FROM terms WHERE entry_id=$1 ORDER BY ordinal', [id]);
  const languages = terms.map(term => {
    const index = rows.findIndex(row => row.term === term);
    return index < 0 ? null : rows.splice(index, 1)[0].language;
  });
  await db.query('DELETE FROM terms WHERE entry_id=$1', [id]);
  await db.query(`INSERT INTO terms (entry_id, ordinal, term, language)
    SELECT $1, ordinal, term, language FROM unnest($2::text[], $3::text[]) WITH ORDINALITY AS t(term,language,ordinal)
  `, [id, terms, languages]);
}

export async function recordChange(db: PoolClient, target: Target, entry: { id: string; revision: number }, action: string) {
  await db.query('UPDATE collections SET content_revision=content_revision+1 WHERE id=$1', [target.cid]);
  await db.query(`INSERT INTO audit_events (actor_id, collection_id, action, revision, new_policy)
    VALUES ($1,$2,$3,$4,$5)`, [target.owner, target.cid, action, entry.revision, { entry_id: entry.id }]);
}

export function checkAuthority(previous: CollectionPolicySnapshot, item: CollectionPolicySnapshot, authority: Authority, role: 'add' | 'edit' | 'manage') {
  if (item.policy_revision !== previous.policy_revision || item.require_site_grant !== previous.require_site_grant ||
      item.country !== previous.country || item.region !== previous.region) throw new AdminError(409);
  if (item.require_site_grant && !covers(authority.grants, role, item)) throw new AdminError(403);
}

export async function publish(db: PoolClient, target: Target, saved: Draft, previous: CollectionPolicySnapshot,
  authority: Authority, recheck: () => Promise<void>) {
  const { eid } = target;
  const { item, draft, entry } = await lockTarget(db, target);
  checkAuthority(previous, item, authority, eid ? 'edit' : 'add');
  if (draft?.id !== saved.id || draft.revision !== saved.revision ||
      (entry?.revision ?? null) !== draft.base_revision) throw new AdminError(409);
  await recheck();
  const terms = validateEntry(draft.payload);
  const result = await saveEntry(db, target, draft.payload, terms);
  if (!eid && authority.mode === 'oidc' && draft.payload.sign) {
    await db.query(`INSERT INTO activity_events (entry_id, date, country, region)
      SELECT e.id, (e.created_at AT TIME ZONE 'UTC')::date, c.country, c.region
      FROM entries e JOIN public_collections c ON c.id=e.collection_id WHERE e.id=$1`, [result.id]);
  }
  await recordChange(db, target, result, eid ? 'entry-edit' : 'entry-create');
  await db.query('DELETE FROM drafts WHERE id=$1 AND revision=$2', [saved.id, saved.revision]);
  return result.id;
}

// The caller holds the Collection lock and has checked permission and revisions.
export async function saveEntry(db: PoolClient, { cid, eid, owner }: Target,
  payload: Omit<Fields, 'terms'>, terms: string[]) {
  const { sign, signtext, text, source, detail, attribution } = payload;
  const values = [sign || null, signtext || null, text || null, source || null, detail || null, attribution || null, owner, cid];
  const { rows: [result] } = eid
    ? await db.query(`UPDATE entries SET sign=$1, signtext=$2, text=$3, source=$4, detail=$5, attribution=$6,
        updated_by=$7, updated_at=clock_timestamp(), revision=revision+1 WHERE collection_id=$8 AND id=$9 AND deleted_at IS NULL
        RETURNING id, revision`, [...values, eid])
    : await db.query(`INSERT INTO entries (sign, signtext, text, source, detail, attribution, created_by, updated_by, collection_id)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$7,$8) RETURNING id, revision`, values);
  if (!result) throw new AdminError(409);
  await replaceTerms(db, result.id, terms);
  return result;
}

export async function deleteEntry(db: PoolClient, target: Target, previous: CollectionPolicySnapshot, authority: Authority,
  revision: string, recheck: () => Promise<void>, withdraw: Withdraw) {
  const { item, entry } = await lockTarget(db, target, levels.manage);
  checkAuthority(previous, item, authority, 'manage');
  if (String(entry.revision) !== revision) throw new AdminError(409);
  await recheck();
  if (item.public_level) await withdraw(item.id, db, target.eid!);
  const { rows: [deleted] } = await db.query(`UPDATE entries SET deleted_at=clock_timestamp(),
    updated_at=clock_timestamp(), updated_by=$1, revision=revision+1
    WHERE collection_id=$2 AND id=$3 RETURNING id, revision`, [target.owner, target.cid, target.eid]);
  await recordChange(db, target, deleted, 'entry-delete');
}
