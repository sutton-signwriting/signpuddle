import { createHash } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { Withdraw } from './administration.js';
import type { MediaStorage, Projection, WithdrawnExport } from './media-storage.js';

export async function checkStorage(db: Pool | PoolClient, store: MediaStorage) {
  const { rows: [instance] } = await db.query('SELECT id, NOT exports_enabled AND NOT EXISTS(SELECT FROM media) AS empty FROM media_installation');
  await store.checkInstance(instance.id, instance.empty);
}

type Publication = { reconcile?: boolean; key?: string; restoreExport?: WithdrawnExport };

async function attachments(db: PoolClient, cid: string, eid?: string, { reconcile = false, key }: Publication = {}) {
  const { rows } = await db.query<Projection & { sha256: Buffer; state: string }>(`
    SELECT m.state, m.id, m.mime, m.object_key, m.sha256, c.media_generation
    FROM media m JOIN active_entries e ON e.id=m.entry_id JOIN collections c ON c.id=e.collection_id
    WHERE c.id=$1 AND ($2::uuid IS NULL OR e.id=$2) AND ($4::uuid IS NULL OR m.object_key=$4)
      AND (m.state='ready' OR ($3 AND m.state='damaged'))`, [cid, eid, reconcile, key]);
  return rows;
}

// Caller holds both the Collection row lock and the storage lock.
export async function withdrawExports(db: PoolClient, store: MediaStorage, cid: string, reversible = false) {
  await db.query('UPDATE exports SET generation=NULL, manifest=NULL WHERE collection_id=$1 AND actor_id IS NULL', [cid]);
  return store.withdrawExports(cid, reversible);
}

export function withdrawal(store: MediaStorage | undefined, additional: Withdraw): Withdraw {
  return async (cid, db, eid) => {
    const files = await attachments(db, cid, eid);
    if (!store && (files.length || (await db.query('SELECT FROM media_installation WHERE exports_enabled')).rowCount)) throw Error('MEDIA_ROOT is required to withdraw files');
    if (store) {
      await checkStorage(db, store);
      await store.exclusive(cid, async () => {
        await withdrawExports(db, store, cid);
        if (eid) {
          for (const file of files) await store.withdraw(cid, file);
        } else await store.withdraw(cid);
      });
    }
    await additional(cid, db, eid);
  };
}

// Caller transactions have committed. Never publish from their old snapshot:
// a waiting job must see any intervening deletion, restriction or archive.
export async function publishMedia(pool: Pool, store: MediaStorage, cid: string, job: Publication = {}) {
  const { reconcile } = job;
  const db = await pool.connect();
  // A checked-out pg client can lose its socket while awaiting disk I/O.
  // Let the transaction fail at its next query instead of crashing the process.
  const disconnected = () => {};
  db.on('error', disconnected);
  let changed = false;
  let damaged = false;
  let restored = false;
  try {
    await db.query('BEGIN');
    const { rows: [item] } = await db.query(`SELECT published AND public_level=1 AND archived_at IS NULL AS visible
      FROM collections WHERE id=$1 FOR UPDATE`, [cid]);
    // Always lock the Collection first. The disk lock survives a lost
    // database connection until the last filesystem operation finishes.
    // Query again inside it before using the locked policy.
    await store.exclusive(cid, async () => {
      await checkStorage(db, store);
      const files = await attachments(db, cid, undefined, job);
      if (!item?.visible) await store.withdraw(cid);
      if (reconcile) await store.prune(cid, files, !!item?.visible);

      for (const file of files) {
        if (reconcile) {
          try {
            const hash = createHash('sha256');
            for await (const chunk of await store.open(cid, file.object_key)) hash.update(chunk);
            if (!hash.digest().equals(file.sha256)) throw Error('Checksum mismatch');
          } catch {
            await store.withdraw(cid, file);
            await db.query("UPDATE media SET state='damaged', updated_at=clock_timestamp() WHERE id=$1", [file.id]);
            if (file.state === 'ready') changed = true;
            damaged = true;
            continue;
          }
        }
        if (file.state === 'damaged') {
          restored = true;
          await db.query("UPDATE media SET state='ready', updated_at=clock_timestamp() WHERE id=$1", [file.id]);
          continue;
        }
        if (item?.visible) await store.publish(cid, file);
      }
      if (item?.visible && job.restoreExport && files.length) {
        const current = await db.query(`SELECT FROM exports WHERE collection_id=$1 AND actor_id IS NULL
          AND generation=$2`, [cid, job.restoreExport.generation]);
        if (current.rowCount) await job.restoreExport.restore();
      }
    });
    if (changed || restored) {
      await db.query('UPDATE collections SET content_revision=content_revision+1 WHERE id=$1', [cid]);
    }
    await db.query('COMMIT');
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  } finally {
    db.off('error', disconnected);
    db.release();
  }
  if (restored) await publishMedia(pool, store, cid);
  if (damaged) throw Error('Missing or damaged media');
}

export async function reconcileMedia(pool: Pool, store: MediaStorage) {
  await checkStorage(pool, store);
  const ids = new Set(await store.inventory());
  const { rows } = await pool.query('SELECT DISTINCT collection_id FROM entries JOIN media ON entries.id=media.entry_id');
  for (const row of rows) ids.add(row.collection_id);
  let failures = 0;
  for (const cid of ids) {
    try { await publishMedia(pool, store, cid, { reconcile: true }); }
    catch { failures++; }
  }
  if (failures) throw Error('Media reconciliation failed');
}
