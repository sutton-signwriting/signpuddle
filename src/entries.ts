import { asSwu, canonical } from './signwriting.js';
import type { Pool } from 'pg';
import { isUuid, readScope } from './collections.js';

type Entry = {
  level: number;
  language: string;
  collection_name: string;
  id: string;
  terms: { term: string; language: string | null }[];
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
    `${readScope(actor)} SELECT e.id, e.sign, e.signtext, e.text, e.source, e.detail,
      e.attribution, e.created_at, e.updated_at, v.level, v.language, v.name AS collection_name,
      ARRAY(SELECT json_build_object('term', term, 'language', language)
        FROM ${actor ? 'active_terms' : 'public_terms'} WHERE entry_id=e.id ORDER BY ordinal) AS terms
      FROM readable e JOIN visible v ON v.id=e.collection_id WHERE e.collection_id=$2 AND e.id=$3`, [actor, cid, eid]);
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
