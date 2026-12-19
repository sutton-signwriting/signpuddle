import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { chmod, lstat, mkdir, readdir, readFile, readlink, rename, rm, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import type { Pool, PoolClient } from 'pg';
import { entries, mappings } from './export-data.js';
import { verify, write, type FileInfo } from './export-file.js';
import { expirePrivateExports, removeAbandonedExports } from './export-cleanup.js';
import { exportPaths, exportTarget, generationDirectory, inventory, liveDirectory, withdrawnDirectory } from './export-paths.js';
import { isUuid } from './collections.js';
import { checkStorage, DiskMedia, type MediaStorage } from './media-storage.js';
import { transaction } from './transaction.js';

type Publication = {
  cid: string;
  revision: number;
  generation: string;
  signal: AbortSignal;
  progress(): void;
  switching(): void;
  recordSuccess(db: PoolClient, manifest: Manifest): Promise<void>;
};
type Manifest = {
  version: number; collection: string; revision: number; timestamp: string;
  files: Record<string, FileInfo>;
};

const sources = {
  'entries.csv': (db: PoolClient, cid: string) => entries(db, cid, 'csv'),
  'entries.json': (db: PoolClient, cid: string) => entries(db, cid, 'json'),
  'dictionary.json': (db: PoolClient, cid: string, language: string) => mappings(db, cid, language, 'dictionary'),
  'alphabet.json': (db: PoolClient, cid: string, language: string) => mappings(db, cid, language, 'alphabet'),
};

type Collection = { kind: string; alphabet: boolean };

const entryFiles = ['entries.csv', 'entries.json'] as const;

function requiredFiles(item: Collection) {
  const names: (keyof typeof sources)[] = [...entryFiles];
  if (item.kind === 'dictionary') names.push('dictionary.json');
  if (item.alphabet) names.push('alphabet.json');
  return names;
}

async function build(pool: Pool, dir: string, job: Publication) {
  const { cid, signal } = job;
  return transaction(pool, async db => {
    await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const { rows: [item] } = await db.query(`SELECT kind, language,
      EXISTS(SELECT FROM public_alphabet WHERE collection_id=$1) AS alphabet FROM collections
      WHERE id=$1 AND content_revision=$2 AND published AND public_level=1 AND archived_at IS NULL`, [cid, job.revision]);
    if (!item) return;
    const files: Record<string, FileInfo> = {};
    for (const name of requiredFiles(item)) {
      const source = sources[name](db, cid, item.language);
      files[name] = await write(join(dir, name), source, signal);
      job.progress();
    }
    const manifest = { version: 1, collection: cid, revision: job.revision, timestamp: new Date().toISOString(), files };
    await write(join(dir, 'manifest.json'), [JSON.stringify(manifest) + '\n'], signal);
    return manifest;
  });
}

export async function publish({ pool, store, root }: { pool: Pool; store: MediaStorage; root: string }, job: Publication) {
  const { cid, generation, signal } = job;
  const stage = join(root, 'export-stage', generation);
  const paths = exportPaths(root, cid);
  await mkdir(stage, { recursive: true, mode: 0o700 });
  try {
    const manifest = await build(pool, stage, job);
    signal.throwIfAborted();
    if (!manifest) return;
    job.switching();
    let installed = false;
    const switched = await transaction(pool, async db => {
      const current = await db.query(`SELECT id FROM collections WHERE id=$1 AND content_revision=$2
        AND published AND public_level=1 AND archived_at IS NULL FOR UPDATE`, [cid, job.revision]);
      signal.throwIfAborted();
      if (!current.rowCount) return;
      return store.exclusive(cid, async () => {
        await checkStorage(db, store);
        if (!await complete(stage, cid, manifest)) throw Error('Incomplete staged export');
        await mkdir(paths.live, { recursive: true });
        await mkdir(paths.generations, { recursive: true });
        await chmod(stage, 0o755);
        signal.throwIfAborted();
        await job.recordSuccess(db, manifest);
        await rename(stage, paths.directory(generation));
        installed = true;
        await switchPointer(paths, generation);
        return true;
      });
    }).catch(async error => {
      if (installed) {
        // A failed COMMIT can leave nginx ahead of the published manifest.
        // Recheck both the live pointer and PostgreSQL after reacquiring the locks.
        await transaction(pool, async db => {
          await db.query('SELECT FROM collections WHERE id=$1 FOR UPDATE', [cid]);
          await store.exclusive(cid, async () => {
            await checkStorage(db, store);
            if (await store.exportPointer(cid) !== paths.target(generation)) return;
            const saved = await savedGeneration(db, store, cid);
            if (!saved) await store.unlinkExportPointer(cid);
            else if (saved !== generation) await switchPointer(paths, saved);
          });
        });
      }
      throw error;
    });
    if (!switched) return;
    // Keep the previous generation until PostgreSQL confirms the switch.
    // A newer publisher may already own the pointer by the time we relock.
    await store.exclusive(cid, async () => {
      if (await readlink(paths.pointer) === paths.target(generation)) {
        await prune(paths.generations, generation);
      }
    }).catch(() => {}); // Reconciliation also retires orphan generations.
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

async function switchPointer(paths: ReturnType<typeof exportPaths>, generation: string) {
  const pointer = join(paths.live, '.' + randomUUID());
  await symlink(paths.target(generation), pointer);
  try { await rename(pointer, paths.pointer); }
  finally { await rm(pointer, { force: true }); }
}

async function prune(dir: string, generation: string) {
  for (const old of await readdir(dir)) {
    if (isUuid(old) && old !== generation) await rm(join(dir, old), { recursive: true, force: true });
  }
}

async function complete(dir: string, cid: string, manifest: Manifest, collection?: Collection) {
  if (manifest?.version !== 1 || manifest.collection !== cid || !Number.isInteger(manifest.revision) ||
      manifest.revision < 1 || typeof manifest.timestamp !== 'string' || !Number.isFinite(Date.parse(manifest.timestamp)) ||
      entryFiles.some(name => !manifest.files?.[name])) return false;
  const listed = Object.keys(manifest.files);
  // A saved revision may predate a change of kind or alphabet.
  if (collection && !isDeepStrictEqual(listed.sort(), requiredFiles(collection).sort())) return false;
  try {
    if (!(await lstat(dir)).isDirectory()) return false;
    const names = await readdir(dir);
    if (names.length !== listed.length + 1) return false;
    const path = join(dir, 'manifest.json');
    if (!(await lstat(path)).isFile()) return false;
    const disk = JSON.parse(await readFile(path, 'utf8'));
    if (!isDeepStrictEqual(disk, manifest)) return false;
    for (const [name, info] of Object.entries(manifest.files)) {
      if (!Object.hasOwn(sources, name)) return false;
      if (!info || !await verify(join(dir, name), info)) return false;
    }
    return true;
  } catch (error) {
    // Missing or corrupt files can be rebuilt. A storage fault or permission
    // failure must stop the operation before it withdraws a valid generation.
    const code = (error as NodeJS.ErrnoException).code;
    if (error instanceof SyntaxError || code === 'ENOENT') return false;
    throw error;
  }
}

async function savedGeneration(db: PoolClient, store: MediaStorage, cid: string, expected?: string) {
  const { rows: [saved] } = await db.query(`SELECT x.generation, x.manifest, c.kind, c.content_revision,
      EXISTS(SELECT FROM public_alphabet WHERE collection_id=c.id) AS alphabet
    FROM collections c JOIN exports x ON x.collection_id=c.id AND x.actor_id IS NULL
    WHERE c.id=$1 AND c.published AND c.public_level=1 AND c.archived_at IS NULL`, [cid]);
  if (!saved?.generation || (expected && saved.generation !== expected)) return;
  const revision = saved.manifest?.revision;
  const current = revision === saved.content_revision ? saved : undefined;
  if (!Number.isInteger(revision) || revision > saved.content_revision) return;
  if (await complete(store.exportDirectory(cid, saved.generation), cid, saved.manifest, current)) return saved.generation;
  const held = store.withdrawnExport(cid, saved.generation);
  if (await complete(held.directory, cid, saved.manifest, current)) {
    await held.restore();
    return saved.generation;
  }
}

async function removePublication(store: MediaStorage, cid: string) {
  await store.unlinkExportPointer(cid);
  await store.removeExportGenerations(cid);
}

export type WithdrawnExport = {
  restore(db: PoolClient): Promise<void>;
  retire(): Promise<void>;
};

// Pin PostgreSQL's choice before the session recheck. A failed worker commit
// can leave the live pointer missing or pointing at an uncommitted switch.
export async function prepareExportDeletion(db: PoolClient, store: MediaStorage, cid: string) {
  const { rows: [row] } = await db.query<{ generation: string | null }>(
    'SELECT generation FROM exports WHERE collection_id=$1 AND actor_id IS NULL FOR UPDATE', [cid]);
  const generation = row?.generation;
  const held = generation && store.withdrawnExport(cid, generation);
  return {
    async withdraw() {
      await clearGeneration(db, cid);
      await store.unlinkExportPointer(cid);
      if (held) await held.stage();
      await store.removeExportGenerations(cid);
    },
    async restore(client: PoolClient) {
      if (!generation || await store.exportPointer(cid) !== undefined) return;
      if (await savedGeneration(client, store, cid, generation)) {
        await store.linkExport(cid, exportTarget(cid, generation));
      }
    },
    async retire() { if (held) await held.discard(); },
  };
}

function clearGeneration(db: PoolClient, cid: string) {
  return db.query('UPDATE exports SET generation=NULL, manifest=NULL WHERE collection_id=$1 AND actor_id IS NULL', [cid]);
}

// Withdrawal and rollback restoration run under the Collection and storage locks.
export async function withdrawExports(db: PoolClient, store: MediaStorage, cid: string, reversible = false): Promise<WithdrawnExport | undefined> {
  await clearGeneration(db, cid);
  if (!reversible) {
    await removePublication(store, cid);
    return;
  }
  const target = await store.exportPointer(cid);
  if (target === undefined) return;
  const generation = target.split('/').at(-1)!;
  if (!isUuid(generation) || target !== exportTarget(cid, generation)) throw Error('Invalid export pointer');
  await store.unlinkExportPointer(cid);
  return {
    async restore(client) {
      // Creating the link exclusively cannot replace an intervening publication.
      if (await savedGeneration(client, store, cid, generation)) await store.linkExport(cid, target);
    },
    retire: () => store.removeExportGenerations(cid, generation),
  };
}

// Offline, with writers stopped. Unlike reconciliation, never repair or requeue.
export async function verifyPublication(db: PoolClient, root: string) {
  const live = liveDirectory(root);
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
        !generation || manifest?.revision !== content_revision) continue;
    const paths = exportPaths(root, id);
    if ((await lstat(paths.pointer)).isSymbolicLink() && await readlink(paths.pointer) === paths.target(generation) &&
        await complete(paths.directory(generation), id, manifest, item)) verified++;
  }
  return { expected: rows.length, verified, unexpected: pointers.size };
}

// Run after a restart or restore and periodically alongside media reconciliation.
export async function reconcileExports(pool: Pool, root: string) {
  const store = new DiskMedia(root);
  await checkStorage(pool, store);
  const live = liveDirectory(root);
  const generations = generationDirectory(root);
  const withdrawn = withdrawnDirectory(root);
  const ids = new Set([...await inventory(live), ...await inventory(generations), ...await inventory(withdrawn)].filter(isUuid));
  const { rows } = await pool.query('SELECT id FROM public_collections');
  for (const item of rows) ids.add(item.id);
  for (const name of ids) {
    // PostgreSQL folds UUID case. Lock the canonical Collection even for a stray disk alias.
    const cid = name.toLowerCase();
    await transaction(pool, async db => {
      const { rows: [item] } = await db.query(`SELECT content_revision,
        published AND public_level=1 AND archived_at IS NULL AS visible
        FROM collections WHERE id=$1 FOR UPDATE`, [cid]);
      await store.exclusive(cid, async () => {
        await checkStorage(db, store);
        const eligible = name === cid && item?.visible;
        const generation = eligible && await savedGeneration(db, store, cid);
        await rm(join(withdrawn, name), { recursive: true, force: true });
        if (!eligible) return removePublication(store, name);
        if (generation) {
          const paths = exportPaths(root, cid);
          await mkdir(live, { recursive: true });
          await switchPointer(paths, generation);
          await prune(paths.generations, generation);
        } else {
          await removePublication(store, cid);
          // A restore can lose the job itself. Leave unpublished attempts and their leases alone.
          await db.query(`INSERT INTO exports(collection_id, revision) VALUES ($1, $2)
            ON CONFLICT (collection_id, actor_id, format) DO UPDATE SET
              status='queued', revision=excluded.revision, available_at=now(), attempts=0,
              generation=NULL, manifest=NULL, progress=0, failure=NULL, lease=NULL, lease_until=NULL
            WHERE exports.generation IS NOT NULL OR exports.manifest IS NOT NULL OR exports.status='succeeded'`,
            [cid, item.content_revision]);
        }
      });
    });
  }
  await expirePrivateExports(pool, root);
  await removeAbandonedExports(root);
}
