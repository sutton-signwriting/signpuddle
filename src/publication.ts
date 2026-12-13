import type { PoolClient } from 'pg';
import { covers } from './policy.js';
import type { Actor, Authority, SessionStore } from './session-store.js';
import { AdminError, type CollectionPolicySnapshot, type Withdraw } from './administration.js';
import { prepareTarget, writerRole, type Draft, type Fields, type Target } from './drafts.js';
import { checkPolicyDrift, preflightCollection, writeCollection } from './write-auth.js';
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
  checkPolicyDrift(previous, item);
  if (item.require_site_grant && !covers(authority.grants, role, item)) throw new AdminError(403);
}

export async function publish(sessions: SessionStore, actor: Actor, target: Target, saved: Draft, snapshot?: CollectionPolicySnapshot) {
  const role = writerRole(target);
  const previous = snapshot ?? (await preflightCollection(sessions, actor, target, role, prepareTarget)).item;
  return writeCollection(sessions, actor, {
    target, previous, role,
    async prepare({ db }) {
      const { draft, entry } = await prepareTarget(db, target);
      if (draft?.id !== saved.id || draft.revision !== saved.revision ||
          (entry?.revision ?? null) !== draft.base_revision) throw new AdminError(409);
      return { draft, terms: validateEntry(draft.payload) };
    },
    async commit({ db, authority, prepared: { draft, terms } }) {
      const result = await saveEntry(db, target, draft.payload, terms);
      if (!target.eid && authority.mode === 'oidc' && draft.payload.sign) {
        await db.query(`INSERT INTO activity_events (entry_id, date, country, region)
          SELECT e.id, (e.created_at AT TIME ZONE 'UTC')::date, c.country, c.region
          FROM entries e JOIN public_collections c ON c.id=e.collection_id WHERE e.id=$1`, [result.id]);
      }
      await recordChange(db, target, result, target.eid ? 'entry-edit' : 'entry-create');
      await db.query('DELETE FROM drafts WHERE id=$1 AND revision=$2', [draft.id, draft.revision]);
      return result.id;
    },
  });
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

export function deleteEntry(sessions: SessionStore, actor: Actor, target: Target, previous: CollectionPolicySnapshot,
  revision: string, withdraw: Withdraw) {
  return writeCollection(sessions, actor, {
    target, previous, role: 'manage',
    async prepare({ db }) {
      const { entry } = await prepareTarget(db, target);
      if (!entry || String(entry.revision) !== revision) throw new AdminError(409);
    },
    async commit({ db, item }) {
      if (item.public_level) await withdraw(item.id, db, target.eid!);
      const { rows: [deleted] } = await db.query(`UPDATE entries SET deleted_at=clock_timestamp(),
        updated_at=clock_timestamp(), updated_by=$1, revision=revision+1
        WHERE collection_id=$2 AND id=$3 RETURNING id, revision`, [target.owner, target.cid, target.eid]);
      await recordChange(db, target, deleted, 'entry-delete');
    },
  });
}
