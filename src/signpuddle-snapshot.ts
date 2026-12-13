#!/usr/bin/env node
import { copyFile, lstat, mkdir, mkdtemp, readdir, realpath, rename, rm } from 'node:fs/promises';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { locales, messages } from './catalogs/v1/index.js';
import { collection, entry, readGrants } from './legacy-snapshot.js';
import { formats } from './media-storage.js';
import { validPlace } from './policy.js';
import { canonical } from './signwriting.js';
import { id, parseSpml, type RecordData } from './spml.js';

const schema = `
  CREATE TABLE collections(sgn INTEGER PRIMARY KEY, name TEXT, description TEXT, kind TEXT, icon TEXT,
    language TEXT, country TEXT, region TEXT, public_level INTEGER, registered_level INTEGER);
  CREATE TABLE entries(sgn INTEGER, sid INTEGER, sign TEXT, signtext TEXT, text TEXT, source TEXT,
    detail TEXT, attribution TEXT, created_at TEXT, updated_at TEXT, PRIMARY KEY(sgn,sid));
  CREATE TABLE terms(sgn INTEGER, sid INTEGER, ordinal INTEGER, term TEXT, language TEXT, PRIMARY KEY(sgn,sid,ordinal));
  CREATE TABLE attachments(sgn INTEGER, sid INTEGER, attachment TEXT, filename TEXT, mime TEXT,
    PRIMARY KEY(sgn,sid,attachment));
  CREATE TABLE messages(ui INTEGER, locale TEXT, key TEXT, message TEXT, reviewed INTEGER, PRIMARY KEY(ui,key));
  CREATE TABLE puddleuser(puddle TEXT, user TEXT, security INTEGER, PRIMARY KEY(puddle,user));
`;

function timestamp(value: string) {
  if (/^\d+(\.\d+)?$/.test(value)) {
    const [seconds, fraction] = value.split('.');
    if (seconds.length === 13) return new Date(Number(value)).toISOString();
    return new Date(Number(seconds) * 1000).toISOString().slice(0, 19) + (fraction ? '.' + fraction : '') + 'Z';
  }
  const iso = value.replace(' ', 'T');
  if (/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?$/.test(iso)) return iso + 'Z';
  return iso.endsWith('Z') ? iso : new Date(iso).toISOString();
}

function fsw(value: string) {
  const candidate = value.trim().replace(/\s+/g, ' ');
  if (!/^[ABLMRS]\d/.test(candidate) && !candidate.startsWith('AS')) return;
  try { return canonical('signtext', candidate); }
  catch { return; }
}

function writeEntries(db: DatabaseSync, sgn: number) {
  const insert = db.prepare('INSERT INTO entries VALUES (?,?,?,?,?,?,?,?,?,?)');
  const term = db.prepare('INSERT INTO terms VALUES (?,?,?,?,?)');
  return ({ attributes, fields, terms }: RecordData) => {
    const sid = id(attributes.id);
    let sign = null;
    let signtext = fields.get('signtext') ?? null;
    let text = fields.get('text') ?? null;
    const spoken = [];
    for (const item of terms) {
      const value = fsw(item.term);
      if (!value) spoken.push({ ...item, ordinal: spoken.length + 1 });
      else if (!sign && !value.includes(' ') && !value.startsWith('S')) sign = value;
      else signtext = [signtext, value].filter(Boolean).join(' ');
    }
    const passage = text && fsw(text);
    if (passage && !signtext) {
      signtext = passage;
      text = null;
    }
    const created = timestamp(attributes.cdt || attributes.mdt || '0');
    const updated = attributes.mdt ? timestamp(attributes.mdt) : created;
    const detail = [fields.get('detail'), fields.get('video')].filter(Boolean).join('\n') || null;
    const row = { sid, sign, signtext, text, source: fields.get('src') ?? null, detail,
      attribution: attributes.usr || null, created_at: created, updated_at: updated };
    try { entry(row, spoken); }
    catch { throw Error(`Invalid Entry sgn${sgn}/${sid}`); }
    insert.run(sgn, sid, sign, signtext, text, row.source, detail, row.attribution, created, updated);
    for (const item of spoken) term.run(sgn, sid, item.ordinal, item.term, item.language);
  };
}

