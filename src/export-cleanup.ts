import { lstat, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Pool } from 'pg';
import { isUuid } from './collections.js';
import { inventory, liveDirectory } from './export-paths.js';

export async function removePrivateFile(root: string, file?: string | null) {
  if (file) await rm(join(root, 'export-private', file), { force: true });
}

export async function expirePrivateExports(pool: Pool, root: string) {
  const { rows } = await pool.query('DELETE FROM exports WHERE expires_at<=clock_timestamp() RETURNING private_file');
  for (const row of rows) await removePrivateFile(root, row.private_file);
}

export async function removeAbandonedExports(root: string) {
  const live = liveDirectory(root);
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
