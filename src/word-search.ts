import { searchRank, searchResults, type SearchOptions } from './search-results.js';
import { searchSnapshot } from './search-db.js';
import type { Pool } from 'pg';
import { caseFold } from 'unicode-case-folding';
import { entryScope, isUuid, termChoices } from './collections.js';

const modes = ['exact', 'prefix', 'contains'] as const;
type WordSearch = { key: string; mode: typeof modes[number] };

export function wordQuery(params: Record<string, unknown>) {
  const input = Array.isArray(params.q) ? params.q[0] : params.q;
  const q = typeof input === 'string' ? input : '';
  const key = q.length > 256 ? '' : caseFold(q.normalize('NFC').replace(/^[\s\u0085]+|[\s\u0085]+$/gu, ''));
  const mode = modes.find(value => value === params.mode) ?? 'exact';
  const invalid = (params.mode !== undefined && params.mode !== mode)
    || (params.q !== undefined ? params.q !== q || !key || q.includes('\0') : params.page !== undefined || params.mode !== undefined);
  return { type: 'word' as const, submitted: !!key, q, key, mode, modes, invalid };
}

export async function searchWords(db: Pool, cid: string, search: WordSearch & SearchOptions, page: number,
  locale: string, actor?: string) {
  if (!isUuid(cid)) return;
  return searchSnapshot(db, async client => {
    const { tags, preferred, preferredLanguages } = await termChoices(client, cid, locale, search.spoken, actor);
    const values: unknown[] = [actor, cid, search.key, search.topic];
    const literal = search.key.replace(/[!%_]/g, '!$&');
    const pattern = (search.mode === 'contains' ? '%' : '') + literal + '%';
    const predicate = search.mode === 'exact' ? 'search_key=$3' : "search_key LIKE $5 ESCAPE '!'";
    if (search.mode !== 'exact') values.push(pattern);
    const languages = '$' + values.push(preferredLanguages);
    const saved = search.savedIds ? `AND entry_id=ANY($${values.push(search.savedIds)}::uuid[])` : '';
    const rank = searchRank(search.sort, languages, 'best');
    const sql = `
      ${entryScope(actor)}, spellings AS (
        SELECT entry_id, term, min(ordinal) AS ordinal,
          bool_or(coalesce(language=ANY(${languages}::text[]), false)) AS preferred,
          CASE WHEN search_key=$3 THEN 0 WHEN starts_with(search_key,$3) THEN 1 ELSE 2 END AS rank
        FROM tagged WHERE ${predicate} ${saved}
        GROUP BY entry_id, term, search_key
      ), hits_by_entry AS (
        SELECT entry_id, min(rank) AS best, array_agg(term ORDER BY preferred DESC, ordinal) AS terms
        FROM spellings GROUP BY entry_id
      ), matches AS (
        SELECT e.id, hits_by_entry.terms, ${rank} AS rank FROM hits_by_entry JOIN readable e ON e.id=entry_id
        WHERE e.collection_id=$2 AND ($4::text IS NULL OR e.topic=$4)
      )
    `;
    const result = await searchResults(client, { sql, values, languages }, search.frequency, page, actor);
    return result && { ...result, tags, preferred };
  });
}
