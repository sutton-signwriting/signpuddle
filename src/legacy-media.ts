import { createHash } from 'node:crypto';
import { lstat, realpath } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { join } from 'node:path';
import { AdminError } from './administration.js';
import type { MediaStorage, Staged } from './media-storage.js';
import type { Run } from './legacy-report.js';
import { string, type Row } from './legacy-snapshot.js';

export type Storage = { directory: string; staging: MediaStorage; target?: MediaStorage };
type File = Staged & { attachment: string };

async function stage(storage: Storage, path: string, row: Row) {
  const filename = string(row.filename);
  const attachment = string(row.attachment);
  const mime = string(row.mime);
  if (!attachment || attachment.length > 200 || !filename || /[/\\]/.test(filename) ||
      filename === '.' || filename === '..') throw new AdminError(422);
  const file = join(path, filename);
  try {
    if (await realpath(file) !== file || !(await lstat(file)).isFile()) throw new AdminError(422);
    const stream = createReadStream(file);
    try { return { ...await storage.staging.stage(stream, filename, mime), attachment }; }
    finally { stream.destroy(); }
  } catch (error) {
    if (['ENOENT', 'ENOTDIR', 'ELOOP'].includes((error as NodeJS.ErrnoException).code!)) throw new AdminError(422);
    throw error;
  }
}

export class Attachments {
  private files: File[] = [];
  private unchanged = new Set<string>();
  constructor(private storage: Storage, private run: Run, private cid: string) {}

  async validate(sgn: number, sid: number, rows: Row[], eid?: string) {
    const path = join(this.storage.directory, 'media', 'sgn' + sgn, String(sid));
    for (const row of rows) {
      if (this.files.some(f => f.attachment === row.attachment)) throw new AdminError(422);
      this.files.push(await stage(this.storage, path, row));
    }
    if (eid) {
      const { rows: originals } = await this.run.db.query(`SELECT legacy_attachment,sha256,filename,mime,size,object_key,state
        FROM media WHERE entry_id=$1 AND legacy_attachment IS NOT NULL`, [eid]);
      for (const original of originals) {
        const file = this.files.find(f => f.attachment === original.legacy_attachment);
        if (!file || original.state !== 'ready') throw new AdminError(422);
        if (!file.sha256.equals(original.sha256) || file.filename !== original.filename ||
            file.size !== original.size || file.mime !== original.mime) {
          if (this.run.mode === 'reconcile') throw new AdminError(422);
          continue;
        }
        if (!this.storage.target) throw Error();
        const hash = createHash('sha256');
        try {
          for await (const chunk of await this.storage.target.open(this.cid, original.object_key)) hash.update(chunk);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new AdminError(422);
          throw error;
        }
        if (!hash.digest().equals(file.sha256)) throw new AdminError(422);
        this.unchanged.add(file.attachment);
        this.run.report.verified++;
      }
    }
    return this.files.map(({ key: _key, sha256, ...metadata }) => ({ ...metadata, sha256: sha256.toString('hex') }));
  }

  async save(eid: string) {
    for (const file of this.files) {
      if (this.unchanged.has(file.attachment)) continue;
      await this.storage.staging.put(this.cid, file.key);
      await this.run.db.query(`INSERT INTO media(entry_id,legacy_attachment,object_key,filename,mime,size,sha256,position)
        SELECT $1,$2,$3,$4,$5,$6,$7,coalesce(max(position),0)+1 FROM media WHERE entry_id=$1
        ON CONFLICT (entry_id,legacy_attachment) DO UPDATE SET
          id=gen_random_uuid(),object_key=excluded.object_key,filename=excluded.filename,mime=excluded.mime,
          size=excluded.size,sha256=excluded.sha256,updated_at=clock_timestamp()`,
      [eid, file.attachment, file.key, file.filename, file.mime, file.size, file.sha256]);
    }
    return this.files.length > this.unchanged.size;
  }

  async discard() {
    for (const file of this.files) await this.storage.staging.discard(file.key);
  }
}
