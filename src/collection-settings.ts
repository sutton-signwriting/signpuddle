import { createHmac, randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { accountSource, administer, AdminError, loadPolicy, policy, requireLevel } from './administration.js';
import { adjustMapping } from './alphabet.js';
import { failures } from './monitor.js';
import { type EntryStorage, publicationWithdrawal, publishMedia } from './media-publication.js';
import { levels } from './policy.js';
import { AuthorizationRequired, ConfirmationRequired, SessionEnded, type Actor, type Authority, type SessionStore } from './session-store.js';
import { writeCollection } from './write-auth.js';

type Form = Record<string, string>;

function settingsRole({ action }: Form) {
  return action === 'metadata' || action === 'refresh' ? 'manage' : 'admin';
}

function settingsFields(form: Form): Form | undefined {
  const { action, revision, name, description, kind, icon, language, country, region, public_level, registered_level } = form;
  if (action === 'metadata') return { action, revision, name, description, kind, icon, language };
  if (action === 'policy') return { action, revision, country, region, public_level, registered_level };
  if (action === 'editMapping') {
    const entries = adjustMapping(form.variants, form.adjust);
    if (entries !== undefined) return { action: 'alphabet', revision, key: form.key, character: form.key, entries };
  }
  if (action === 'alphabet') return { action, revision, key: form.key, character: form.character, entries: form.entries };
  if (action === 'archive') return { action, revision };
}

async function proposeSettings(db: PoolClient, authority: Authority, actor: Actor, cid: string, form: Form) {
  const { session } = accountSource(authority);
  const fields = settingsFields(form);
  if (form.action === 'policy') policy(form);
  const { rows: [row] } = await db.query<{ id: string }>(`
    INSERT INTO collection_settings_forms (${session}, collection_id, fields) VALUES ($1,$2,$3) RETURNING id
  `, [actor.sessionId, cid, fields]);
  return row.id;
}

// Only keep entered values. Never save a CSRF token or a prior authorization.
async function holdSettings(pool: Pool | PoolClient, sessionId: string, mode: Authority['mode'], cid: string, fields: Form) {
  const id = randomUUID();
  const { session } = accountSource({ mode });
  const minimum = levels[settingsRole(fields)];
  await pool.query(`
    INSERT INTO collection_settings_forms (id, ${session}, collection_id, fields, interrupted)
    SELECT $1, s.id, a.id, $4, true FROM ${session}s s JOIN collection_access(s.principal_id) a ON a.id=$3
    WHERE s.id=$2 AND a.level >= $5
  `, [id, sessionId, cid, fields, minimum]);
  return id;
}

export async function submitSettings(storage: EntryStorage, sessions: SessionStore,
  actor: Actor | { id: undefined; sessionId: string }, mode: Authority['mode'], cid: string, form: Form) {
  const { pool } = storage;
  const fields = settingsFields(form);
  const role = settingsRole(form);
  try {
    if (!actor.id) throw new AuthorizationRequired();
    if (form.action === 'editMapping' && fields) return await correction(pool, sessions, actor, cid, fields, 200);
    const manager = actor;
    const previous = await loadPolicy(pool, cid, manager.id);
    if (!previous) throw new AdminError(404);
    requireLevel(previous, levels[role]);
    if (!storage.store && form.action === 'refresh') throw new AdminError(404);
    return await writeCollection(sessions, manager, {
      previous, revision: form.revision, role,
      async prepare({ db, item }) {
        if (form.action !== 'refresh') return;
        if (!item.public_level) throw new AdminError(422);
        // Wait for the queue row before the final session deadline check.
        const pending = await db.query(`SELECT FROM exports
          WHERE collection_id=$1 AND actor_id IS NULL AND status <> 'running' FOR UPDATE`, [item.id]);
        if (!pending.rowCount) throw new AdminError(409);
      },
      async commit({ db, item, authority }) {
        if (form.action === 'policy' || form.action === 'archive') {
          return { id: await proposeSettings(db, authority, manager, cid, form) };
        }
        await administer(db, item, manager.id, form, storage.additional);
        return { saved: true };
      },
    }).catch(error => {
      if (!fields || !(error instanceof AdminError) || ![409, 422].includes(error.status)) throw error;
      return correction(pool, sessions, manager, cid, fields, error.status);
    });
  } catch (error) {
    // Renewing authorization can interrupt either the first write or its correction.
    if (!fields || error instanceof SessionEnded || error instanceof AdminError) throw error;
    const id = await holdSettings(pool, actor.sessionId, mode, cid, fields);
    const challenge = error instanceof ConfirmationRequired ? 'step-up' as const
      : error instanceof AuthorizationRequired ? 'continue' as const : undefined;
    return { id, challenge };
  }
}

// Reauthorize after a failed transaction. A stale submission can only refill
// the editor. It cannot authorize a new confirmation or repeat a write.
async function correction(pool: Pool, sessions: SessionStore, actor: Actor, cid: string, fields: Form, status: number) {
  const previous = await loadPolicy(pool, cid, actor.id);
  if (!previous) throw new AdminError(404);
  return writeCollection(sessions, actor, {
    previous, revision: String(previous.policy_revision), role: settingsRole(fields),
    async commit({ item, db }) {
      if (fields.action === 'alphabet') {
        const current = await loadPolicy(db, cid, actor.id, true);
        if (!current?.mappings) throw new AdminError(403);
        item = current;
        // If the key disappeared, allow a fresh single character on resubmission.
        if (!current.mappings.some(mapping => mapping.key === fields.key)) delete fields.key;
      }
      return { item, fields, status: fields.revision === String(item.policy_revision) ? status : 409 };
    },
  });
}

export async function settingsReview(storage: EntryStorage, sessions: SessionStore, actor: Actor, cid: string, id: string,
  mode: Authority['mode'], submission?: Form) {
  const { pool, store } = storage;
  const previous = await loadPolicy(pool, cid, actor.id);
  if (!previous) throw new AdminError(404);
  requireLevel(previous, levels.manage);
  const { session } = accountSource({ mode });
  // The web role can insert or discard a proposal, never change its fields.
  const selection = `FROM collection_settings_forms WHERE id=$1 AND collection_id=$2 AND ${session}=$3`;
  const params = [id, cid, actor.sessionId];
  const { rows: [row] } = await pool.query<{ fields: Form; interrupted: boolean }>(
    'SELECT fields, interrupted ' + selection, params);
  if (!row) throw new AdminError(404);
  const { fields } = row;
  if (row.interrupted) {
    if (submission) throw new AdminError(422);
    return correction(pool, sessions, actor, cid, fields, 200);
  }
  requireLevel(previous, levels.admin);
  const next = fields.action === 'policy' ? policy(fields) : undefined;
  if (!next && submission?.action === 'edit') throw new AdminError(422);
  const confirm = submission?.action === 'confirm';
  const files = publicationWithdrawal(storage, previous.id);
  const result = await writeCollection(sessions, actor, {
    role: 'admin', previous, revision: fields.revision,
    withLock: confirm && previous.public_level && !next?.public_level ? files.withLock : undefined,
    async prepare({ db, item, authority }) {
      // Another request may have consumed this review while we waited.
      if (!(await db.query('SELECT ' + selection, params)).rowCount) throw new AdminError(404);
      const review = createHmac('sha256', actor.sessionId).update(JSON.stringify([
        'settings', id, actor.id, authority.authorizationRevision, cid, item.policy_revision, item.name,
        item.country, item.region, item.public_level, item.registered_level, item.require_site_grant, fields,
      ])).digest('base64url');
      if (submission && submission.review !== review) throw new AdminError(409);
      if (confirm && item.public_level && !next?.public_level) await files.prepare(db);
      return review;
    },
    async commit({ db, item, prepared: review }) {
      if (confirm) await administer(db, item, actor.id, fields, () => files.withdraw(db));
      if (submission) await db.query('DELETE FROM collection_settings_forms WHERE id=$1', [id]);
      const edit = submission?.action === 'edit' ? await holdSettings(db, actor.sessionId, mode, cid, fields) : undefined;
      return { item, next, review, edit };
    },
  }).catch(files.rollback).catch(error => {
    if (error instanceof AdminError && error.status === 409) return correction(pool, sessions, actor, cid, fields, 409);
    throw error;
  });
  if ('status' in result) return result;
  await files.committed();
  // Visibility is committed. Reconciliation can repair a failed projection.
  if (confirm && store && next?.public_level && !result.item.public_level) {
    try {
      await publishMedia(pool, store, result.item.id);
    } catch {
      failures.unavailable++;
      return { ...result, mediaPending: true };
    }
  }
  return { ...result, mediaPending: false };
}
