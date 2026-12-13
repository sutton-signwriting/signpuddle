import { frequencyPage, type Frequency } from './frequency.js';
import { pageSize, searchSnapshot } from './search-db.js';
import type { Pool } from 'pg';
import { fswquery } from '@sutton-signwriting/core/core.js';
import { isUuid, readScope } from './collections.js';
import { canonical, inventory, type Field } from './signwriting.js';

const fills = [...'012345'];
const rotations = [...'0123456789abcdef'];
const parts = ['spatial', 'sequence', 'any'];
const flags = ['sequence', 'variants', 'locations'];
const optionNames: Record<'sign' | 'symbol' | 'query', string[]> = {
  sign: ['mode', ...flags], symbol: ['fill', 'rotation', 'part'], query: [],
};
export const signParams = ['type', 'q', ...Object.values(optionNames).flat()];

type Pattern = { exact?: string; part: string; alternatives: string[]; tests: RegExp[] };

function symbolPattern(q: string, { fill = '', rotation = '', part = 'spatial' }: Record<string, unknown>): Pattern | undefined {
  if (typeof fill !== 'string' || (fill && !fills.includes(fill)) ||
      typeof rotation !== 'string' || (rotation && !rotations.includes(rotation)) ||
      typeof part !== 'string' || !parts.includes(part)) return;
  const base = q.replace(/^S/, '');
  if (!/^[123][0-9a-f]{2}$/.test(base) || !inventory.some(({ symkey }) =>
    symkey.startsWith('S' + base) && (!fill || symkey[4] === fill) && (!rotation || symkey[5] === rotation))) return;
  return { part, alternatives: ['S' + base + (fill || 'u') + (rotation || 'u')], tests: [] };
}

const complete = new RegExp('^' + fswquery.re.full + '$');
function queryPattern(q: string): Pattern | undefined {
  // Core parses a prefix, so require a full grammar match before compiling anything.
  if (q.length > 256 || !complete.test(q)) return;
  const parsed = fswquery.parse(q);
  if (!parsed.prefix && !parsed.signbox?.length) return;
  const variance = parsed.variance ?? 20;
  if (variance > 250 || q.slice(q.indexOf('T') + 1).includes('S00000') ||
      parsed.signbox?.some(item => item.coord?.some(n => n < 250 || n > 749))) return;
  const items = q.match(new RegExp(fswquery.re.item, 'g')) ?? [];
  if (items.length > 16 || items.some(item => item.startsWith('R') && item.slice(1, 4) > item.slice(5))) return;
  // Every match must contain the first list in this part. Keep alternatives together.
  const part = parsed.signbox?.length ? 'spatial' : 'sequence';
  const section = part === 'spatial' ? q.slice(q.indexOf('T') + 1) : q;
  const first = section.match(new RegExp(fswquery.re.list))?.[0];
  return { part, alternatives: first?.split('o') ?? [], tests: fswquery.regex(q).map(source => new RegExp(source)) };
}

function signPattern(q: string, params: Record<string, unknown>): Pattern | undefined {
  const mode = params.mode ?? 'exact';
  if ((mode !== 'exact' && mode !== 'structural') ||
      flags.some(key => params[key] !== undefined && params[key] !== '1')) return;
  let sign;
  try {
    sign = canonical('sign', q);
  } catch (error) {
    if (error instanceof RangeError) return;
    throw error;
  }
  if (mode === 'exact') return { exact: sign, part: 'any', alternatives: [], tests: [] };
  const sequence = params.sequence ? (params.variants ? 'A' : 'a') : '';
  const spatial = (params.variants ? 'S' : 's') + (params.locations ? 'L' : '');
  // Core 2.0.1 wildcards the null sequence marker, which has no variants.
  return queryPattern(fswquery.fsw2query(sign, sequence + spatial).replaceAll('S000uu', 'S00000'));
}

const parsers = { symbol: symbolPattern, query: queryPattern, sign: signPattern };

