import { searchRank, searchResults, type SearchOptions } from './search-results.js';
import { type Position, searchSnapshot } from './search-db.js';
import type { Pool } from 'pg';
import { fswquery } from '@sutton-signwriting/core/core.js';
import { entryScope, isUuid, readScope, termChoices, termPriority } from './collections.js';
import { canonical, inventory } from './signwriting.js';

const fills = [...'012345'];
const rotations = [...'0123456789abcdef'];
const parts = ['spatial', 'sequence', 'any'];
const flags = ['sequence', 'variants', 'locations'];
const optionNames: Record<'sign' | 'symbol' | 'query', string[]> = {
  sign: ['mode', ...flags], symbol: ['fill', 'rotation', 'part'], query: [],
};
export const signParams = ['type', 'q', ...Object.values(optionNames).flat()];

type Pattern = { exact?: string; part: string; alternatives: string[]; tests: RegExp[] };

const variants = new Set<string>();
for (const { symkey } of inventory) {
  const base = symkey.slice(0, 4);
  for (const fill of [symkey[4], 'u']) {
    for (const rotation of [symkey[5], 'u']) variants.add(base + fill + rotation);
  }
}

function validItem(item: string) {
  if (!item.startsWith('R')) return item === 'S00000' || variants.has(item);
  const start = item.slice(1, 4);
  const end = item.slice(5);
  return start <= end && variants.has('S' + start + 'uu') && variants.has('S' + end + 'uu');
}

function symbolPattern(q: string, { fill = '', rotation = '', part = 'spatial' }: Record<string, unknown>): Pattern | undefined {
  if (typeof fill !== 'string' || (fill && !fills.includes(fill)) ||
      typeof rotation !== 'string' || (rotation && !rotations.includes(rotation)) ||
      typeof part !== 'string' || !parts.includes(part)) return;
  const base = q.replace(/^S/, '');
  const item = 'S' + base + (fill || 'u') + (rotation || 'u');
  if (!variants.has(item)) return;
  return { part, alternatives: [item], tests: [] };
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
  if (items.length > 16 || !items.every(validItem)) return;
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
  const invalid = params.type !== type || (submitted ? !pattern : params.page !== undefined);
  return {
    type, q, submitted, invalid, allowed, pattern, flags, fills, rotations, parts,
    mode: params.mode ?? 'exact', sequence: !!params.sequence, variants: !!params.variants, locations: !!params.locations,
    fill: params.fill ?? '', rotation: params.rotation ?? '', part: params.part ?? 'spatial',
  };
}

function candidates(pattern: Pattern, values: unknown[]) {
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

type Candidate = Position & { entry_id: string; fsw: string };
const limit = 5000;
export class BroadSearch extends Error {}

export async function searchSigns(db: Pool, cid: string, search: ReturnType<typeof signQuery> & SearchOptions, page: number, locale: string, actor?: string) {
  if (!isUuid(cid)) return;
  const scope = actor ? 'active' : 'public';
  return searchSnapshot(db, async client => {
    const { rows: [collection] } = await client.query<{ name: string }>(
      readScope(actor) + ' SELECT name FROM visible WHERE id=$2', [actor, cid]);
    if (!collection) return;
    const matches = new Map<string, Position[]>();
    if (search.pattern) {
      const values: unknown[] = [cid];
      const { tests } = search.pattern;
      const predicate = search.pattern.exact
        ? 'fsw=$' + values.push(search.pattern.exact)
        : `EXISTS (
          SELECT FROM ${scope}_symbols o
          WHERE (o.entry_id,o.field,o.position)=(s.entry_id,s.field,s.position)
            AND ${candidates(search.pattern, values)}
        )`;
      const saved = search.savedIds ? `AND entry_id=ANY($${values.push(search.savedIds)}::uuid[])` : '';
      const topic = search.topic ? `AND entry_id IN (
        SELECT id FROM ${scope}_entries WHERE collection_id=$1 AND topic=$${values.push(search.topic)}
      )` : '';
      const { rows } = await client.query<Candidate>(`
        SELECT entry_id, field, position, fsw FROM ${scope}_signs s
        WHERE collection_id=$1 ${topic} ${saved} AND ${predicate}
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
    const { tags, preferred, preferredLanguages } = await termChoices(client, cid, locale, search.spoken, actor);
    const languages = '$4';
    const rank = searchRank(search.sort, languages, '0');
    const sql = `${entryScope(actor)}, matches AS (
      SELECT e.id, ARRAY(SELECT term FROM tagged WHERE entry_id=e.id
        ORDER BY ${termPriority(languages)}) AS terms, ${rank} AS rank
      FROM readable e WHERE collection_id=$2 AND e.id=ANY($3)
    )`;
    const values = [actor, cid, [...matches.keys()], preferredLanguages];
    const result = await searchResults(client, { sql, values, languages }, search.frequency, page, actor);
    if (!result) return;
    for (const item of result.items ?? []) item.positions ??= matches.get(item.id);
    return { ...result, tags, preferred };
  });
}
