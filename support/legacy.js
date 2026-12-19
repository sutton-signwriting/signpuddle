import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';

const exec = promisify(execFile);

export async function legacySnapshot(t, url, ...numbers) {
  const dir = await mkdtemp(join(tmpdir(), 'legacy-'));
  const root = await mkdtemp(join(tmpdir(), 'destination-'));
  const file = join(dir, 'snapshot.db');
  const source = new DatabaseSync(file);
  t.after(async () => {
    source.close();
    for (const path of [dir, root]) await rm(path, { recursive: true, force: true });
  });
  source.exec(`
    CREATE TABLE collections(sgn,name,description,kind,icon,language,country,region,public_level,registered_level);
    CREATE TABLE entries(sgn,sid,sign,signtext,text,source,detail,attribution,created_at,updated_at);
    CREATE TABLE terms(sgn,sid,ordinal,term,language);
    CREATE TABLE attachments(sgn,sid,attachment,filename,mime);
    CREATE TABLE puddleuser(puddle,user,security);
    CREATE TABLE messages(ui,locale,key,message,reviewed);
  `);
  for (const n of numbers) {
    const sgn = BigInt(n);
    source.prepare("INSERT INTO collections VALUES (?,?,'Sample','dictionary','📘','Libras','BR','BR-SP',1,2)")
      .run(sgn, `Invented ${n}`);
    source.prepare(`INSERT INTO entries VALUES (?,9,'AS10011L520x520S10000490x490','R520x520S10011490x490',
      'Private phrase','Book','Detail','Imaginary author','2010-01-01T12:00:00Z','2011-02-03T12:00:00Z')`).run(sgn);
    source.prepare("INSERT INTO terms VALUES (?,9,2,'Flower','en'),(?,9,1,'Flôr','pt')").run(sgn, sgn);
  }
  const env = { DATABASE_URL: url, MEDIA_ROOT: root, PATH: process.env.PATH };
  async function run(mode, sgn, code = 0) {
    const args = ['dist/signpuddle-import.js', mode, '--snapshot', file];
    if (sgn) args.push('--sgn', String(sgn));
    const result = await exec(process.execPath, args, { env }).catch(e => e);
    assert.equal(result.code ?? 0, code, result.stderr + result.stdout);
    assert.doesNotMatch(result.stderr + result.stdout, /Imaginary|Private phrase|Invented|Flôr|Secret|\.db|postgres:|legacy-/);
    if (code === 1) { assert.match(result.stderr, /Import failed/); return; }
    return JSON.parse(result.stdout);
  }
  return { source, root, dir, run, file, env };
}

export function ownerExport(source) {
  source.exec('CREATE TABLE entry_owners(source,sgn,sid,username,provenance,checkpoint)');
  const add = source.prepare("INSERT INTO entry_owners VALUES ('sp20',?,?,?,?,?)");
  return (sgn, username, provenance = 'reviewed', sid = 9) => add.run(BigInt(sgn), BigInt(sid), username, provenance,
    createHash('sha256').update(JSON.stringify(['sp20', sgn, sid, provenance, username])).digest('hex'));
}
