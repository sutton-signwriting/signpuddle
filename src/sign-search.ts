import type { Pool } from 'pg';
import { fswquery } from '@sutton-signwriting/core/core.js';
import { isUuid, readScope } from './collections.js';
import { canonical, inventory } from './signwriting.js';

const fills = [...'012345'];
const rotations = [...'0123456789abcdef'];
const parts = ['spatial', 'sequence', 'any'];
const flags = ['sequence', 'variants', 'locations'];
export const signParams = ['type', 'q', 'fill', 'rotation', 'part', ...flags];

type Pattern = { exact?: string; part: string; alternatives: string[]; tests: RegExp[] };

function symbolPattern(q: string, fill: string, rotation: string, part: string): Pattern | undefined {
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

export function signQuery(params: Record<string, unknown>) {
  const type = (['symbol', 'query', 'sign'] as const).find(t => t === params.type) ?? 'symbol';
  const mode = params.mode ?? 'exact';
  const sequence = params.sequence === '1';
  const variants = params.variants === '1';
  const locations = params.locations === '1';
  const q = typeof params.q === 'string' ? params.q : '';
  const fill = params.fill ?? '';
  const rotation = params.rotation ?? '';
  const part = params.part ?? 'spatial';
  const submitted = params.q !== undefined;
  const options = new URLSearchParams({ type });
  let pattern: Pattern | undefined;
  if (submitted) {
    options.set('q', q);
    if (type === 'sign') {
      if ((mode === 'exact' || mode === 'structural') &&
          flags.every(key => params[key] === undefined || params[key] === '1')) {
        options.set('mode', mode);
        for (const key of flags) if (params[key]) options.set(key, '1');
        try {
          const sign = canonical('sign', q);
          const format = (sequence ? (variants ? 'A' : 'a') : '') + (variants ? 'S' : 's') + (locations ? 'L' : '');
          pattern = mode === 'exact'
            ? { exact: sign, part: 'any', alternatives: [], tests: [] }
            : queryPattern(fswquery.fsw2query(sign, format));
        } catch (error) {
          if (!(error instanceof RangeError)) throw error;
        }
      }
    } else if (type === 'query') pattern = queryPattern(q);
    else if (typeof fill === 'string' && (!fill || fills.includes(fill)) &&
        typeof rotation === 'string' && (!rotation || rotations.includes(rotation)) &&
        typeof part === 'string' && parts.includes(part)) {
      pattern = symbolPattern(q, fill, rotation, part);
      if (fill) options.set('fill', fill);
      if (rotation) options.set('rotation', rotation);
      options.set('part', part);
    }
  }
  const allowed = type === 'sign' ? ['mode', ...flags] : type === 'symbol' ? ['fill', 'rotation', 'part'] : [];
  const invalid = params.type !== type || (submitted ? !pattern : params.page !== undefined) ||
    ['mode', ...flags, 'fill', 'rotation', 'part'].some(key =>
      params[key] !== undefined && (!submitted || !allowed.includes(key)));
  function query(page: number) {
    const values = new URLSearchParams(options);
    if (page > 1) values.set('page', String(page));
    return '?' + values;
  }
  return { type, q, key: submitted, invalid, query, pattern, mode, sequence, variants, locations, flags, fill, rotation, part, fills, rotations, parts };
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

type Position = { field: string; position: number };
type Candidate = Position & { entry_id: string; fsw: string };
const pageSize = 12;
const limit = 5000;
export class BroadSearch extends Error {}

export async function searchSigns(db: Pool, cid: string, search: ReturnType<typeof signQuery>, page: number, actor?: string) {
  if (!isUuid(cid)) return;
  const scope = actor ? 'active' : 'public';
  const client = await db.connect();
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SET LOCAL statement_timeout = '1200ms'");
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
        if (performance.now() > deadline) throw new BroadSearch();
        if (!tests.every(test => test.test(fsw))) continue;
        const positions = matches.get(entry_id) ?? [];
        positions.push({ field, position });
        matches.set(entry_id, positions);
      }
    }
    const ids = [...matches.keys()].slice((page - 1) * pageSize, page * pageSize);
    const items = ids.length ? (await client.query<{ id: string; terms: string[] }>(
      readScope(actor) + ' SELECT id, terms FROM readable WHERE collection_id=$2 AND id=ANY($3) ORDER BY id',
      [actor, cid, ids])).rows.map(row => ({ ...row, positions: matches.get(row.id) })) : [];
    await client.query('COMMIT');
    if (collection) return { ...collection, items, total: matches.size, hasNext: matches.size > page * pageSize };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
