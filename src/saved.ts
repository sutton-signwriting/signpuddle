import type { Request } from 'express';
import type { Pool } from 'pg';
import { bookmarkForms, bookmarkToken } from './bookmark-form.js';
import { digest, handle, type Actor, type SessionStore } from './session-store.js';
import { writeCollection } from './write-auth.js';

function accountKey(req: Request, actor: Actor) {
  return digest(JSON.stringify(['saved', actor.id, actor.sessionId, handle(req)]));
}

// Read membership for the visible page only, regardless of the size of the account list.
export async function accountForms(db: Pool, req: Request, actor: Actor, page: string, cards: { id: string }[]) {
  const { rows } = await db.query<{ entry_id: string }>(
    'SELECT entry_id FROM saved_entries WHERE principal_id=$1 AND entry_id=ANY($2::uuid[])',
    [actor.id, cards.map(card => card.id)]);
  return bookmarkForms('account', accountKey(req, actor), page, rows.map(row => row.entry_id));
}

export async function changeSaved(sessions: SessionStore, actor: Actor, req: Request, cid: string, eid: string) {
  const { change, path, csrf } = req.body ?? {};
  if (Object.keys(req.body ?? {}).length !== 3 || Object.keys(req.query).length ||
      (change !== 'add' && change !== 'remove') || typeof path !== 'string' ||
      csrf !== bookmarkToken(accountKey(req, actor), req.path, change, path)) return 403;
  return writeCollection(sessions, actor, {
    role: 'view', target: { owner: actor.id, cid, eid },
    async commit({ db }) {
      const sql = change === 'add'
        ? 'INSERT INTO saved_entries (principal_id, entry_id) VALUES ($1,$2) ON CONFLICT DO NOTHING'
        : 'DELETE FROM saved_entries WHERE principal_id=$1 AND entry_id=$2';
      await db.query(sql, [actor.id, eid]);
      return { path };
    },
  });
}
