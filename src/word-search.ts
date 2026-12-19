import { frequencyPage, type Frequency } from './frequency.js';
import { type SearchItem, searchItems, pageSize, searchSnapshot } from './search-db.js';
import type { Pool } from 'pg';
import { caseFold } from 'unicode-case-folding';
import { entryScope, isUuid, selectedTermKey, termChoices, termPriority, topicChoices, type Sort } from './collections.js';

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

type WordItem = SearchItem & { translation: string | null };
type Result = { name: string; total: number; items: WordItem[]; topics: string[] };

type WordOptions = WordSearch & { frequency: Frequency; topic?: string; sort: Sort; spoken?: string };

export async function searchWords(db: Pool, cid: string, search: WordOptions, page: number,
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
    const priority = termPriority(languages);
    const rank = search.sort === 'featured' ? 'best' :
      `row_number() OVER (ORDER BY ${selectedTermKey(priority)} ${search.sort === 'asc' ? 'ASC' : 'DESC'}, e.id)`;
    const sql = `
      ${entryScope(actor)}, spellings AS (
        SELECT entry_id, term, min(ordinal) AS ordinal,
          bool_or(coalesce(language=ANY(${languages}::text[]), false)) AS preferred,
          CASE WHEN search_key=$3 THEN 0 WHEN starts_with(search_key,$3) THEN 1 ELSE 2 END AS rank
        FROM tagged WHERE ${predicate}
        GROUP BY entry_id, term, search_key
      ), hits_by_entry AS (
        SELECT entry_id, min(rank) AS best, array_agg(term ORDER BY preferred DESC, ordinal) AS terms
        FROM spellings GROUP BY entry_id
      ), matches AS (
        SELECT e.id, hits_by_entry.terms, ${rank} AS rank FROM hits_by_entry JOIN readable e ON e.id=entry_id
        WHERE e.collection_id=$2 AND ($4::text IS NULL OR e.topic=$4)
      )
    `;
    if (search.frequency.level) {
      const result = await frequencyPage(client, sql, values, search.frequency, page, actor);
      return result && { ...result, tags, preferred };
    }
    const { rows: [result] } = await client.query<Result>(sql + `
      SELECT name, (SELECT count(*)::int FROM matches) AS total, ${topicChoices} AS topics,
        ARRAY(SELECT row_to_json(item) FROM (
          ${searchItems('matches', '$' + (values.length + 1), languages)}
        ) item) AS items FROM visible WHERE id=$2
    `, [...values, (page - 1) * pageSize]);
    if (result) return { ...result, tags, preferred, hasNext: page * pageSize < result.total };
  });
}
