import { createHash } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { Withdraw } from './administration.js';
import type { MediaStorage, Projection } from './media-storage.js';

export async function checkStorage(db: Pool | PoolClient, store: MediaStorage) {
  const { rows: [instance] } = await db.query('SELECT id, NOT EXISTS(SELECT FROM media) AS empty FROM media_installation');
  await store.checkInstance(instance.id, instance.empty);
}

async function ready(db: PoolClient, cid: string, eid?: string) {
  const { rows } = await db.query<Projection & { sha256: Buffer }>(`
    SELECT m.id, m.mime, m.object_key, m.sha256, c.media_generation
    FROM media m JOIN active_entries e ON e.id=m.entry_id JOIN collections c ON c.id=e.collection_id
    WHERE c.id=$1 AND ($2::uuid IS NULL OR e.id=$2) AND m.state='ready'`, [cid, eid]);
  return rows;
}

export function withdrawal(store: MediaStorage | undefined, additional: Withdraw): Withdraw {
  return async (cid, db, eid) => {
    const files = await ready(db, cid, eid);
    if (files.length && !store) throw Error('MEDIA_ROOT is required to withdraw files');
    if (store) {
      await checkStorage(db, store);
      if (eid) {
        for (const file of files) await store.withdraw(cid, file);
      } else await store.withdraw(cid);
    }
    await additional(cid, db, eid);
  };
}

// Caller transactions have committed. Never publish from their old snapshot:
// a waiting job must see any intervening deletion, restriction or archive.
export async function publishMedia(pool: Pool, store: MediaStorage, cid: string, reconcile = false) {
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    const { rows: [item] } = await db.query(`SELECT published AND public_level=1 AND archived_at IS NULL AS visible
      FROM collections WHERE id=$1 FOR UPDATE`, [cid]);
    await checkStorage(db, store);
    const files = await ready(db, cid);
    if (!item?.visible) await store.withdraw(cid);
    if (reconcile) await store.prune(cid, files, !!item?.visible);
    let damaged = false;
    for (const file of files) {
      if (reconcile) {
        try {
          const hash = createHash('sha256');
          for await (const chunk of await store.open(cid, file.object_key)) hash.update(chunk);
          if (!hash.digest().equals(file.sha256)) throw Error('Checksum mismatch');
        } catch {
          await store.withdraw(cid, file);
          damaged = true;
          continue;
        }
      }
      if (item?.visible) await store.publish(cid, file);
    }
    if (damaged) throw Error('Missing or damaged media');
    await db.query('COMMIT');
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  } finally {
    db.release();
  }
}

export async function reconcileMedia(pool: Pool, store: MediaStorage) {
  await checkStorage(pool, store);
  const ids = new Set(await store.inventory());
  const { rows } = await pool.query('SELECT DISTINCT collection_id FROM entries JOIN media ON entries.id=media.entry_id');
  for (const row of rows) ids.add(row.collection_id);
  let failures = 0;
  for (const cid of ids) {
    try { await publishMedia(pool, store, cid, true); }
    catch { failures++; }
  }
  if (failures) throw Error('Media reconciliation failed');
}
