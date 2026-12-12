import type { Pool } from 'pg';

const pageSize = 12;
export const fields = ['country', 'region', 'language', 'kind'] as const;
export type Field = typeof fields[number];
export type Filters = Partial<Record<Field, string>>;

export async function listCollections(db: Pool, filters: Filters, page: number) {
  const { rows: [result] } = await db.query(`
    WITH matches AS (
      SELECT * FROM public_collections
      WHERE ($1::text IS NULL OR country = $1)
        AND ($2::text IS NULL OR region = $2)
        AND ($3::text IS NULL OR language = $3)
        AND ($4::text IS NULL OR kind = $4)
    )
    SELECT (SELECT count(*)::integer FROM matches) AS total,
      ARRAY(SELECT row_to_json(item) FROM (
        SELECT * FROM matches ORDER BY name, id LIMIT $5 OFFSET $6
      ) item) AS items,
      ARRAY(SELECT DISTINCT country FROM public_collections ORDER BY country) AS country,
      ARRAY(SELECT DISTINCT region FROM public_collections WHERE region IS NOT NULL ORDER BY region) AS region,
      ARRAY(SELECT DISTINCT language FROM public_collections ORDER BY language) AS language,
      ARRAY(SELECT DISTINCT kind FROM public_collections ORDER BY kind) AS kind
  `, [filters.country, filters.region, filters.language, filters.kind, pageSize, (page - 1) * pageSize]);
  return { ...result, hasNext: page * pageSize < result.total };
}

export async function findCollection(db: Pool, id: string) {
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id)) return [];
  return (await db.query('SELECT * FROM public_collections WHERE id = $1', [id])).rows;
}
