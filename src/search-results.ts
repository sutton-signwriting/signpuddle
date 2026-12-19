import type { PoolClient } from 'pg';
import { frequencyPage, type Frequency } from './frequency.js';
import { type SearchQuery, type SearchItem, searchItems, pageSize } from './search-db.js';
import { selectedTermKey, termPriority, topicChoices, type Sort } from './collections.js';

export type SearchOptions = { savedIds?: string[]; frequency: Frequency; topic?: string; sort: Sort; spoken?: string };

export function savedFilter(values: unknown[], ids?: string[]) {
  return ids ? `AND entry_id=ANY($${values.push(ids)}::uuid[])` : '';
}

export function searchRank(sort: Sort, languages: string, featured: string) {
  if (sort === 'featured') return featured;
  const key = selectedTermKey(termPriority(languages));
  return `row_number() OVER (ORDER BY ${key} ${sort === 'asc' ? 'ASC' : 'DESC'} NULLS LAST, e.id)`;
}

type Result = {
  name: string;
  total: number;
  items: SearchItem[];
  topics: string[];
};

// Both searches supply one ranked row per matching Entry in the same snapshot.
export async function searchResults(client: PoolClient, query: SearchQuery,
  frequency: Frequency, page: number, actor?: string) {
  if (frequency.level) return frequencyPage(client, query, frequency, page, actor);
  const { sql, values, languages } = query;
  const { rows: [result] } = await client.query<Result>(sql + `
    SELECT name, (SELECT count(*)::int FROM matches) AS total, ${topicChoices} AS topics,
      ARRAY(SELECT row_to_json(item) FROM (
        ${searchItems('matches', '$' + (values.length + 1), languages)}
      ) item) AS items FROM visible WHERE id=$2
  `, [...values, (page - 1) * pageSize]);
  if (result) return { ...result, hasNext: page * pageSize < result.total };
}
