import { isUuid } from './collections.js';
import { limits } from './drafts.js';
import { validTerms } from './term-lines.js';
import parser from 'stream-json/parser.js';
import Assembler from 'stream-json/assembler.js';
import { canonical } from './signwriting.js';
import { pipeline } from 'node:stream';
import { parse } from 'csv-parse';

const maxRecord = 128 * 1024;
const columns = ['version', 'encoding', 'id', 'legacy_sid', 'sign', 'signtext', 'terms', 'text', 'source', 'detail',
  'attribution', 'created_at', 'updated_at', 'media'] as const;
const entryFields = new Set<string>(columns.slice(2));
const formula = /^[=+\-@'\t\r\n]/;
export const csvHeader = columns.join(',') + '\r\n';

export function csvRow(entry: Partial<Record<typeof columns[number], unknown>>) {
  const row = { ...entry, version: 1, encoding: 'FSW' };
  return columns.map(key => {
    const value = row[key];
    const cell = key === 'terms' || key === 'media' ? JSON.stringify(value ?? [])
      : value instanceof Date ? value.toISOString() : String(value ?? '');
    return '"' + (formula.test(cell) ? "'" : '') + cell.replaceAll('"', '""') + '"';
  }).join(',') + '\r\n';
}

type Input = AsyncIterable<Buffer> | Iterable<Buffer>;
export type Options = { format: 'csv' | 'json'; encoding: 'FSW' | 'SWU'; mode: 'create' | 'update' };

class InputUnavailable extends Error {}

async function* readInput(input: Input) {
  try { yield* input; }
  catch (error) {
    if (error instanceof RowError) throw error;
    throw new InputUnavailable('Could not read import', { cause: error });
  }
}

async function* utf8(input: Input) {
  const decoder = new TextDecoder('utf8', { fatal: true });
  for await (const data of readInput(input)) yield decoder.decode(data, { stream: true });
  yield decoder.decode();
}

export class RowError extends Error {
  constructor(readonly row: number, readonly field: string) { super('Invalid import'); }
}

type RecordData = Record<string, unknown>;
function object(value: unknown): value is RecordData {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

async function* jsonRecords(input: Input, encoding: string, target?: string) {
  const tokens = parser.asStream({ streamValues: false, maxDepth: 8, maxPackedLength: maxRecord });
  const document = new Assembler();
  let size = 0, row = 0;
  pipeline(utf8(input), tokens, () => {});
  for await (const token of tokens) {
    // Bound the partial object too, before materializing a complete Entry.
    size += 1 + (typeof token.value === 'string' ? Buffer.byteLength(token.value) : 0);
    if (size > maxRecord || (token.name === 'keyValue' && Object.hasOwn(document.current!, token.value))) {
      if (document.path[0] === 'entries') throw new RowError(row + 1, 'entry');
      throw new RowError(0, 'json');
    }
    document.consume(token);
    // Pop complete Entries as they arrive. Metadata may follow the array.
    if (document.depth === 2 && document.path[0] === 'entries' && Array.isArray(document.current)) {
      size = 0;
      if (!document.current.length) continue;
      const value = document.current.pop();
      if (Buffer.byteLength(JSON.stringify(value)) > maxRecord) throw new RowError(row + 1, 'entry');
      row++;
      yield value;
    }
  }
  const header = document.current;
  if (!object(header) || header.version !== 1) throw new RowError(0, 'version');
  if (header.encoding !== encoding) throw new RowError(0, 'encoding');
  if (Object.keys(header).some(key => !['version', 'encoding', 'collection', 'entries'].includes(key))) {
    throw new RowError(0, 'json');
  }
  // A source label is informational. A supplied UUID must agree with the route.
  const source = header.collection;
  if (typeof source !== 'string' || !source.trim() ||
      (target && isUuid(source.trim()) && source.trim().toLowerCase() !== target)) throw new RowError(0, 'collection');
  if (!Array.isArray(header.entries)) throw new RowError(0, 'entries');
}

async function* csvRecords(input: Input, encoding: string) {
  const csv = parse({
    max_record_size: maxRecord, raw: true,
    columns: header => {
      if (header.length !== columns.length || columns.some((key, i) => key !== header[i])) throw new RowError(0, 'header');
      return header;
    },
    cast(value, context) {
      if (context.index >= columns.length) throw Error();
      return value.startsWith("'") && formula.test(value.slice(1)) ? value.slice(1) : value;
    },
  });
  let n = 0;
  pipeline(utf8(input), csv, () => {});
  for await (const { record: row, raw } of csv) {
    n++;
    if (Buffer.byteLength(raw.replace(/[\r\n]+$/, '')) > maxRecord) throw new RowError(n, 'entry');
    if (row.version !== '1') throw new RowError(n, 'version');
    if (row.encoding !== encoding) throw new RowError(n, 'encoding');
    for (const field of ['terms', 'media']) {
      try { row[field] = JSON.parse(row[field]); }
      catch { throw new RowError(n, field); }
    }
    yield row;
  }
}

function validString(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length <= max && !/[\0\p{Cs}]/u.test(value);
}

function entry(row: unknown, n: number, options: Options, seen: Set<string>) {
  if (!object(row) || (options.format === 'json' && Object.keys(row).some(key => !entryFields.has(key)))) {
    throw new RowError(n, 'entry');
  }
  const scalar = (key: keyof typeof limits) => {
    const value = row[key] ?? '';
    if (!validString(value, limits[key])) throw new RowError(n, key);
    return value;
  };
  const convert = (key: 'sign' | 'signtext') => {
    const value = scalar(key);
    if (!value) return '';
    try { return canonical(key, value, options.encoding); }
    catch { throw new RowError(n, key); }
  };
  const sign = convert('sign'), signtext = convert('signtext');
  if (!sign && !signtext) throw new RowError(n, 'sign');
  const { terms, legacy_sid, media = [] } = row;
  if (!validTerms(terms, limits.terms)) throw new RowError(n, 'terms');
  if (!Array.isArray(media) || media.length > 100 || !media.every(object)) throw new RowError(n, 'media');
  if (legacy_sid != null && legacy_sid !== '' &&
      (!(options.format === 'csv' ? typeof legacy_sid === 'string' : typeof legacy_sid === 'number') ||
       !/^[1-9]\d{0,9}$/.test(String(legacy_sid)) || Number(legacy_sid) > 2147483647)) throw new RowError(n, 'legacy_sid');
  for (const field of ['created_at', 'updated_at']) {
    const time = row[field];
    if (time != null && time !== '' && (!validString(time, 30) ||
        !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/.test(time) || !Number.isFinite(Date.parse(time)) ||
        new Date(time).toISOString().slice(0, 19) !== time.slice(0, 19))) throw new RowError(n, field);
  }
  const id = row.id ?? '';
  if (typeof id !== 'string' || (id && !isUuid(id))) throw new RowError(n, 'id');
  const update = options.mode === 'update';
  if (update && (!id || seen.has(id.toLowerCase()))) throw new RowError(n, 'id');
  if (update) seen.add(id.toLowerCase());
  return { ...(update && { id: id.toLowerCase() }), sign, signtext, terms,
    text: scalar('text'), source: scalar('source'), detail: scalar('detail'), attribution: scalar('attribution') };
}

export type ImportEntry = ReturnType<typeof entry>;

export async function* interchange(input: Input, options: Options, target?: string) {
  let n = 0;
  try {
    const records = options.format === 'csv' ? csvRecords(input, options.encoding) : jsonRecords(input, options.encoding, target);
    const seen = new Set<string>();
    for await (const row of records) {
      if (++n > 50000) throw new RowError(n, 'entries');
      yield entry(row, n, options, seen);
    }
    if (!n) throw new RowError(0, 'entries');
  } catch (error) {
    if (error instanceof RowError || error instanceof InputUnavailable) throw error;
    throw new RowError(n + 1, options.format);
  }
}
