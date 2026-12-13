import { reconcileExports } from './static-exports.js';
import { Pool } from 'pg';
import { DiskMedia } from './media-storage.js';
import { reconcileMedia } from './media-publication.js';

const { DATABASE_URL, MEDIA_ROOT } = process.env;
if (!DATABASE_URL || !MEDIA_ROOT) throw Error('DATABASE_URL and MEDIA_ROOT are required');
const pool = new Pool({ connectionString: DATABASE_URL });
try {
  await reconcileExports(pool, MEDIA_ROOT);
  await reconcileMedia(pool, new DiskMedia(MEDIA_ROOT));
} catch {
  console.error('Media reconciliation failed. Check storage, permissions and backup integrity.');
  process.exitCode = 1;
} finally {
  await pool.end();
}
