import type { PoolClient } from 'pg';
import { caseFold } from 'unicode-case-folding';
import { isUuid } from './collections.js';

const segmenter = new Intl.Segmenter('und', { granularity: 'grapheme' });

export function characters(text: string) {
  return Array.from(segmenter.segment(text), part => part.segment);
}

export function normalizedLookupKey(text: string) {
  return caseFold(text.normalize('NFC'));
}

export function validCharacter(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 32 && characters(value).length === 1 &&
    !/[\s\p{Cc}]/u.test(value);
}

// Later Entry edits can give two alternatives the same sign. Keep the first
// in preference order without discarding the other Entry's stored mapping.
export function alphabetSigns(publicOnly = false) {
  return `SELECT DISTINCT ON (m.collection_id, m.character_key, e.sign)
      m.collection_id, m.character_key, m.entry_id, m.ordinal, e.sign
    FROM ${publicOnly ? 'public_alphabet' : 'alphabet_mappings'} m
    JOIN ${publicOnly ? 'public_entries' : 'active_entries'} e ON e.id=m.entry_id
    WHERE e.sign IS NOT NULL
    ORDER BY m.collection_id, m.character_key, e.sign, m.ordinal`;
}

function orderedIds(entries: string) {
  const ids = entries?.toLowerCase().split(/\s+/).filter(Boolean);
  if (ids && ids.length <= 64 && ids.every(isUuid) && new Set(ids).size === ids.length) return ids;
}

// An adjustment only prepares the ordinary editor. Save revalidates the full list.
export function adjustMapping(variants: string, adjustment: string) {
  const ids = orderedIds(variants);
  if (!ids?.length || !adjustment) return;
  if (adjustment === 'edit') return ids.join('\n');
  const [action, id] = adjustment.split(':');
  const index = ids.indexOf(id);
  if (index < 0) return;
  ids.splice(index, 1);
  if (action === 'up' && index > 0) ids.splice(index - 1, 0, id);
  else if (action === 'down' && index < ids.length) ids.splice(index + 1, 0, id);
  else if (action !== 'remove') return;
  return ids.join('\n');
}

export async function replaceMapping(db: PoolClient, cid: string, character: string, entries: string, key?: string) {
  const ids = orderedIds(entries);
  if (!character || !ids) return;
  // Case folding can expand one grapheme (ß → ss). An existing key may be
  // edited verbatim, but a new mapping must start with one character.
  if (key !== undefined) {
    if (key !== character || !(await db.query(
      'SELECT FROM alphabet_mappings WHERE collection_id=$1 AND character_key=$2 LIMIT 1', [cid, key])).rowCount) return;
  } else if (!validCharacter(character)) return;
  // The caller holds the Collection lock shared by all Entry mutations.
  const valid = await db.query(`SELECT DISTINCT sign FROM active_entries WHERE collection_id=$1 AND id=ANY($2::uuid[])
    AND sign IS NOT NULL`, [cid, ids]);
  if (valid.rowCount !== ids.length) return;
  const normalized = key ?? normalizedLookupKey(character);
  const { rows } = await db.query(`DELETE FROM alphabet_mappings WHERE collection_id=$1 AND character_key=$2
    RETURNING ordinal, entry_id`, [cid, normalized]);
  await db.query(`INSERT INTO alphabet_mappings (collection_id, character_key, ordinal, entry_id)
    SELECT $1, $2, n, id FROM unnest($3::uuid[]) WITH ORDINALITY AS variants(id,n)`, [cid, normalized, ids]);
  await db.query(`UPDATE collections SET content_revision=content_revision+1,
    policy_revision=policy_revision+1 WHERE id=$1`, [cid]);
  return { before: { character, variants: rows }, after: { character, ids } };
}
