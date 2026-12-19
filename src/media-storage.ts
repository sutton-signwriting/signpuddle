import type { Pool, PoolClient } from 'pg';
import { exportPaths, withdrawnDirectory } from './export-paths.js';
import { once } from 'node:events';
import { execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createWriteStream, realpathSync } from 'node:fs';
import { chmod, link, lstat, mkdir, open, readdir, readFile, readlink, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { isAbsolute, join, sep } from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { AdminError } from './administration.js';
import { isUuid } from './collections.js';

export const formats = {
  'image/png': { ext: 'png', demux: 'png_pipe' },
  'image/jpeg': { ext: 'jpg', demux: 'jpeg_pipe' },
  'image/gif': { ext: 'gif', demux: 'gif' },
  'video/mp4': { ext: 'mp4', demux: 'mov' },
};
export type Mime = keyof typeof formats;
export type Staged = { key: string; size: number; sha256: Buffer; filename: string; mime: Mime };
export type ByteRange = { start: number; end: number };

export type Projection = { id: string; mime: Mime; object_key: string; media_generation: string };
export function publicPath(cid: string, file: Omit<Projection, 'object_key'>) {
  return uuid(cid) + '/' + uuid(file.media_generation) + '/' + uuid(file.id) + '.' + formats[file.mime].ext;
}

export async function checkStorage(db: Pool | PoolClient, store: MediaStorage) {
  const { rows: [instance] } = await db.query('SELECT id, NOT exports_enabled AND NOT EXISTS(SELECT FROM media) AS empty FROM media_installation');
  await store.checkInstance(instance.id, instance.empty);
}

export interface MediaStorage {
  checkInstance(id: string, initialize: boolean): Promise<void>;
  exclusive<T>(cid: string, work: () => Promise<T>): Promise<T>;
  stage(input: Readable, filename: string, type: string): Promise<Staged>;
  discard(key: string): Promise<void>;
  put(cid: string, key: string): Promise<void>;
  open(cid: string, key: string, range?: ByteRange): Promise<Readable>;
  delete(cid: string, key: string): Promise<void>;
  publish(cid: string, file: Projection): Promise<void>;
  exportDirectory(cid: string, generation: string): string;
  exportPointer(cid: string): Promise<string | undefined>;
  unlinkExportPointer(cid: string): Promise<void>;
  linkExport(cid: string, target: string): Promise<void>;
  withdrawnExport(cid: string, generation: string): {
    directory: string; stage(): Promise<void>; restore(): Promise<void>; discard(): Promise<void>;
  };
  removeExportGenerations(cid: string, generation?: string): Promise<void>;
  withdraw(cid: string, file?: Projection): Promise<void>;
  inventory(): Promise<string[]>;
  prune(cid: string, files: Projection[], visible: boolean): Promise<void>;
}

function uuid(value: string) {
  if (!isUuid(value)) throw Error('Invalid media key');
  return value;
}

function declaredType(filename: string, type: string) {
  const ext = filename.split('.').pop()?.toLowerCase();
  if (!Object.hasOwn(formats, type) || !/^.+\.[^.]+$/.test(filename) ||
      /[/\\\p{Cc}\p{Cf}]/u.test(filename) || filename.length > 200 ||
      formats[type as Mime].ext !== (ext === 'jpeg' ? 'jpg' : ext)) throw new AdminError(422);
  return type as Mime;
}

async function sniff(path: string, size: number): Promise<Mime> {
  const file = await open(path);
  try {
    if (size < 12) throw new AdminError(422);
    const head = Buffer.alloc(16);
    const tail = Buffer.alloc(12);
    await file.read(head, 0, 16, 0);
    await file.read(tail, 0, 12, size - 12);
    if (head.toString('hex', 0, 8) === '89504e470d0a1a0a' && tail.toString('hex') === '0000000049454e44ae426082') return 'image/png';
    if (head.readUInt16BE() === 0xffd8 && tail.readUInt16BE(10) === 0xffd9) return 'image/jpeg';
    if (/^GIF8[79]a/.test(head.toString('latin1')) && tail[11] === 0x3b) return 'image/gif';
    if (head.toString('latin1', 4, 8) !== 'ftyp' ||
        !/^(isom|iso[2-9]|mp4[12]|avc1|M4V |dash|MSNV)$/.test(head.toString('latin1', 8, 12))) throw new AdminError(422);
    // Demuxers can tolerate a truncated last box. Require a complete container.
    const boxes = new Set<string>();
    for (let pos = 0, count = 0; pos < size; count++) {
      if (count >= 10000 || size - pos < 8) throw new AdminError(422);
      await file.read(head, 0, 16, pos);
      const length = head.readUInt32BE();
      const width = length === 1 ? Number(head.readBigUInt64BE(8)) : length || size - pos;
      if (width < (length === 1 ? 16 : 8) || width > size - pos) throw new AdminError(422);
      boxes.add(head.toString('latin1', 4, 8));
      pos += width;
    }
    if (!boxes.has('moov') || !boxes.has('mdat')) throw new AdminError(422);
    return 'video/mp4';
  } finally {
    await file.close();
  }
}

async function decode(path: string, mime: Mime) {
  // Force the sniffed demuxer, decode the video stream (exclude cover art)
  // and bound CPU time, allocations, dimensions and wall time.
  try {
    await promisify(execFile)('ffmpeg', [
      '-nostdin', '-v', 'error', '-xerror', '-abort_on', 'empty_output', '-timelimit', '30',
      '-max_alloc', '134217728', '-max_pixels', '33554432', '-threads', '2',
      '-protocol_whitelist', 'file', '-err_detect', 'explode', '-f', formats[mime].demux,
      '-i', path, '-map', '0:V:0', '-f', 'null', '-',
    ], { timeout: 45000, killSignal: 'SIGKILL', maxBuffer: 16384 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw error;
    throw new AdminError(422);
  }
}

async function list(path: string) {
  try { return await readdir(path); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

export class DiskMedia implements MediaStorage {
  private readonly root: string;
  constructor(root: string) {
    this.root = realpathSync(root);
    if (!isAbsolute(root) || (this.root + sep).startsWith(process.cwd() + sep)) {
      throw Error('MEDIA_ROOT must be an absolute directory outside the release');
    }
  }

  async checkInstance(id: string, initialize: boolean) {
    const marker = join(this.root, '.installation');
    if (initialize) {
      try {
        await writeFile(marker, uuid(id), { flag: 'wx', mode: 0o600 });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
    }
    if (await readFile(marker, 'utf8') !== id) throw Error('Wrong media installation');
  }

  // The descriptor belongs to this process. flock(1) acquires its lock
  // on the shared open file description, which survives the child exiting.
  async exclusive<T>(cid: string, work: () => Promise<T>) {
    const dir = join(this.root, 'locks');
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const lock = await open(join(dir, uuid(cid)), 'a', 0o600);
    try {
      const child = spawn('flock', ['--exclusive', '--timeout', '5', '3'], {
        stdio: ['ignore', 'ignore', 'ignore', lock.fd],
      });
      const [status] = await once(child, 'close');
      if (status !== 0) throw Error('Media lock unavailable');
      return await work();
    } finally {
      await lock.close();
    }
  }

  private stagePath(key: string) { return join(this.root, 'stage', uuid(key)); }
  private original(cid: string, key: string) { return join(this.root, 'objects', uuid(cid), uuid(key)); }

  async stage(input: Readable, filename: string, type: string) {
    const mime = declaredType(filename, type);
    const key = randomUUID();
    const path = this.stagePath(key);
    await mkdir(join(this.root, 'stage'), { recursive: true, mode: 0o700 });
    const hash = createHash('sha256');
    let size = 0;
    try {
      await pipeline(input, async function* (chunks) {
        for await (const chunk of chunks) {
          size += chunk.length;
          if (size > (mime === 'video/mp4' ? 50_000_000 : 10_000_000)) throw new AdminError(413);
          hash.update(chunk);
          yield chunk;
        }
      }, createWriteStream(path, { flags: 'wx', mode: 0o600 }));
      if (await sniff(path, size) !== mime) throw new AdminError(422);
      await decode(path, mime);
      return { key, size, sha256: hash.digest(), filename, mime };
    } catch (error) {
      await this.discard(key);
      throw error;
    }
  }

  async discard(key: string) { await rm(this.stagePath(key), { force: true }); }
  async put(cid: string, key: string) {
    await mkdir(join(this.root, 'objects', uuid(cid)), { recursive: true, mode: 0o700 });
    await rename(this.stagePath(key), this.original(cid, key));
  }
  async open(cid: string, key: string, range?: ByteRange) {
    return (await open(this.original(cid, key))).createReadStream(range);
  }
  async publish(cid: string, file: Projection) {
    const path = join(this.root, 'public', publicPath(cid, file));
    const original = this.original(cid, file.object_key);
    await mkdir(join(this.root, 'public', cid, file.media_generation), { recursive: true, mode: 0o755 });
    // Originals are beneath a 0700 directory. Only hard links inside
    // the read-only nginx mount are accessible to the server.
    await chmod(original, 0o644);
    try {
      await link(original, path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const source = await stat(original);
      const current = await lstat(path);
      if (source.ino !== current.ino || source.dev !== current.dev) {
        await this.withdraw(cid, file);
        await link(original, path);
      }
    }
  }

  exportDirectory(cid: string, generation: string) {
    return exportPaths(this.root, uuid(cid)).directory(uuid(generation));
  }

  async exportPointer(cid: string) {
    try { return await readlink(exportPaths(this.root, uuid(cid)).pointer); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }

  async unlinkExportPointer(cid: string) {
    await rm(exportPaths(this.root, uuid(cid)).pointer, { force: true });
  }

  async linkExport(cid: string, target: string) {
    await symlink(target, exportPaths(this.root, uuid(cid)).pointer);
  }

  // A deterministic private path lets reconciliation find the committed
  // generation even if the process dies between withdrawal and rollback.
  withdrawnExport(cid: string, generation: string) {
    const paths = exportPaths(this.root, uuid(cid));
    const source = paths.directory(uuid(generation));
    const parent = join(withdrawnDirectory(this.root), cid);
    const directory = join(parent, generation);
    return {
      directory,
      async stage() {
        await mkdir(parent, { recursive: true, mode: 0o700 });
        try { await rename(source, directory); }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        }
      },
      async restore() {
        await mkdir(paths.generations, { recursive: true });
        await rename(directory, source);
      },
      discard: () => rm(directory, { recursive: true, force: true }),
    };
  }

  async removeExportGenerations(cid: string, generation?: string) {
    const paths = exportPaths(this.root, uuid(cid));
    await rm(generation === undefined ? paths.generations : paths.directory(uuid(generation)), { recursive: true, force: true });
  }

  async withdraw(cid: string, file?: Projection) {
    const path = join(this.root, 'public', file ? publicPath(cid, file) : uuid(cid));
    await rm(path, { recursive: !file, force: true });
  }

  async inventory() {
    const yesterday = Date.now() - 86_400_000;
    for (const key of await list(join(this.root, 'stage'))) {
      if (!isUuid(key)) continue;
      const info = await lstat(this.stagePath(key)).catch(error => {
        if (error.code !== 'ENOENT') throw error;
      });
      if (info && info.mtimeMs < yesterday) await this.discard(key);
    }
    return [...await list(join(this.root, 'public')), ...await list(join(this.root, 'objects'))].filter(isUuid);
  }

  async prune(cid: string, files: Projection[], visible: boolean) {
    const base = join(this.root, 'public', uuid(cid));
    const keep = new Set(files.map(file => publicPath(cid, file)));
    for (const dir of await list(base)) {
      const path = join(base, dir);
      if (!visible || dir !== files[0]?.media_generation || !(await lstat(path)).isDirectory()) {
        await rm(path, { force: true, recursive: true });
        continue;
      }
      for (const name of await list(path)) {
        if (!keep.has([cid, dir, name].join('/'))) await rm(join(path, name), { force: true, recursive: true });
      }
    }
    const originals = new Set(files.map(file => file.object_key));
    for (const key of await list(join(this.root, 'objects', cid))) {
      if (isUuid(key) && !originals.has(key)) await this.delete(cid, key);
    }
  }

  async delete(cid: string, key: string) { await rm(this.original(cid, key), { force: true }); }
}
