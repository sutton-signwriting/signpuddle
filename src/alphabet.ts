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

export async function replaceMapping(db: PoolClient, cid: string, character: string, entries: string) {
  if (!validCharacter(character) || entries === undefined) return;
  const ids = entries.toLowerCase().split(/\s+/).filter(Boolean);
  if (ids.length > 64 || !ids.every(isUuid) || new Set(ids).size !== ids.length) return;
  // The caller holds the Collection lock shared by all Entry mutations.
  const valid = await db.query(`SELECT id FROM active_entries WHERE collection_id=$1 AND id=ANY($2::uuid[])
    AND sign IS NOT NULL`, [cid, ids]);
  if (valid.rowCount !== ids.length) return;
  const normalized = normalizedLookupKey(character);
  const { rows } = await db.query(`DELETE FROM alphabet_mappings WHERE collection_id=$1 AND character_key=$2
    RETURNING ordinal, entry_id`, [cid, normalized]);
  await db.query(`INSERT INTO alphabet_mappings (collection_id, character_key, ordinal, entry_id)
    SELECT $1, $2, n, id FROM unnest($3::uuid[]) WITH ORDINALITY AS variants(id,n)`, [cid, normalized, ids]);
  await db.query(`UPDATE collections SET content_revision=content_revision+1,
    policy_revision=policy_revision+1 WHERE id=$1`, [cid]);
  return { before: { character, variants: rows }, after: { character, ids } };
}
