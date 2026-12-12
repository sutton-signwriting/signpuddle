import { asSwu, canonical } from './signwriting.js';
import type { Pool } from 'pg';
import { isCollectionId } from './collections.js';

type Entry = {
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

export async function findEntry(db: Pool, cid: string, eid: string) {
  if (!isCollectionId(cid) || !isCollectionId(eid)) return;
  const { rows } = await db.query<Entry>(
    'SELECT * FROM public_entries WHERE collection_id=$1 AND id=$2', [cid, eid]);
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
