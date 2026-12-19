import type { PoolClient } from 'pg';
import { alphabetSigns } from './alphabet.js';
import { csvHeader, csvRow } from './interchange.js';

export type Format = 'csv' | 'json';

// The caller holds one repeatable-read snapshot across all cursors.
async function* rows(db: PoolClient, query: string, cid: string) {
  await db.query('DECLARE exported NO SCROLL CURSOR FOR ' + query, [cid]);
  for (;;) {
    const batch = await db.query('FETCH 100 FROM exported');
    yield* batch.rows;
    if (batch.rows.length < 100) break;
  }
  await db.query('CLOSE exported');
}

export async function* entries(db: PoolClient, cid: string, format: Format, processed?: () => void) {
  const query = `SELECT e.id, original.legacy_sid, e.sign, e.signtext, e.terms, e.text, e.source, e.detail,
    e.attribution, e.created_at, e.updated_at, ARRAY(
      SELECT json_build_object('id',id,'mime',mime,'size',size,'filename',filename,'sha256',encode(sha256,'hex'))
      FROM media WHERE entry_id=e.id AND state='ready' ORDER BY position
    ) AS media FROM active_entries e JOIN entries original ON original.id=e.id
    WHERE e.collection_id=$1 ORDER BY e.id`;
  yield format === 'csv' ? csvHeader : `{"version":1,"collection":"${cid}","encoding":"FSW","entries":[`;
  let separator = '';
  for await (const entry of rows(db, query, cid)) {
    yield format === 'csv' ? csvRow(entry) : separator + JSON.stringify(entry);
    processed?.();
    separator = ',';
  }
  if (format === 'json') yield ']}\n';
}

export async function* mappings(db: PoolClient, cid: string, language: string, kind: 'dictionary' | 'alphabet') {
  const source = kind === 'dictionary'
    ? `SELECT DISTINCT phrase_key(search_key) AS key, entry_id, 0 AS ordinal FROM active_terms WHERE collection_id=$1`
    : `SELECT character_key AS key, entry_id, ordinal FROM (${alphabetSigns()}) a WHERE collection_id=$1`;
  const query = `SELECT key, array_agg(e.sign ORDER BY ordinal, e.id) AS signs
    FROM (${source}) m JOIN active_entries e ON m.entry_id=e.id
    WHERE e.sign IS NOT NULL GROUP BY key ORDER BY key COLLATE "C"`;
  yield `{"version":1,"collection":"${cid}","language":${JSON.stringify(language)},"mappings":[`;
  let separator = '';
  for await (const mapping of rows(db, query, cid)) {
    yield separator + JSON.stringify(mapping);
    separator = ',';
  }
  yield ']}\n';
}
