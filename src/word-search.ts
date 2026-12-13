import { frequencyPage, type Frequency } from './frequency.js';
import { pageSize, searchSnapshot } from './search-db.js';
import type { Pool } from 'pg';
import { caseFold } from 'unicode-case-folding';
import { isUuid, readScope } from './collections.js';

const modes = ['exact', 'prefix', 'contains'] as const;
type WordSearch = { key: string; mode: typeof modes[number] };

export function wordQuery(params: Record<string, unknown>) {
  const q = typeof params.q === 'string' && params.q.length <= 256 ? params.q : '';
  const key = caseFold(q.normalize('NFC').replace(/^[\s\u0085]+|[\s\u0085]+$/gu, ''));
  const mode = modes.find(value => value === params.mode) ?? 'exact';
  const invalid = (params.mode !== undefined && params.mode !== mode)
    || (params.q !== undefined ? !key || /\p{Cc}/u.test(q.replaceAll('\t', '')) : params.page !== undefined || params.mode !== undefined);
  return { type: 'word' as const, submitted: !!key, q, key, mode, modes, invalid };
}

type Result = { name: string; total: number; items: { id: string; terms: string[] }[] };

export async function searchWords(db: Pool, cid: string, search: WordSearch & { frequency: Frequency }, page: number, actor?: string) {
  if (!isUuid(cid)) return;
  const terms = actor
    ? 'SELECT t.* FROM active_terms t JOIN visible v ON v.id=t.collection_id'
    : 'SELECT * FROM public_terms';
  const literal = search.key.replace(/[!%_]/g, '!$&');
  const pattern = (search.mode === 'contains' ? '%' : '') + literal + '%';
  const predicate = search.mode === 'exact' ? 'search_key=$3' : "search_key LIKE $4 ESCAPE '!'";
  const values = [actor, cid, search.key];
  if (search.mode !== 'exact') values.push(pattern);
  const sql = `
    ${readScope(actor)}, scoped_terms AS (${terms}), spellings AS (
      SELECT entry_id, term, min(ordinal) AS ordinal,
        CASE WHEN search_key=$3 THEN 0 WHEN starts_with(search_key,$3) THEN 1 ELSE 2 END AS rank
      FROM scoped_terms WHERE collection_id=$2 AND ${predicate}
      GROUP BY entry_id, term, search_key
    ), matches AS (
      SELECT entry_id AS id, min(rank) AS rank, array_agg(term ORDER BY ordinal) AS terms
      FROM spellings GROUP BY entry_id
    )
  `;
  return searchSnapshot(db, async client => {
    if (search.frequency.level) return frequencyPage(client, sql, values, search.frequency, page, actor);
    const { rows: [result] } = await client.query<Result>(sql + `
    SELECT name, (SELECT count(*)::int FROM matches) AS total,
      ARRAY(SELECT row_to_json(item) FROM (
        SELECT id, terms FROM matches ORDER BY rank, id LIMIT ${pageSize} OFFSET $${values.length + 1}
      ) item) AS items FROM visible WHERE id=$2
    `, [...values, (page - 1) * pageSize]);
    if (result) return { ...result, hasNext: page * pageSize < result.total };
  });
}
