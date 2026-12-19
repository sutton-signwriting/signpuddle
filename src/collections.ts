import { searchSnapshot } from './search-db.js';
import type { Pool, PoolClient } from 'pg';

const pageSize = 12;
export const sorts = ['featured', 'asc', 'desc'] as const;
export type Sort = typeof sorts[number];
export const topicLimit = 100;

export function entryTopic(value: unknown) {
  if (typeof value === 'string' && value.length <= topicLimit && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(value)) {
    return value.trim();
  }
}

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

export const uuidPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;

export function isUuid(id: string) {
  return uuidPattern.test(id);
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
  topics: string[];
  choices: Pick<Collection, 'id' | 'name' | 'kind' | 'language'>[];
};

// Both Cards and Split read Entries as e in the selected Collection ($2).
export function entryScope(actor?: string) {
  return `${readScope(actor)}, tagged AS NOT MATERIALIZED (
    SELECT * FROM ${actor ? 'active_terms' : 'public_terms'} WHERE collection_id=$2
  )`;
}

export function termLanguage(value: unknown) {
  if (typeof value !== 'string' || value.length > 100) return;
  try {
    const tag = new Intl.Locale(value);
    if (tag.baseName === tag.toString()) return tag.baseName;
  } catch {
    return;
  }
}

export function orderedTerms(source: 'tagged' | 'terms', order = 'ordinal') {
  return `ARRAY(SELECT json_build_object('term', term, 'language', language)
    FROM ${source} WHERE entry_id=e.id ORDER BY ${order})`;
}

export async function termChoices(client: PoolClient, id: string, locale: string, spoken?: string, actor?: string) {
  // Resolve imported spellings of BCP 47 tags once for both ordering and display.
  const { rows: languages } = await client.query<{ language: string }>(`
    ${entryScope(actor)}
    SELECT DISTINCT language FROM tagged WHERE language IS NOT NULL
      AND EXISTS (SELECT FROM visible WHERE id=$2) ORDER BY language
  `, [actor, id]);
  const byTag = new Map(languages.map(({ language }) => [language, termLanguage(language)]));
  const tags = new Set([...byTag.values()].filter(tag => tag !== undefined));
  const preferred = spoken ?? [locale, locale.split('-')[0]].find(tag => tags.has(tag));
  const preferredLanguages = preferred ? [...byTag.keys()].filter(key => byTag.get(key) === preferred) : [];
  return { tags, preferred, preferredLanguages };
}

export function termPriority(parameter: string) {
  return `CASE WHEN language=ANY(${parameter}::text[]) THEN 0 ELSE 1 END, ordinal`;
}

export function selectedTermKey(order: string) {
  return `(SELECT search_key FROM tagged WHERE entry_id=e.id ORDER BY ${order} LIMIT 1) COLLATE "und-x-icu"`;
}

export const topicChoices = 'ARRAY(SELECT DISTINCT topic FROM readable WHERE collection_id=$2 AND topic IS NOT NULL ORDER BY topic)';

export type EntryList = { owner: string } | { principal: string } | { entries: string[] };

export function listFilter(values: unknown[], list?: EntryList, column = 'entry_id') {
  if (!list) return '';
  if ('owner' in list) return `AND ${column} IN (
    SELECT id FROM active_entry_owners WHERE owner_id=$${values.push(list.owner)}
  )`;
  if ('entries' in list) return `AND ${column}=ANY($${values.push(list.entries)}::uuid[])`;
  return `AND ${column} IN (SELECT entry_id FROM saved_entries WHERE principal_id=$${values.push(list.principal)})`;
}

// Split and frequency can refer to Entries outside the visible page.
export async function personalSelections(db: Pool, cid: string, actor: string | undefined, list: EntryList,
  topic: string | undefined, ids: string[]) {
  const values: unknown[] = [actor, cid, ids, topic];
  const { rows } = await db.query<{ id: string }>(`${readScope(actor)}
    SELECT id FROM readable WHERE collection_id=$2 AND id=ANY($3::uuid[])
      AND ($4::text IS NULL OR topic=$4) ${listFilter(values, list, 'id')}`, values);
  return new Set(rows.map(row => row.id));
}

type CollectionPage = { entryList?: EntryList; page: number; selection?: string; topic?: string; spoken?: string; sort: Sort };

export async function findCollection(db: Pool, id: string, { page, selection, topic, spoken, sort, entryList }: CollectionPage,
  locale: string, actor?: string) {
  return searchSnapshot(db, async client => {
    if (!isUuid(id)) return { items: [], hasNext: false };
    const { tags, preferred, preferredLanguages } = await termChoices(client, id, locale, spoken, actor);
    const termOrder = termPriority('$7');
    const { sortKey, cardOrder } = sort === 'featured'
      ? { sortKey: 'e.updated_at', cardOrder: 'sort_key DESC, id DESC' }
      : {
        sortKey: selectedTermKey(termOrder),
        cardOrder: `sort_key ${sort === 'asc' ? 'ASC' : 'DESC'} NULLS LAST, id`,
      };
    const values: unknown[] = [actor, id, pageSize, (page - 1) * pageSize, selection, topic, preferredLanguages];
    const { rows } = await client.query<Detail>(`
      ${entryScope(actor)}, matches AS NOT MATERIALIZED (
        SELECT e.id, e.sign, e.signtext, ${sortKey} AS sort_key
        FROM readable e WHERE collection_id=$2 AND ($6::text IS NULL OR topic=$6)
          ${listFilter(values, entryList, 'e.id')}
      )
      SELECT c.*, (SELECT count(*)::int FROM matches) AS entry_count,
        ${topicChoices} AS topics,
        CASE WHEN $5::uuid IS NOT NULL THEN (
          SELECT ((position - 1) / $3 + 1)::int FROM (
            SELECT id, row_number() OVER (ORDER BY ${cardOrder}) AS position FROM matches
          ) ordered WHERE id=$5
        ) END AS selected_page,
        ARRAY(SELECT row_to_json(choice) FROM (
          SELECT id, name, kind, language FROM visible ORDER BY kind, language, name, id
        ) choice) AS choices,
        ARRAY(SELECT json_build_object('id', e.id, 'sign', sign, 'signtext', signtext,
          'terms', ${orderedTerms('tagged', termOrder)})
          FROM matches e ORDER BY ${cardOrder} LIMIT $3 OFFSET $4) AS entries
      FROM visible c WHERE c.id=$2
    `, values);
    return { items: rows.map(row => ({ ...row, tags, preferred })), hasNext: page * pageSize < rows[0]?.entry_count };
  });
}