export function signQuery(params: Record<string, unknown>) {
  const type = (['symbol', 'query', 'sign'] as const).find(t => t === params.type) ?? 'symbol';
  const q = typeof params.q === 'string' ? params.q : '';
  const submitted = params.q !== undefined;
  const pattern = submitted ? parsers[type](q, params) : undefined;
  const allowed = submitted ? ['type', 'q', ...optionNames[type]] : ['type'];
  const invalid = params.type !== type || (submitted ? !pattern : params.page !== undefined) ||
    signParams.some(key => params[key] !== undefined && !allowed.includes(key));
  function query(page: number) {
    const values = new URLSearchParams();
    for (const key of allowed) if (typeof params[key] === 'string') values.set(key, params[key]);
    if (page > 1) values.set('page', String(page));
    return '?' + values;
  }
  return {
    type, q, submitted, invalid, query, pattern, flags, fills, rotations, parts,
    mode: params.mode ?? 'exact', sequence: !!params.sequence, variants: !!params.variants, locations: !!params.locations,
    fill: params.fill ?? '', rotation: params.rotation ?? '', part: params.part ?? 'spatial',
  };
}

function candidates(pattern: Pattern, values: string[]) {
  const bind = (value: string) => '$' + values.push(value);
  const choices = pattern.alternatives.map(item => {
    const base = bind(item.slice(1, 4));
    if (item.startsWith('R')) return `base BETWEEN ${base} AND ${bind(item.slice(5))}`;
    let predicate = 'base=' + base;
    if (item[4] !== 'u') predicate += ' AND fill=' + bind(item[4]);
    if (item[5] !== 'u') predicate += ' AND rotation=' + bind(item[5]);
    return predicate;
  });
  const part = pattern.part === 'any' ? 'true' : 'part=' + bind(pattern.part);
  return part + (choices.length ? ' AND (' + choices.join(' OR ') + ')' : '');
}

type Position = { field: Field; position: number };
type Candidate = Position & { entry_id: string; fsw: string };
const limit = 5000;
export class BroadSearch extends Error {}

export async function searchSigns(db: Pool, cid: string, search: ReturnType<typeof signQuery> & { frequency: Frequency }, page: number, actor?: string) {
  if (!isUuid(cid)) return;
  const scope = actor ? 'active' : 'public';
  return searchSnapshot(db, async client => {
    const { rows: [collection] } = await client.query<{ name: string }>(
      readScope(actor) + ' SELECT name FROM visible WHERE id=$2', [actor, cid]);
    const matches = new Map<string, Position[]>();
    if (collection && search.pattern) {
      const values = [cid];
      const { tests } = search.pattern;
      const predicate = search.pattern.exact
        ? 'fsw=$' + values.push(search.pattern.exact)
        : `EXISTS (
          SELECT FROM ${scope}_symbols o
          WHERE (o.entry_id,o.field,o.position)=(s.entry_id,s.field,s.position)
            AND ${candidates(search.pattern, values)}
        )`;
      const { rows } = await client.query<Candidate>(`
        SELECT entry_id, field, position, fsw FROM ${scope}_signs s
        WHERE collection_id=$1 AND ${predicate}
        ORDER BY entry_id, field, position LIMIT ${limit + 1}`, values);
      if (rows.length > limit) throw new BroadSearch();
      const deadline = performance.now() + 150;
      for (const { entry_id, field, position, fsw } of rows) {
        const matchesPattern = tests.every(test => test.test(fsw));
        if (performance.now() > deadline) throw new BroadSearch();
        if (!matchesPattern) continue;
        const positions = matches.get(entry_id) ?? [];
        positions.push({ field, position });
        matches.set(entry_id, positions);
      }
    }
    const withPositions = (row: { id: string; terms: string[] }) => ({ ...row, positions: matches.get(row.id) });
    if (collection && search.frequency.level) {
      const result = await frequencyPage(client, readScope(actor) + `, matches AS (
        SELECT id, terms, 0 AS rank FROM readable WHERE collection_id=$2 AND id=ANY($3)
      )`, [actor, cid, [...matches.keys()]], search.frequency, page, actor);
      if (result?.items) return { ...result, items: result.items.map(withPositions) };
      return result;
    }
    const ids = [...matches.keys()].slice((page - 1) * pageSize, page * pageSize);
    const items = ids.length ? (await client.query<{ id: string; terms: string[] }>(
      readScope(actor) + ' SELECT id, terms FROM readable WHERE collection_id=$2 AND id=ANY($3) ORDER BY id',
      [actor, cid, ids])).rows.map(withPositions) : [];
    if (collection) return { ...collection, items, total: matches.size, hasNext: matches.size > page * pageSize };
  });
}
