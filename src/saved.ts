import type { Request } from 'express';
import type { Pool, PoolClient } from 'pg';
import { bookmarkDestination } from './browse-paths.js';
import { bookmarkChange, bookmarkForms, bookmarkToken } from './bookmark-form.js';
import { digest, handle, saveWindow, type Actor, type SaveConfirmation, type SessionStore } from './session-store.js';
import { writeCollection } from './write-auth.js';

function accountKey(req: Request, actor: Actor, confirmation?: string) {
  const binding = ['saved', actor.id, actor.sessionId, handle(req)];
  if (confirmation) binding.push(confirmation);
  return digest(JSON.stringify(binding));
}

function confirmationForm(req: Request, actor: Actor, action: string, pending: SaveConfirmation,
  change = pending.expired ? 'restart' : 'confirm') {
  const key = accountKey(req, actor, pending.confirmation);
  const path = pending.path;
  return { action, change, path, csrf: bookmarkToken(key, action, change, path) };
}

function pendingChange(req: Request, actor: Actor, pending: SaveConfirmation) {
  const { change, path, csrf } = req.body;
  if (change !== 'confirm' && change !== 'restart') return;
  const expected = confirmationForm(req, actor, req.path, pending, change);
  if (path === expected.path && csrf === expected.csrf) return { change, path: expected.path };
}

// Read membership for the visible page only, regardless of the size of the account list.
export async function accountForms(db: Pool, req: Request, actor: Actor, page: string, cards: { id: string }[], filtered: boolean) {
  const ids = cards.map(card => card.id);
  const key = accountKey(req, actor);
  // Saved results and their buttons must reflect the same snapshot.
  const saved = filtered ? ids : (await db.query<{ entry_id: string }>(
    'SELECT entry_id FROM saved_entries WHERE principal_id=$1 AND entry_id=ANY($2::uuid[])',
    [actor.id, ids])).rows.map(row => row.entry_id);
  const direct = bookmarkForms('account', key, page, saved);
  const pending = actor.pendingSave;
  return {
    saved: direct.saved,
    form(entry: string, id: string, preview: boolean) {
      if (pending?.entry !== id) return direct.form(entry, id, preview);
      if (direct.saved.has(id)) return { ...direct.form(entry, id, preview), expiredExisting: pending.expired };
      return confirmationForm(req, actor, entry + '/save', pending);
    },
  };
}

class ExpiredSave extends Error {}

const clearPending = `UPDATE partner_sessions SET save_entry=NULL, save_path=NULL,
  save_confirmation=NULL, save_expires_at=NULL WHERE id=$1 AND principal_id=$2 AND save_entry=$3`;

async function finishSave(db: PoolClient, actor: Actor, pending: SaveConfirmation, restart: boolean) {
  const binding = () => [actor.sessionId, actor.id, pending.entry, pending.confirmation, new Date(Date.now())];
  const matches = 'id=$1 AND principal_id=$2 AND save_entry=$3 AND save_confirmation=$4';
  if (restart) {
    const renewed = await db.query(`UPDATE partner_sessions SET save_confirmation=gen_random_uuid(),
      save_expires_at=greatest(clock_timestamp(), $5) + $6::interval
      WHERE ${matches} AND save_expires_at <= greatest(clock_timestamp(), $5)`, [...binding(), saveWindow]);
    return renewed.rowCount ? { path: pending.path } : 403;
  }
  // The session is locked. A competing confirmation may have won since the form was read.
  const current = await db.query(`SELECT save_expires_at > greatest(clock_timestamp(), $5) AS live
    FROM partner_sessions WHERE ${matches}`, binding());
  if (!current.rowCount) return 403;
  if (current.rows[0].live) {
    await addSave(db, actor.id, pending.entry);
    // Both the unique key and the session's final logout check can block past expiry.
    await db.query('SELECT FROM partner_session_status WHERE session_id=$1 FOR SHARE', [actor.sessionId]);
    const consumed = await db.query(`${clearPending} AND save_confirmation=$4
      AND save_expires_at > greatest(clock_timestamp(), $5)`, binding());
    if (!consumed.rowCount) throw new ExpiredSave();
    if (!pending.path.includes('#')) return { path: bookmarkDestination(pending.path, pending.entry, false, false, 'account') };
  }
  return { path: pending.path };
}

function addSave(db: PoolClient, principal: string, entry: string) {
  return db.query('INSERT INTO saved_entries (principal_id, entry_id) VALUES ($1,$2) ON CONFLICT DO NOTHING',
    [principal, entry]);
}

export async function changeSaved(sessions: SessionStore, actor: Actor, req: Request, cid: string, eid: string) {
  if (Object.keys(req.body ?? {}).length !== 3 || Object.keys(req.query).length) return 403;
  const pending = actor.pendingSave?.entry === eid.toLowerCase() ? actor.pendingSave : undefined;
  const form = pending && req.body.change !== 'remove'
    ? pendingChange(req, actor, pending) : bookmarkChange(req, accountKey(req, actor));
  if (!form) return 403;
  const { change, path } = form;
  try {
    return await writeCollection(sessions, actor, {
      role: 'view', target: { owner: actor.id, cid, eid },
      async commit({ db }) {
        if (change === 'remove') {
          // Another device may have saved the Entry. Removal also retires any pending confirmation.
          if (pending) await db.query(clearPending, [actor.sessionId, actor.id, eid]);
          await db.query('DELETE FROM saved_entries WHERE principal_id=$1 AND entry_id=$2', [actor.id, eid]);
        } else if (pending) {
          return finishSave(db, actor, pending, change === 'restart');
        } else {
          await addSave(db, actor.id, eid);
        }
        return { path };
      },
    });
  } catch (error) {
    if (error instanceof ExpiredSave) return { path };
    throw error;
  }
}
