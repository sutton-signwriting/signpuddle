import { createHmac, randomBytes } from 'node:crypto';
import { parseCookie } from 'cookie';
import type { Request, Response } from 'express';
import type { Pool, PoolClient } from 'pg';
import { bookmarkDestination } from './browse-paths.js';
import { cookie } from './auth.js';
import { digest } from './session-store.js';
import { transaction } from './transaction.js';

const name = '__Host-signpuddle-visit';
type Visit = { form_key: Buffer; entries: string[] };

function handle(req: Request) {
  const value = parseCookie(req.headers.cookie ?? '')[name];
  return value && /^[\w-]{43}$/.test(value) ? digest(value) : undefined;
}

async function load(db: Pool | PoolClient, key: Buffer, lock = false) {
  return (await db.query<Visit>(`SELECT form_key, entries FROM visit_bookmarks
    WHERE handle_digest=$1 AND expires_at > clock_timestamp() ${lock ? 'FOR UPDATE' : ''}`, [key])).rows[0];
}

function token(visit: Visit, action: string, change: string, path: string) {
  return createHmac('sha256', visit.form_key).update(JSON.stringify([action, change, path])).digest('base64url');
}

export async function readVisit(db: Pool, res: Response) {
  const key = handle(res.req);
  let visit = key && await load(db, key);
  return {
    entries: visit?.entries ?? [],
    async forms(page: string) {
      if (!visit) {
        const value = randomBytes(32).toString('base64url');
        visit = { form_key: randomBytes(32), entries: [] };
        await db.query('DELETE FROM visit_bookmarks WHERE expires_at <= now()');
        await db.query('INSERT INTO visit_bookmarks (handle_digest, form_key) VALUES ($1,$2)',
          [digest(value), visit.form_key]);
        res.cookie(name, value, cookie);
      }
      const current = visit;
      return (entry: string, id: string, preview: boolean) => {
        const action = entry + '/bookmark';
        const change = current.entries.includes(id) ? 'remove' : 'add';
        const path = bookmarkDestination(page, id, change === 'remove', preview);
        return { action, change, path, csrf: token(current, action, change, path) };
      };
    },
  };
}

export async function changeVisit(db: Pool, req: Request, cid: string, eid: string) {
  const key = handle(req);
  const { change, path, csrf } = req.body ?? {};
  if (!key || (change !== 'add' && change !== 'remove') || typeof path !== 'string') return 403;
  return transaction(db, async client => {
    const visit = await load(client, key, true);
    if (!visit || csrf !== token(visit, req.path, change, path)) return 403;
    // Serialize duplicate submissions and drop withdrawn Entries before testing the limit.
    const { rows } = await client.query<{ id: string }>(`
      SELECT id FROM public_entries WHERE id=ANY($1::uuid[]) OR (collection_id=$2 AND id=$3)
    `, [visit.entries, cid, eid]);
    const entries = new Set(rows.map(row => row.id));
    if (!entries.has(eid)) return 404;
    if (change === 'remove') entries.delete(eid);
    if (entries.size > 100) return 409;
    const updated = await client.query(`UPDATE visit_bookmarks SET entries=$2
      WHERE handle_digest=$1 AND expires_at > clock_timestamp()`, [key, [...entries]]);
    if (!updated.rowCount) return 403;
    return { path };
  });
}