async function writeCollections(db: DatabaseSync, spml: string, files: string[], selection: number[]) {
  const catalog = new Map<number, RecordData>();
  if (files.includes('sgn.spml')) {
    await parseSpml(join(spml, 'sgn.spml'), 'sgn', undefined, record => catalog.set(id(record.attributes.id), record));
  }
  const insert = db.prepare('INSERT INTO collections VALUES (?,?,?,?,?,?,?,?,?,?)');
  for (const sgn of selection) {
    const root = await parseSpml(join(spml, `sgn${sgn}.spml`), 'sgn', sgn, writeEntries(db, sgn));
    const info = catalog.get(sgn);
    const attrs = { ...info?.attributes, ...root.attributes };
    const name = info?.terms[0]?.term || root.terms[0]?.term || 'sgn' + sgn;
    const suffix = name.trim().match(/\b[A-Z]{2}$/)?.[0];
    const country = attrs.country || (suffix && validPlace(suffix, null) ? suffix : 'US');
    const details = collection({ name, description: root.fields.get('text') ?? info?.fields.get('text') ?? '',
      language: attrs.language || attrs.lang || (sgn === 4 ? 'ASL' : 'und'), country,
      region: attrs.region || null, kind: attrs.kind || 'dictionary', icon: '📘', public_level: 0, registered_level: 0 });
    insert.run(sgn, details.name, details.description, details.kind, details.icon, details.language,
      details.country, details.region, details.public_level, details.registered_level);
  }
}

async function writeMessages(db: DatabaseSync, spml: string, selection: number[]) {
  const insert = db.prepare('INSERT INTO messages VALUES (?,?,?,?,1)');
  let skipped = 0;
  for (const ui of selection) {
    await parseSpml(join(spml, `ui${ui}.spml`), 'ui', ui, ({ attributes, fields, terms }, root) => {
      const tag = root.attributes.locale || root.attributes.lang || root.attributes['xml:lang'] || (ui === 1 ? 'en' : '');
      const locale = locales.find(item => item === tag);
      const explicit = attributes.key || fields.get('key');
      const message = fields.get('message') || fields.get('text') || terms[explicit ? 0 : 1]?.term || terms[0]?.term;
      let key = explicit || terms[0]?.term;
      // A legacy label alone can identify a key only when the approved
      // translation is unambiguous.
      if (locale && !explicit && terms.length === 1 && message === key) {
        const matches = Object.entries(messages[locale]).filter(([, label]) => label === message);
        if (matches.length === 1) key = matches[0][0];
      }
      const reviewed = attributes.reviewed ?? root.attributes.reviewed;
      if (!locale || !key || !Object.hasOwn(messages.en, key) || !message?.trim() || message.length > 4000 ||
          !(reviewed === '1' || (reviewed === undefined && Reflect.get(messages[locale], key) === message))) {
        skipped++;
        return;
      }
      insert.run(ui, locale, key, message);
    });
  }
  if (skipped) console.error(`Skipped ${skipped} unsupported or unreviewed UI messages`);
}

