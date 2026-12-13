import type { Pool } from 'pg';
import type { wordQuery } from './browse-paths.js';
import { isUuid, readScope } from './collections.js';

const pageSize = 12;
type Result = { name: string; total: number; items: { id: string; terms: string[] }[] };

export async function searchWords(db: Pool, cid: string, search: ReturnType<typeof wordQuery>, page: number, actor?: string) {
  if (!isUuid(cid)) return;
  const terms = actor
    ? 'SELECT e.collection_id, t.* FROM readable e JOIN terms t ON t.entry_id=e.id'
    : 'SELECT * FROM public_terms';
  const literal = search.key.replace(/[!%_]/g, '!$&');
  const pattern = (search.mode === 'contains' ? '%' : '') + literal + '%';
  const predicate = search.mode === 'exact' ? 'search_key=$3' : "search_key LIKE $6 ESCAPE '!'";
  const values = [actor, cid, search.key, pageSize, (page - 1) * pageSize];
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
    SELECT name, (SELECT count(*)::int FROM matches) AS total,
      ARRAY(SELECT row_to_json(item) FROM (
        SELECT id, terms FROM matches ORDER BY rank, id LIMIT $4 OFFSET $5
      ) item) AS items FROM visible WHERE id=$2
  `;
  const client = await db.connect();
  try {
    await client.query("BEGIN READ ONLY; SET LOCAL statement_timeout = '1200ms'");
    const { rows: [result] } = await client.query<Result>(sql, values);
    await client.query('COMMIT');
    if (result) return { ...result, hasNext: page * pageSize < result.total };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
