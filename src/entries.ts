import { asSwu, canonical } from './signwriting.js';
import type { Pool } from 'pg';
import { isUuid, readScope } from './collections.js';

type Entry = {
  level: number;
  id: string;
  terms: string[];
  sign: string | null;
  signtext: string | null;
  text: string | null;
  source: string | null;
  detail: string | null;
  attribution: string | null;
  created_at: Date;
  updated_at: Date;
};

export async function findEntry(db: Pool, cid: string, eid: string, actor?: string) {
  if (!isUuid(cid) || !isUuid(eid)) return;
  const { rows } = await db.query<Entry>(
    `${readScope(actor)} SELECT *, (SELECT level FROM visible WHERE id=$2) AS level FROM readable WHERE collection_id=$2 AND id=$3`, [actor, cid, eid]);
  return rows[0];
}

export function preview(body: Record<string, unknown> = {}) {
  const { value, encoding, action } = body;
  const field: 'sign' | 'signtext' = body.field === 'signtext' ? 'signtext' : 'sign';
  const form = { field, value: typeof value === 'string' ? value : '', encoding };
  if (body.field !== field || (encoding !== 'FSW' && encoding !== 'SWU')) return { ...form, invalid: true as const };
  try {
    const fsw = canonical(field, form.value, encoding);
    return { ...form, field, fsw, swu: action === 'copy' ? asSwu(fsw) : null, invalid: false as const };
  } catch {
    return { ...form, invalid: true as const };
  }
}
