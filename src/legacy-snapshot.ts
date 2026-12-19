import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { AdminError, metadata, policy } from './administration.js';
import { validPlace } from './policy.js';
import { validateEntry } from './publication.js';
import { termLines } from './term-lines.js';
import { fields } from './drafts.js';

export type Row = Record<string, unknown>;

export function positive(n: unknown): n is number {
  return typeof n === 'number' && Number.isInteger(n) && n > 0 && n <= 2147483647;
}

export function string(value: unknown) {
  if (typeof value !== 'string' || value.includes('\0')) throw new AdminError(422);
  return value;
}

function timestamp(value: unknown) {
  const date = string(value);
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,6})?Z$/.test(date) ||
      !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 19) !== date.slice(0, 19) ||
      date.startsWith('0000')) throw new AdminError(422);
  return date.slice(0, 19) + '.' + date.slice(20, -1).padEnd(6, '0') + 'Z';
}

export function collection(row: Row) {
  const details = metadata({ name: string(row.name), description: string(row.description), kind: string(row.kind),
    icon: string(row.icon), language: string(row.language) });
  const country = string(row.country);
  const region = row.region === null ? null : string(row.region);
  if (!validPlace(country, region)) throw new AdminError(422);
  try {
    if (typeof row.public_level !== 'number' || typeof row.registered_level !== 'number') throw new AdminError(422);
    const access = policy({ country, region: region ?? '', public_level: String(row.public_level),
      registered_level: String(row.registered_level) });
    return { ...details, ...access, review: false };
  } catch (error) {
    if (!(error instanceof AdminError)) throw error;
    return { ...details, country, region, public_level: 0, registered_level: 0, review: true };
  }
}

export function entry(row: Row, terms: Row[]) {
  if (!positive(row.sid) || terms.some((t, i) => !positive(t.ordinal) || t.ordinal === terms[i-1]?.ordinal)) {
    throw new AdminError(422);
  }
  const optional = (v: unknown) => v === null ? null : string(v);
  const values = { sign: optional(row.sign), signtext: optional(row.signtext), text: optional(row.text),
    source: optional(row.source), detail: optional(row.detail), attribution: optional(row.attribution),
    created_at: timestamp(row.created_at), updated_at: timestamp(row.updated_at) };
  if (values.sign === '' || values.signtext === '' || values.updated_at < values.created_at) throw new AdminError(422);
  const spellings = terms.map(t => string(t.term));
  const languages = terms.map(t => optional(t.language));
  const payload = fields({ ...Object.fromEntries(Object.entries(values).filter(([, v]) => v !== null)),
    terms: termLines(spellings) });
  if (validateEntry(payload).length !== spellings.length) throw new AdminError(422);
  return { ...values, spellings, languages };
}

export function openSnapshot(file: string) {
  const source = new DatabaseSync(pathToFileURL(file).href + '?immutable=1', { readOnly: true });
  source.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON');
  const tables = source.prepare('PRAGMA main.table_list').all();
  const required = ['collections', 'entries', 'terms', 'puddleuser', 'attachments', 'messages'];
  if (tables.some(t => t.name === 'entry_owners')) required.push('entry_owners');
  for (const table of required) {
    if (!tables.some(t => t.schema === 'main' && t.type === 'table' && t.name === table) ||
        source.prepare(`PRAGMA main.table_xinfo(${table})`).all().some(column => column.hidden !== 0)) {
      source.close();
      throw Error();
    }
  }
  return source;
}

// node:sqlite truncates TEXT at NUL. Read text as bytes so malformed UTF-8
// and embedded NUL never become a different identity or a valid FSW prefix.
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const integers = new Set(['sgn', 'sid', 'ordinal', 'ui', 'reviewed', 'security', 'public_level', 'registered_level']);

function read(source: DatabaseSync, table: string, columns: string, suffix = '', param?: string | number): Row[] {
  // Only fixed identifiers from the projections below enter this SQL.
  const projection = columns.split(' ').map(name => integers.has(name)
    ? `CASE WHEN typeof(${name})='integer' AND ${name} BETWEEN 0 AND 2147483647 THEN ${name} END AS ${name}`
    : `CASE WHEN typeof(${name})='text' THEN CAST(${name} AS BLOB) WHEN ${name} IS NOT NULL THEN 0 END AS ${name}`);
  const query = source.prepare(`SELECT ${projection.join(',')} FROM main.${table} ${suffix}`);
  const rows = param === undefined ? query.all() : query.all(param);
  for (const row of rows) {
    for (const [key, value] of Object.entries(row)) {
      if (!(value instanceof Uint8Array)) continue;
      try {
        const decoded = utf8.decode(value);
        row[key] = decoded.includes('\0') ? 0 : decoded;
      } catch { row[key] = 0; }
    }
  }
  return rows;
}

export function readCollection(source: DatabaseSync, sgn: number) {
  const scope = "WHERE typeof(sgn)='integer' AND sgn=?";
  const collections = read(source, 'collections',
    'sgn name description kind icon language country region public_level registered_level', scope, sgn);
  const entries = read(source, 'entries', 'sid sign signtext text source detail attribution created_at updated_at', scope, sgn);
  const terms = read(source, 'terms', 'sid ordinal term language', scope + ' ORDER BY ordinal', sgn);
  const files = read(source, 'attachments', 'sid attachment filename mime', scope + ' ORDER BY attachment COLLATE BINARY', sgn);
  const owners = hasOwners(source)
    ? read(source, 'entry_owners', 'source sid username provenance checkpoint', scope, sgn) : [];
  return { collections, entries, terms: group(terms, 'sid'), attachments: group(files, 'sid'), owners: group(owners, 'sid') };
}

export function readCatalogs(source: DatabaseSync) {
  return group(read(source, 'messages', 'ui locale key message reviewed'), 'ui');
}

export function group(rows: Row[], key: string) {
  const groups = new Map<unknown, Row[]>();
  for (const row of rows) {
    const list = groups.get(row[key]) ?? [];
    list.push(row);
    groups.set(row[key], list);
  }
  return groups;
}

// The grant projection is the only security input. Match the tag literally,
// including when the snapshot declares a case-insensitive column collation.
export function readGrants(source: DatabaseSync, selection: number | undefined) {
  const rows = read(source, 'puddleuser', 'puddle user security',
    selection ? 'WHERE puddle COLLATE BINARY=?' : '', selection ? 'sgn' + selection : undefined);
  return group(rows, 'puddle');
}

// Older six-table snapshots carry public credit only.
function hasOwners(source: DatabaseSync) {
  return source.prepare("SELECT 1 FROM main.sqlite_schema WHERE name='entry_owners'").get();
}

// Count orphan groups without retaining the entire snapshot's usernames.
export function orphanOwners(source: DatabaseSync, collections: Set<number>) {
  if (!hasOwners(source)) return 0;
  let count = 0;
  const groups = source.prepare(`SELECT scope, count(*) AS n FROM (
    SELECT DISTINCT CASE WHEN typeof(sgn)='integer' AND sgn BETWEEN 1 AND 2147483647 THEN sgn END AS scope,
      CASE WHEN typeof(sid)='integer' AND sid BETWEEN 1 AND 2147483647 THEN sid END
    FROM main.entry_owners) GROUP BY scope`);
  for (const { scope, n } of groups.iterate()) {
    if (!positive(scope) || !collections.has(scope)) count += Number(n);
  }
  return count;
}
