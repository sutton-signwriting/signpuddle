import type { Pool } from 'pg';

const pageSize = 12;
export const fields = ['country', 'region', 'language', 'kind'] as const;
export type Field = typeof fields[number];
export type Filters = Partial<Record<Field, string>>;

type Collection = {
  level: number;
  id: string;
  name: string;
  description: string;
  icon: string;
  kind: 'dictionary' | 'literature' | 'encyclopedia';
  language: string;
  country: string;
  region: string | null;
  region_name: string | null;
};
type Listing = Record<Exclude<Field, 'region'>, string[]> & {
  region: { value: string; label: string }[];
  total: number;
  items: Collection[];
};

// The anonymous deployment retains only SELECT on the public views.
// Signed-in reads join the current local policy in the same snapshot as the content.
export function readScope(actor?: string) {
  if (!actor) return `WITH visible AS (SELECT *, 1 AS level FROM public_collections WHERE $1::uuid IS NULL),
    readable AS NOT MATERIALIZED (SELECT * FROM public_entries)`;
  return `WITH visible AS (
    SELECT c.id, c.name, c.description, c.kind, c.icon, c.language, c.country, c.region, s.name AS region_name, a.level
    FROM collection_access($1) a JOIN collections c USING (id)
    LEFT JOIN subdivisions s ON (s.country, s.code)=(c.country, c.region) WHERE a.level >= 1
  ), readable AS NOT MATERIALIZED (
    SELECT e.* FROM active_entries e JOIN visible v ON v.id=e.collection_id
  )`;
}

export async function listCollections(db: Pool, filters: Filters, page: number, actor?: string) {
  const { rows: [result] } = await db.query<Listing>(`
    ${readScope(actor)}, matches AS (
      SELECT * FROM visible
      WHERE ($2::text IS NULL OR country = $2)
        AND ($3::text IS NULL OR region = $3)
        AND ($4::text IS NULL OR language = $4)
        AND ($5::text IS NULL OR kind = $5)
    )
    SELECT (SELECT count(*)::integer FROM matches) AS total,
      ARRAY(SELECT row_to_json(item) FROM (
        SELECT *, (SELECT count(*) FROM readable e WHERE e.collection_id=matches.id) AS entry_count FROM matches ORDER BY name, id LIMIT $6 OFFSET $7
      ) item) AS items,
      ARRAY(SELECT DISTINCT country FROM visible ORDER BY country) AS country,
      ARRAY(SELECT row_to_json(option) FROM (
        SELECT DISTINCT region AS value, region_name || ' (' || region || ')' AS label
        FROM visible WHERE region IS NOT NULL ORDER BY label
      ) option) AS region,
      ARRAY(SELECT DISTINCT language FROM visible ORDER BY language) AS language,
      ARRAY(SELECT DISTINCT kind FROM visible ORDER BY kind) AS kind
  `, [actor, filters.country, filters.region, filters.language, filters.kind, pageSize, (page - 1) * pageSize]);
  return { ...result, hasNext: page * pageSize < result.total };
}

export function isUuid(id: string) {
  return /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id);
}

export async function collectionInfo(db: Pool, id: string, actor?: string) {
  if (!isUuid(id)) return;
  return (await db.query<Collection>(`${readScope(actor)} SELECT * FROM visible WHERE id=$2`, [actor, id])).rows[0];
}

type Card = {
  id: string;
  sign: string | null;
  signtext: string | null;
  terms: { term: string; language: string | null }[];
};
type Detail = Collection & {
  entry_count: number;
  selected_page: number | null;
  entries: Card[];
  languages: string[];
  choices: Pick<Collection, 'id' | 'name' | 'kind' | 'language'>[];
};

// Both Cards and Split read Entries as e in the selected Collection ($2).
export function entryScope(actor?: string) {
  return `${readScope(actor)}, tagged AS NOT MATERIALIZED (
    SELECT * FROM ${actor ? 'active_terms' : 'public_terms'} WHERE collection_id=$2
  )`;
}

export const orderedTerms = `ARRAY(SELECT json_build_object('term', term, 'language', language)
  FROM tagged WHERE entry_id=e.id ORDER BY ordinal)`;

export async function findCollection(db: Pool, id: string, page: number, actor?: string, selected?: string) {
  if (!isUuid(id)) return { items: [], hasNext: false };
  const cardOrder = 'updated_at DESC, id DESC';
  const { rows } = await db.query<Detail>(`
    ${entryScope(actor)}
    SELECT c.*, (SELECT count(*)::int FROM readable WHERE collection_id=c.id) AS entry_count,
      CASE WHEN $5::uuid IS NOT NULL THEN (
        SELECT ((position - 1) / $3 + 1)::int FROM (
          SELECT id, row_number() OVER (ORDER BY ${cardOrder}) AS position
          FROM readable WHERE collection_id=c.id
        ) ordered WHERE id=$5
      ) END AS selected_page,
      ARRAY(SELECT DISTINCT language FROM tagged WHERE language IS NOT NULL ORDER BY language) AS languages,
      ARRAY(SELECT row_to_json(choice) FROM (
        SELECT id, name, kind, language FROM visible ORDER BY kind, language, name, id
      ) choice) AS choices,
      ARRAY(SELECT json_build_object('id', e.id, 'sign', sign, 'signtext', signtext,
        'terms', ${orderedTerms})
        FROM readable e WHERE collection_id=c.id ORDER BY ${cardOrder} LIMIT $3 OFFSET $4) AS entries
    FROM visible c WHERE c.id=$2
  `, [actor, id, pageSize, (page - 1) * pageSize, selected]);
  return { items: rows, hasNext: page * pageSize < rows[0]?.entry_count };
}
