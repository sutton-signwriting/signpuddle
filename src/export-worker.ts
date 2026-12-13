import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { createReadStream, createWriteStream } from 'node:fs';
import { chmod, lstat, mkdir, readdir, readFile, readlink, rename, rm, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { Pool, PoolClient } from 'pg';
import { entries, mappings, type Format } from './export-data.js';
import { isUuid } from './collections.js';
import { checkStorage } from './media-publication.js';
import { DiskMedia } from './media-storage.js';
import { transaction } from './transaction.js';

type Claim = {
  id: string; collection_id: string; revision: number; lease: string;
  attempts: number; progress: number; phase?: 'switch';
};
type PrivateJob = Claim & { actor_id: string; format: Format; policy_revision: number };
type PublicJob = Claim & { actor_id: null };
type Job = PrivateJob | PublicJob;
const owned = 'id=$1 AND lease=$2 AND lease_until>clock_timestamp()';
type FileInfo = { size: number; sha256: string };

async function verify(path: string, expected: FileInfo) {
  const info = await lstat(path);
  if (!info.isFile() || info.size !== expected.size) throw Error('Export size mismatch');
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  if (hash.digest('hex') !== expected.sha256) throw Error('Export verification failed');
}

async function write(path: string, source: AsyncIterable<string> | string[]): Promise<FileInfo> {
  const hash = createHash('sha256');
  let size = 0;
  await pipeline(source, async function* (chunks) {
    for await (const chunk of chunks) {
      hash.update(chunk);
      size += Buffer.byteLength(chunk);
      yield chunk;
    }
  }, createWriteStream(path, { flags: 'wx', flush: true }));
  const sha256 = hash.digest('hex');
  await verify(path, { size, sha256 });
  return { size, sha256 };
}

async function build(pool: Pool, dir: string, job: PublicJob) {
  const cid = job.collection_id;
  return transaction(pool, async db => {
    await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const { rows: [item] } = await db.query(`SELECT kind, language FROM collections
      WHERE id=$1 AND content_revision=$2 AND published AND public_level=1 AND archived_at IS NULL`, [cid, job.revision]);
    if (!item) return;
    const files: Record<string, FileInfo> = {};
    for (const format of ['csv', 'json'] as const) {
      const name = 'entries.' + format;
      files[name] = await write(join(dir, name), entries(db, cid, format));
      job.progress++;
    }
    const alphabet = await db.query('SELECT FROM public_alphabet WHERE collection_id=$1 LIMIT 1', [cid]);
    for (const kind of ['dictionary', 'alphabet'] as const) {
      if (kind === 'dictionary' ? item.kind !== kind : !alphabet.rowCount) continue;
      const name = kind + '.json';
      files[name] = await write(join(dir, name), mappings(db, cid, item.language, kind));
      job.progress++;
    }
    const manifest = { version: 1, collection: cid, revision: job.revision, timestamp: new Date(), files };
    await write(join(dir, 'manifest.json'), [JSON.stringify(manifest) + '\n']);
    return manifest;
  });
}

async function publish(pool: Pool, store: DiskMedia, root: string, job: PublicJob) {
  const cid = job.collection_id;
  const stage = join(root, 'export-stage', job.lease);
  const live = join(root, 'exports/live');
  const generations = join(root, 'exports/generations', cid);
  await mkdir(stage, { recursive: true, mode: 0o700 });
  try {
    const manifest = await build(pool, stage, job);
    if (!manifest) return;
    job.phase = 'switch';
    await mkdir(live, { recursive: true });
    await mkdir(generations, { recursive: true });
    await transaction(pool, async db => {
      const current = await db.query(`SELECT id FROM collections WHERE id=$1 AND content_revision=$2
        AND published AND public_level=1 AND archived_at IS NULL FOR UPDATE`, [cid, job.revision]);
      if (!current.rowCount) return;
      await store.exclusive(cid, async () => {
        await checkStorage(db, store);
        await chmod(stage, 0o755);
        const saved = await db.query(`UPDATE exports SET status='succeeded', manifest=$3, generation=lease,
          progress=$4, lease=NULL, lease_until=NULL WHERE ${owned}`, [job.id, job.lease, manifest, job.progress]);
        if (!saved.rowCount) return;
        await rename(stage, join(generations, job.lease));
        await switchPointer(live, cid, job.lease);
      });
    });
    // Keep the previous generation until PostgreSQL confirms the switch.
    // A newer publisher may already own the pointer by the time we relock.
    await store.exclusive(cid, async () => {
      if (await readlink(join(live, cid)) === '../generations/' + cid + '/' + job.lease) {
        await prune(generations, job.lease);
      }
    }).catch(() => {}); // Reconciliation also retires orphan generations.
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

async function switchPointer(live: string, cid: string, generation: string) {
  const pointer = join(live, '.' + randomUUID());
  await symlink('../generations/' + cid + '/' + generation, pointer);
  try { await rename(pointer, join(live, cid)); }
  finally { await rm(pointer, { force: true }); }
}

async function prune(dir: string, generation: string) {
  for (const old of await readdir(dir)) {
    if (isUuid(old) && old !== generation) await rm(join(dir, old), { recursive: true, force: true });
  }
}

async function prepare(pool: Pool, root: string, job: PrivateJob) {
  const dir = join(root, 'export-private');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const access = `SELECT FROM collection_access($1) a JOIN collections c USING(id)
    WHERE c.id=$2 AND c.content_revision=$3 AND c.policy_revision=$4 AND c.public_level=0 AND a.level>=1`;
  const args = [job.actor_id, job.collection_id, job.revision, job.policy_revision];
  const path = join(dir, job.lease);
  const info = await transaction(pool, async db => {
    await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    if (!(await db.query(access, args)).rowCount) return;
    return write(path, entries(db, job.collection_id, job.format));
  });
  const result = await pool.query(`UPDATE exports SET status='succeeded', manifest=$7,
    private_file=lease, progress=1, lease=NULL, lease_until=NULL WHERE id=$5 AND lease=$6
    AND lease_until>clock_timestamp() AND expires_at>now() AND EXISTS (${access}) AND $7::jsonb IS NOT NULL`,
    [...args, job.id, job.lease, info]);
  if (!result.rowCount) {
    await rm(path, { force: true });
    await pool.query(`DELETE FROM exports WHERE ${owned}`, [job.id, job.lease]);
  }
}

async function expire(pool: Pool, root: string) {
  const { rows } = await pool.query('DELETE FROM exports WHERE expires_at<=now() RETURNING private_file');
  for (const row of rows) {
    if (row.private_file) await rm(join(root, 'export-private', row.private_file), { force: true });
  }
}

export function exportWorker(pool: Pool, root: string) {
  const store = new DiskMedia(root);
  return async () => {
    await checkStorage(pool, store);
    await expire(pool, root);
    await pool.query('UPDATE media_installation SET exports_enabled=true WHERE NOT exports_enabled');
    const { rows: [job] } = await pool.query<Job>(`UPDATE exports SET status='running', attempts=attempts+1, progress=0, failure=NULL,
      lease=gen_random_uuid(), lease_until=clock_timestamp()+interval '30 seconds'
      WHERE id=(SELECT id FROM exports WHERE (status='queued' AND available_at<=now())
        OR (status='running' AND lease_until<=now()) ORDER BY available_at FOR UPDATE SKIP LOCKED LIMIT 1)
      RETURNING *`);
    if (!job) return false;
    if (job.attempts > 3) {
      await pool.query(`UPDATE exports SET status='failed', failure='lease', lease=NULL, lease_until=NULL
        WHERE ${owned}`, [job.id, job.lease]);
      return true;
    }
    const heartbeat = setInterval(() => {
      pool.query(`UPDATE exports SET progress=$3, lease_until=clock_timestamp()+interval '30 seconds'
        WHERE ${owned}`, [job.id, job.lease, job.progress]).catch(() => {});
    }, 5000);
    try {
      if (job.actor_id !== null) await prepare(pool, root, job);
      else await publish(pool, store, root, job);
    } catch {
      await pool.query(`UPDATE exports SET status=CASE WHEN attempts>=3 THEN 'failed' ELSE 'queued' END,
        progress=$3, failure=$4, available_at=now()+make_interval(secs=>attempts*5), lease=NULL, lease_until=NULL
        WHERE ${owned}`, [job.id, job.lease, job.progress, job.phase ?? 'build']);
    } finally {
      clearInterval(heartbeat);
    }
    return true;
  };
}

async function inventory(path: string) {
  try { return await readdir(path); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

async function complete(dir: string, manifest: { files: Record<string, FileInfo> }) {
  try {
    if (!(await lstat(dir)).isDirectory()) return false;
    const names = await readdir(dir);
    if (names.length !== Object.keys(manifest.files).length + 1) return false;
    const path = join(dir, 'manifest.json');
    if (!(await lstat(path)).isFile()) return false;
    const disk = JSON.parse(await readFile(path, 'utf8'));
    if (!isDeepStrictEqual(disk, manifest)) return false;
    for (const [name, info] of Object.entries(manifest.files)) {
      if (!['entries.csv','entries.json','dictionary.json','alphabet.json'].includes(name)) return false;
      await verify(join(dir, name), info);
    }
    return true;
  } catch (error) {
    // Missing or corrupt files can be rebuilt. A storage fault or permission
    // failure must stop the operation before it withdraws a valid generation.
    const code = (error as NodeJS.ErrnoException).code;
    if (code && code !== 'ENOENT' && code !== 'ENOTDIR') throw error;
    return false;
  }
}

// Offline, with writers stopped. Unlike reconciliation, never repair or requeue.
export async function verifyPublication(db: PoolClient, root: string) {
  const live = join(root, 'exports/live');
  const pointers = new Set(await inventory(live));
  const { rows } = await db.query(`SELECT c.id, c.kind, c.content_revision, x.status,
      x.revision, x.generation, x.manifest,
      EXISTS(SELECT FROM public_alphabet WHERE collection_id=c.id) AS alphabet
    FROM collections c LEFT JOIN exports x ON x.collection_id=c.id AND x.actor_id IS NULL
    WHERE c.published AND c.public_level=1 AND c.archived_at IS NULL`);
  let verified = 0;
  for (const item of rows) {
    const { id, content_revision, generation, manifest } = item;
    if (!pointers.delete(id) || item.status !== 'succeeded' || item.revision !== content_revision ||
        !generation || manifest?.version !== 1 || manifest.collection !== id || manifest.revision !== content_revision ||
        !manifest.files?.['entries.csv'] || !manifest.files['entries.json'] ||
        !!manifest.files['dictionary.json'] !== (item.kind === 'dictionary') ||
        !!manifest.files['alphabet.json'] !== item.alphabet) continue;
    const target = '../generations/' + id + '/' + generation;
    const pointer = join(live, id);
    if ((await lstat(pointer)).isSymbolicLink() && await readlink(pointer) === target &&
        await complete(join(live, target), manifest)) verified++;
  }
  return { expected: rows.length, verified, unexpected: pointers.size };
}

// Run after a restart or restore and periodically alongside media reconciliation.
export async function reconcileExports(pool: Pool, root: string) {
  const store = new DiskMedia(root);
  await checkStorage(pool, store);
  const live = join(root, 'exports/live');
  const generations = join(root, 'exports/generations');
  const ids = new Set([...await inventory(live), ...await inventory(generations)].filter(isUuid));
  const { rows } = await pool.query('SELECT id FROM public_collections');
  for (const item of rows) ids.add(item.id);
  for (const cid of ids) {
    await transaction(pool, async db => {
      const { rows: [item] } = await db.query(`SELECT published AND public_level=1 AND archived_at IS NULL AS visible
        FROM collections WHERE id=$1 FOR UPDATE`, [cid]);
      await store.exclusive(cid, async () => {
        await checkStorage(db, store);
        if (!item?.visible) return store.withdrawExports(cid);
        const { rows: [saved] } = await db.query(`SELECT generation, manifest FROM exports
          WHERE collection_id=$1 AND actor_id IS NULL`, [cid]);
        const dir = join(generations, cid);
        if (saved?.generation && await complete(join(dir, saved.generation), saved.manifest)) {
          await mkdir(live, { recursive: true });
          await switchPointer(live, cid, saved.generation);
          await prune(dir, saved.generation);
        } else {
          await store.withdrawExports(cid);
          if (saved?.manifest) await db.query(`UPDATE exports SET status='queued', available_at=now(), attempts=0,
            generation=NULL, manifest=NULL, progress=0, failure=NULL, lease=NULL, lease_until=NULL
            WHERE collection_id=$1 AND actor_id IS NULL`, [cid]);
        }
      });
    });
  }
  await expire(pool, root);
  for (const dir of [live, join(root, 'export-stage'), join(root, 'export-private')]) {
    for (const name of await inventory(dir)) {
      if (dir === live ? !name.startsWith('.') || !isUuid(name.slice(1)) : !isUuid(name)) continue;
      const path = join(dir, name);
      const info = await lstat(path).catch(error => {
        if (error.code !== 'ENOENT') throw error;
      });
      if (info && info.mtimeMs < Date.now() - 86_400_000) await rm(path, { recursive: true, force: true });
    }
  }
}
