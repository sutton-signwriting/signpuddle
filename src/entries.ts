import { asSwu, canonical, isEncoding, type Field } from './signwriting.js';
import type { Pool } from 'pg';
import { readScope, entryScope, isUuid, orderedTerms, termLanguage } from './collections.js';

type Entry = {
  level: number;
  can_edit: boolean;
  language: string;
  collection_name: string;
  id: string;
  terms: { term: string; language: string | null }[];
  topic: string | null;
  sign: string | null;
  signtext: string | null;
  text: string | null;
  source: string | null;
  detail: string | null;
  attribution: string | null;
  original_credit: string | null;
  revision: number;
  history: { revision: number; changed_at: string; imported: boolean; categories: string[]; credit: string | null }[];
  created_at: Date;
  updated_at: Date;
};

export function displayTerms(ordered: Entry['terms'], locale: string) {
  const names = new Intl.DisplayNames(locale, { type: 'language' });
  const terms = ordered.map(({ term, language }) => {
    const tag = termLanguage(language);
    return { term, tag, label: tag && names.of(tag) };
  });
  return { terms, termLanguages: [...new Set(terms.map(item => item.label).filter(Boolean))] };
}

export async function entryReference(db: Pool, { cid, eid }: { cid: string; eid: string }, actor?: string) {
  const { rows: [entry] } = await db.query<{ reference: string }>(`
    ${readScope(actor)}
    SELECT e.entry_reference::text AS reference FROM readable r JOIN entries e ON e.id=r.id
    WHERE r.collection_id=$2 AND r.id=$3
  `, [actor, cid, eid]);
  return entry?.reference;
}

// Image and tool requests need only the writing. Keep the revision list on Split.
export async function entryWriting(db: Pool, cid: string, eid: string, actor?: string) {
  if (!isUuid(cid) || !isUuid(eid)) return;
  const { rows } = await db.query<Pick<Entry, 'id' | 'sign' | 'signtext'>>(
    `${readScope(actor)} SELECT id, sign, signtext FROM readable WHERE collection_id=$2 AND id=$3`, [actor, cid, eid]);
  return rows[0];
}

export async function findEntry(db: Pool, cid: string, eid: string, actor?: string) {
  if (!isUuid(cid) || !isUuid(eid)) return;
  const { rows } = await db.query<Entry>(
    `${entryScope(actor)} SELECT e.id, e.topic, e.sign, e.signtext, e.text, e.source, e.detail,
      e.attribution, e.original_credit, e.revision, e.history, e.created_at, e.updated_at, v.level, v.language, v.name AS collection_name,
      ${actor ? 'can_edit_entry(v.level, (SELECT owner_id FROM active_entry_owners WHERE id=e.id), $1)' : 'false'} AS can_edit,
      ${orderedTerms('tagged')} AS terms
      FROM readable e JOIN visible v ON v.id=e.collection_id WHERE e.collection_id=$2 AND e.id=$3`, [actor, cid, eid]);
  return rows[0];
}

export function preview(body: Record<string, unknown> = {}) {
  const { value, encoding } = body;
  const field: Field = body.field === 'signtext' ? 'signtext' : 'sign';
  const form = { field, value: typeof value === 'string' ? value : '', encoding };
  if (body.field !== field || !isEncoding(encoding)) return { ...form, invalid: true as const };
  try {
    const fsw = canonical(field, form.value, encoding);
    return { ...form, fsw, invalid: false as const };
  } catch {
    return { ...form, invalid: true as const };
  }
}

export function notation(entry: Entry, body?: Record<string, unknown>) {
  function draft(field: Field) {
    const value = body?.[field];
    return {
      value: typeof value === 'string' ? value : entry[field],
      encoding: body?.[field + 'Encoding'] ?? 'FSW',
      output: body?.[field + 'Output'] ?? 'FSW',
    };
  }
  const drafts = { sign: draft('sign'), signtext: draft('signtext') };
  if (!body) return { drafts, result: null };
  const field = body.field;
  if ((field !== 'sign' && field !== 'signtext') || !entry[field]) return { drafts, result: { invalid: true as const } };
  const { encoding, output } = drafts[field];
  const result = preview({ field, encoding, value: body[field] });
  if (result.invalid || !isEncoding(output)) {
    return { drafts, result: { field, invalid: true as const } };
  }
  return { drafts, result: { ...result, text: output === 'SWU' ? asSwu(result.fsw) : result.fsw } };
}
