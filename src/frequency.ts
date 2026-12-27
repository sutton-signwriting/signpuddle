import type { PoolClient } from 'pg';
import { fsw } from '@sutton-signwriting/core/core.js';
import { inventory } from './signwriting.js';
import { type SearchQuery, type SearchItem, searchItems, selectedPage, pageSize } from './search-db.js';

const groups = fsw.group.map(start => start.toString(16)).reverse();
const hierarchy = ['group', 'base', 'fill', 'rotation'] as const;
type Level = typeof hierarchy[number] | 'symbol';
const levels = ['group', 'base', 'symbol'] as const;
export const frequencyParams = ['frequency', 'returnPage', 'returnSelected', 'returnHit', 'focus'];

// A focus is one occurrence constraint, e.g. spatial.G100 or sequence.S10011.
function parseFocus(value: unknown) {
  if (typeof value !== 'string') return;
  const match = /^(spatial|sequence)\.(G[0-9a-f]{3}|S[0-9a-f]{3,5})$/.exec(value);
  if (!match) return;
  const [, part, key] = match;
  const group = groups.find(start => start <= key.slice(1, 4));
  if (!group || (key.startsWith('G') ? key !== 'G' + group : !inventory.some(s => s.symkey.startsWith(key)))) return;
  const keys = ['G' + group];
  if (key.startsWith('S')) {
    for (let length = 4; length <= key.length; length++) keys.push(key.slice(0, length));
  }
  const path = keys.map((key, index) => ({
    level: hierarchy[index], key, label: choiceLabel(hierarchy[index], key),
  }));
  return { part, key, path };
}

function choiceLabel(level: Level, code: string) {
  return level === 'fill' || level === 'rotation' ? code.slice(-1) : code;
}

export function frequencyQuery(params: Record<string, unknown>, submitted: boolean) {
  const level = levels.find(value => value === params.frequency);
  const returnPage = params.returnPage ?? '1';
  const focus = parseFocus(params.focus);
  const invalid = !level ? frequencyParams.some(key => params[key] !== undefined)
    : !submitted || typeof returnPage !== 'string' || !/^[1-9]\d{0,7}$/.test(returnPage) || (params.focus !== undefined && !focus);
  const choice = focus ? hierarchy.at(focus.path.length) : level;
  return { level, focus, choice, invalid, returnPage: Number(returnPage) };
}

export type Frequency = ReturnType<typeof frequencyQuery>;

type Counts = { part: string; code: string; occurrences: number; entries: number };
type Result = { name: string; language: string; selected_page: number | null; total: number; counts: Counts[]; items?: SearchItem[] };

// Descending ISWA boundaries assign each base to the first group it reaches.
const groupCode = "CASE " + groups.map(start => `WHEN base >= '${start}' THEN 'G${start}'`).join(' ') + " END";
const codes: Record<Level, string> = {
  group: groupCode, base: "'S' || base", fill: "'S' || base || fill",
  rotation: "'S' || base || fill || rotation", symbol: "'S' || base || fill || rotation",
};

// The caller supplies one row per authorized matching Entry, before pagination.
export async function frequencyPage(client: PoolClient, query: SearchQuery,
  frequency: Frequency, page: number, actor?: string, selection?: string) {
  const { sql, languages } = query;
  const values = [...query.values];
  const { focus, choice } = frequency;
  const bind = (value: unknown) => '$' + values.push(value);
  const offset = bind((page - 1) * pageSize);
  const filter = focus ? `AND part=${bind(focus.part)} AND ${codes[focus.path.at(-1)!.level]}=${bind(focus.key)}` : '';
  // After selecting a row, the remaining choices fit in one ISWA group.
  // Pagination then applies to the matching Entries instead of the frequency table.
  const paging = `LIMIT ${pageSize} OFFSET ${offset}`;
  const { rows: [result] } = await client.query<Result>(`
    ${sql}, hits AS (
      SELECT entry_id, field, position, part, base, fill, rotation
      FROM ${actor ? 'active' : 'public'}_symbols JOIN matches ON entry_id=matches.id
      WHERE collection_id=$2 AND base <> '000' ${filter}
    ), counts AS (
      SELECT part, ${choice ? codes[choice] : 'NULL::text'} AS code, count(*) AS occurrences, count(DISTINCT entry_id) AS entries
      FROM hits WHERE ${choice ? 'true' : 'false'} GROUP BY part, code
    ), filtered AS (
      SELECT * FROM matches WHERE id IN (SELECT entry_id FROM hits)
    )
    SELECT name, language, ${selectedPage('filtered', values, selection)}, (SELECT count(*)::int FROM ${focus ? 'filtered' : 'counts'}) AS total,
      ARRAY(SELECT row_to_json(item) FROM (
        SELECT * FROM counts ORDER BY occurrences DESC, code, part DESC ${focus ? '' : paging}
      ) item) AS counts
      ${focus ? `, ARRAY(SELECT row_to_json(item) FROM (
        SELECT page.*, ARRAY(
          SELECT row_to_json(location) FROM (
            SELECT DISTINCT field, position FROM hits WHERE entry_id=page.id ORDER BY field, position
          ) location
        ) AS positions
        FROM (${searchItems('filtered', offset, languages)}) page
      ) item) AS items` : ''}
    FROM visible WHERE id=$2`, values);
  if (!result) return;
  const counts = result.counts.map(row => ({
    ...row,
    label: choice && choiceLabel(choice, row.code),
  }));
  return { ...result, counts, hasNext: page * pageSize < result.total };
}
