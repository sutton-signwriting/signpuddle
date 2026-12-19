import type { Field } from './signwriting.js';
import type { Pool, PoolClient } from 'pg';

export const pageSize = 12;

export async function searchSnapshot<T>(db: Pool, read: (client: PoolClient) => Promise<T>) {
  const client = await db.connect();
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SET LOCAL statement_timeout = '1200ms'");
    const result = await read(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

// Ranked matching Entries and the bound language preference used for their terms.
export type SearchQuery = { sql: string; values: unknown[]; languages: string };

export type Position = { field: Field; position: number };
export type SearchItem = {
  id: string;
  terms: string[];
  translation: string | null;
  sign: string | null;
  signtext: string | null;
  positions?: Position[];
};

// A second device can move a Saved hit to another page while Split is open.
export function selectedPage(source: 'matches' | 'filtered', values: unknown[], selection?: string) {
  if (!selection) return 'NULL::int AS selected_page';
  return `(SELECT ((position - 1) / ${pageSize} + 1)::int FROM (
    SELECT id, row_number() OVER (ORDER BY rank, id) AS position FROM ${source}
  ) ordered WHERE id=$${values.push(selection)}) AS selected_page`;
}

// Attach writing only to the page of authorized hits, preserving matching terms and rank.
export function searchItems(source: 'matches' | 'filtered', offset: string, languages: string) {
  const translation = `, (SELECT term FROM tagged
    WHERE entry_id=page.id AND language=ANY(${languages}::text[]) ORDER BY ordinal LIMIT 1) AS translation`;
  return `SELECT page.id, page.terms, e.sign, e.signtext${translation} FROM (
    SELECT id, terms, rank FROM ${source} ORDER BY rank, id LIMIT ${pageSize} OFFSET ${offset}
  ) page JOIN readable e ON e.id=page.id AND e.collection_id=$2 ORDER BY page.rank, page.id`;
}