async function optionalStat(path: string) {
  try { return await lstat(path); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

async function writeGrants(db: DatabaseSync, data: string, selection: number[]) {
  const file = join(data, 'security.db');
  if (!(await optionalStat(file))?.isFile()) return;
  const source = new DatabaseSync(pathToFileURL(file).href + '?immutable=1', { readOnly: true });
  try {
    source.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON');
    if (!source.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='puddleuser'").get()) return;
    const insert = db.prepare('INSERT INTO puddleuser VALUES (?,?,?)');
    for (const sgn of selection) {
      const tag = 'sgn' + sgn;
      for (const { user, security } of readGrants(source, sgn).get(tag) ?? []) {
        if (typeof user !== 'string' || !user.trim() || user.length > 256 ||
            typeof security !== 'number' || security > 5) throw Error('Invalid grant');
        insert.run(tag, user, security);
      }
    }
  } finally { source.close(); }
}

// Check each ancestor before creating anything, including through a symlink
// to a missing subdirectory of the read-only input.
async function directory(path: string, data: string): Promise<string> {
  if (await optionalStat(path)) {
    const actual = await realpath(path);
    if (actual === data || actual.startsWith(join(data, sep))) throw Error('Output overlaps input');
    return actual;
  }
  const parent = await directory(dirname(path), data);
  const target = join(parent, basename(path));
  await mkdir(target, { mode: 0o700 });
  return target;
}

async function writeMedia(db: DatabaseSync, data: string, selection: number[], roots: Set<string>) {
  const insert = db.prepare('INSERT INTO attachments VALUES (?,?,?,?,?)');
  const exists = db.prepare('SELECT 1 FROM entries WHERE sgn=? AND sid=?');
  for (const sgn of selection) {
    const path = join(data, 'sgn', String(sgn));
    if (!(await optionalStat(path))?.isDirectory() || await realpath(path) !== path) continue;
    for (const file of await readdir(path, { withFileTypes: true })) {
      const match = /^(\d+)\.(\w+)$/.exec(file.name);
      if (!match || !file.isFile()) continue;
      const extension = match[2].toLowerCase();
      const mime = Object.entries(formats).find(([, format]) => format.ext === (extension === 'jpeg' ? 'jpg' : extension))?.[0];
      if (!mime || !exists.get(sgn, Number(match[1]))) continue;
      const sid = id(match[1]);
      insert.run(sgn, sid, file.name, file.name, mime);
      for (const root of roots) {
        const dest = join(root, 'sgn' + sgn, String(sid));
        if (await directory(dest, data) !== dest) throw Error('Symlink in media output');
        const temp = await mkdtemp(join(dest, '.copy-'));
        try {
          await copyFile(join(path, file.name), join(temp, file.name));
          await rename(join(temp, file.name), join(dest, file.name));
        } finally { await rm(temp, { recursive: true, force: true }); }
      }
    }
  }
}

async function run() {
  const { values } = parseArgs({ options: {
    'sp20-data': { type: 'string' }, out: { type: 'string' }, sgn: { type: 'string' },
    all: { type: 'boolean' }, ui: { type: 'string' }, 'attachments-dir': { type: 'string' },
    'include-users': { type: 'boolean' },
  } });
  if (!values['sp20-data'] || !values.out || !!values.all === (values.sgn !== undefined)) {
    throw Error('Expected --sp20-data, --out and either --sgn or --all');
  }
  process.umask(0o077);
  const data = await realpath(values['sp20-data']);
  const spml = join(data, 'spml');
  const files = await readdir(spml);
  function select(type: 'sgn' | 'ui') {
    const list = values[type]?.split(',').map(id) ?? [];
    if (values.all) {
      const pattern = new RegExp('^' + type + '([0-9]+)\\.spml$');
      for (const file of files) {
        const match = pattern.exec(file);
        if (match) list.push(id(match[1]));
      }
    }
    return [...new Set(list)].sort((a, b) => a - b);
  }
  const selection = select('sgn');
  if (!selection.length) throw Error('No sign Collections found');
  const outputPath = resolve(values.out);
  const parent = await directory(dirname(outputPath), data);
  const roots = new Set([join(parent, 'media')]);
  if (values['attachments-dir']) roots.add(resolve(values['attachments-dir']));
  const temp = await mkdtemp(join(parent, '.snapshot-'));
  try {
    const file = join(temp, 'snapshot.db');
    const db = new DatabaseSync(file);
    const counts: Record<string, number> = {};
    try {
      db.exec('BEGIN;' + schema);
      await writeCollections(db, spml, files, selection);
      await writeMessages(db, spml, select('ui'));
      if (values['include-users']) await writeGrants(db, data, selection);
      await writeMedia(db, data, selection, roots);
      db.exec('COMMIT');
      for (const table of ['collections', 'entries', 'terms', 'attachments', 'messages', 'puddleuser']) {
        counts[table] = Number(db.prepare(`SELECT count(*) AS n FROM ${table}`).get()!.n);
      }
    } finally { db.close(); }
    await rename(file, outputPath);
    console.log(JSON.stringify({ outputPath, ...counts }));
  } finally { await rm(temp, { recursive: true, force: true }); }
}

try { await run(); }
catch (error) {
  console.error('Snapshot failed.', error instanceof Error ? error.message : '');
  process.exitCode = 1;
}
