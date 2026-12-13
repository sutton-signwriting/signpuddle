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
  for (const table of ['collections', 'entries', 'terms', 'puddleuser', 'attachments', 'messages']) {
    if (!source.prepare("SELECT 1 FROM pragma_table_list WHERE schema='main' AND type='table' AND name=?").get(table) ||
        source.prepare('SELECT 1 FROM pragma_table_xinfo(?) WHERE hidden<>0').get(table)) {
      source.close();
      throw Error();
    }
  }
  return source;
}

export function readCollection(source: DatabaseSync, sgn: number) {
  const rows = (sql: string): Row[] => source.prepare(sql + ' WHERE sgn=?').all(sgn);
  const collections = rows('SELECT sgn,name,description,kind,icon,language,country,region,public_level,registered_level FROM collections');
  const entries = rows('SELECT sid,sign,signtext,text,source,detail,attribution,created_at,updated_at FROM entries');
  const terms = source.prepare('SELECT sid,ordinal,term,language FROM terms WHERE sgn=? ORDER BY ordinal').all(sgn);
  const files = source.prepare('SELECT sid,attachment,filename,mime FROM attachments WHERE sgn=? ORDER BY attachment COLLATE BINARY').all(sgn);
  return { collections, entries, terms: group(terms, 'sid'), attachments: group(files, 'sid') };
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
  const query = source.prepare(`SELECT puddle,user,security,typeof(security) AS kind,
    hex(user) AS bytes FROM puddleuser ${selection ? 'WHERE puddle COLLATE BINARY=?' : ''}`);
  return group(selection ? query.all('sgn' + selection) : query.all(), 'puddle');
}
