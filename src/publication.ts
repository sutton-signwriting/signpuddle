import { createHmac } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { Actor, SessionStore } from './session-store.js';
import { publicationWithdrawal, type EntryStorage } from './media-publication.js';
import { AdminError, type CollectionPolicySnapshot } from './administration.js';
import { limits, lockPublishedEntry, prepareTarget, writerRole, type Draft, type Fields, type Target } from './drafts.js';
import { preflightCollection, writeCollection } from './write-auth.js';
import { matchTermLanguages, parseTerms, validTerms, type TaggedTerm } from './term-lines.js';
import { publishedContent, recordPublication, recordRevision } from './entry-history.js';
import { canonical } from './signwriting.js';

export class InvalidField extends AdminError {
  constructor(readonly field: 'sign' | 'signtext' | 'terms', readonly messageKey: 'invalidSign' | 'invalidTerms' | 'missingWriting') { super(422); }
}

export function validateEntry(payload: Fields) {
  const { sign, signtext } = payload;
  const terms = parseTerms(payload.terms);
  if (!sign && !signtext) throw new InvalidField('sign', 'missingWriting');
  if (!validTerms(terms, limits.terms)) throw new InvalidField('terms', 'invalidTerms');
  for (const field of ['sign', 'signtext'] as const) {
    try {
      if (payload[field]) canonical(field, payload[field]);
    } catch {
      throw new InvalidField(field, 'invalidSign');
    }
  }
  return terms;
}

export async function entryTerms(db: PoolClient, id: string | null, terms: string[], context?: TaggedTerm[] | null) {
  if (context || !id) return matchTermLanguages(terms, context ?? []);
  const { rows } = await db.query<TaggedTerm>(
    'SELECT term, language FROM terms WHERE entry_id=$1 ORDER BY ordinal', [id]);
  return matchTermLanguages(terms, rows);
}

async function replaceTerms(db: PoolClient, id: string, terms: string[], context?: TaggedTerm[] | null) {
  const languages = (await entryTerms(db, id, terms, context)).map(item => item.language);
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
      const result = await saveEntry(db, target, draft.payload, terms, { context: draft.term_context });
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
  payload: Omit<Fields, 'terms'>, terms: string[], sourceInfo: { context: TaggedTerm[] | null } | { imported: true }) {
  const before = eid ? await publishedContent(db, eid) : undefined;
  const { sign, signtext, text, source, detail, attribution } = payload;
  // Imports and older forms omit the topic. Only an explicit empty string clears it.
  const values = [sign || null, signtext || null, text || null, source || null, detail || null,
    attribution || null, owner, cid, payload.topic];
  const { rows: [result] } = eid
    ? await db.query(`UPDATE entries SET sign=$1, signtext=$2, text=$3, source=$4, detail=$5, attribution=$6,
        topic=NULLIF(coalesce($9, topic), ''), updated_by=$7, updated_at=clock_timestamp(), revision=revision+1
        WHERE collection_id=$8 AND id=$10 AND deleted_at IS NULL
        RETURNING id, revision`, [...values, eid])
    : await db.query(`INSERT INTO entries (sign, signtext, text, source, detail, attribution, created_by, updated_by,
        collection_id, topic${'imported' in sourceInfo ? '' : ', owner_id'})
        VALUES ($1,$2,$3,$4,$5,$6,$7,$7,$8,NULLIF($9, '')${'imported' in sourceInfo ? '' : ', $7'}) RETURNING id, revision`, values);
  if (!result) throw new AdminError(409);
  await replaceTerms(db, result.id, terms, 'context' in sourceInfo ? sourceInfo.context : undefined);
  await recordPublication(db, result, before, 'imported' in sourceInfo ? sourceInfo : { credit: payload.editCredit });
  return result;
}

// A revision number alone can be copied to another Entry or edited after
// a conflict. Bind this review to the same sign-in and Collection policy.
function deletionMarker(actor: Actor, authorizationRevision: number, item: CollectionPolicySnapshot,
  eid: string, revision: number) {
  return createHmac('sha256', actor.sessionId).update(JSON.stringify([
    'entry-delete', actor.id, authorizationRevision, item.id, item.policy_revision, item.public_level, eid.toLowerCase(), revision,
  ])).digest('base64url');
}

export async function reviewDeletion(sessions: SessionStore, actor: Actor, target: Target) {
  if (!target.eid) throw new AdminError(404);
  const { item, prepared: entry, authorizationRevision } =
    await preflightCollection(sessions, actor, target, 'manage', lockPublishedEntry);
  return { item, entry, review: deletionMarker(actor, authorizationRevision, item, target.eid, entry.revision) };
}

export function deleteEntry(sessions: SessionStore, actor: Actor, target: Target, previous: CollectionPolicySnapshot,
  form: { revision: string; review: string }, storage: EntryStorage) {
  const { eid } = target;
  if (!eid) throw new AdminError(404);
  const files = publicationWithdrawal(storage, previous.id, eid);
  return writeCollection(sessions, actor, {
    target, previous, role: 'manage',
    withLock: previous.public_level ? files.withLock : undefined,
    async prepare({ db, item, authority }) {
      const entry = await lockPublishedEntry(db, target);
      if (String(entry.revision) !== form.revision ||
          form.review !== deletionMarker(actor, authority.authorizationRevision, item, eid, entry.revision)) {
        throw new AdminError(409);
      }
      if (item.public_level) await files.prepare(db);
    },
    async commit({ db, item }) {
      if (item.public_level) await files.withdraw(db);
      const { rows: [deleted] } = await db.query(`UPDATE entries SET deleted_at=clock_timestamp(),
        updated_at=clock_timestamp(), updated_by=$1, revision=revision+1
        WHERE collection_id=$2 AND id=$3 RETURNING id, revision`, [target.owner, target.cid, target.eid]);
      await recordRevision(db, deleted, ['deleted']);
      await recordChange(db, target, deleted, 'entry-delete');
    },
  }).then(files.committed, files.rollback);
}
