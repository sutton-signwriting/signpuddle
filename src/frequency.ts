import type { PoolClient } from 'pg';
import { fsw } from '@sutton-signwriting/core/core.js';
import { inventory } from './signwriting.js';
import { pageSize } from './search-db.js';

const groups = fsw.group.map(start => start.toString(16)).reverse();
const hierarchy = ['group', 'base', 'fill', 'rotation'] as const;
type Level = typeof hierarchy[number] | 'symbol';
const levels = ['group', 'base', 'symbol'] as const;
export const frequencyParams = ['frequency', 'returnPage', 'focus'];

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

export function frequencyQuery(params: Record<string, unknown>, original: (page: number) => string, submitted: boolean) {
  const level = levels.find(value => value === params.frequency);
  const source = params.returnPage ?? '1';
  const focus = parseFocus(params.focus);
  const invalid = !level ? frequencyParams.some(key => params[key] !== undefined)
    : !submitted || typeof source !== 'string' || !/^[1-9]\d{0,7}$/.test(source) || (params.focus !== undefined && !focus);
  function link(view: Level, selection?: string, page = 1) {
    const values = new URLSearchParams(original(page));
    values.set('frequency', view);
    values.set('returnPage', String(level ? source : params.page ?? 1));
    if (selection) values.set('focus', selection);
    return '?' + values;
  }
  const choice = focus ? hierarchy.at(focus.path.length) : level;
  const select = (part: string, key: string) => link(level ?? 'base', part + '.' + key);
  const crumbs = focus?.path.map(step => ({ ...step, href: select(focus.part, step.key) })) ?? [];
  return {
    level, focus, choice, select, crumbs, invalid, back: original(Number(source)),
    group: link('group'), base: link('base'), symbol: link('symbol'),
    clear: level && link(level), remove: crumbs.at(-2)?.href,
    query: level ? (page: number) => link(level, focus && focus.part + '.' + focus.key, page) : original,
  };
}

export type Frequency = ReturnType<typeof frequencyQuery>;

type Counts = { part: string; code: string; occurrences: number; entries: number };
type Result = { name: string; total: number; counts: Counts[]; items?: { id: string; terms: string[] }[] };

// Descending ISWA boundaries assign each base to the first group it reaches.
const groupCode = "CASE " + groups.map(start => `WHEN base >= '${start}' THEN 'G${start}'`).join(' ') + " END";
const codes: Record<Level, string> = {
  group: groupCode, base: "'S' || base", fill: "'S' || base || fill",
  rotation: "'S' || base || fill || rotation", symbol: "'S' || base || fill || rotation",
};

// The caller supplies one row per authorized matching Entry, before pagination.
export async function frequencyPage(client: PoolClient, matches: string, values: unknown[],
  frequency: Frequency, page: number, actor?: string) {
  const { focus, choice } = frequency;
  const bind = (value: unknown) => '$' + values.push(value);
  const offset = bind((page - 1) * pageSize);
  const filter = focus ? `AND part=${bind(focus.part)} AND ${codes[focus.path.at(-1)!.level]}=${bind(focus.key)}` : '';
  // After selecting a row, the remaining choices fit in one ISWA group.
  // Pagination then applies to the matching Entries instead of the frequency table.
  const paging = `LIMIT ${pageSize} OFFSET ${offset}`;
  const { rows: [result] } = await client.query<Result>(`
    ${matches}, hits AS (
      SELECT entry_id, part, base, fill, rotation
      FROM ${actor ? 'active' : 'public'}_symbols JOIN matches ON entry_id=matches.id
      WHERE collection_id=$2 AND base <> '000' ${filter}
    ), counts AS (
      SELECT part, ${choice ? codes[choice] : 'NULL::text'} AS code, count(*) AS occurrences, count(DISTINCT entry_id) AS entries
      FROM hits WHERE ${choice ? 'true' : 'false'} GROUP BY part, code
    ), filtered AS (
      SELECT * FROM matches WHERE id IN (SELECT entry_id FROM hits)
    )
    SELECT name, (SELECT count(*)::int FROM ${focus ? 'filtered' : 'counts'}) AS total,
      ARRAY(SELECT row_to_json(item) FROM (
        SELECT * FROM counts ORDER BY occurrences DESC, code, part DESC ${focus ? '' : paging}
      ) item) AS counts
      ${focus ? `, ARRAY(SELECT row_to_json(item) FROM (
        SELECT id, terms FROM filtered ORDER BY rank, id ${paging}
      ) item) AS items` : ''}
    FROM visible WHERE id=$2`, values);
  if (!result) return;
  const counts = result.counts.map(row => ({
    ...row, href: frequency.select(row.part, row.code),
    label: choice && choiceLabel(choice, row.code),
  }));
  return { ...result, counts, hasNext: page * pageSize < result.total };
}
