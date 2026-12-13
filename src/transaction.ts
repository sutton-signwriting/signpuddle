import type { Pool, PoolClient } from 'pg';

export async function transaction<T>(pool: Pool, run: (db: PoolClient) => Promise<T>) {
  const db = await pool.connect();
  // A checked-out client may disconnect while the transaction awaits disk I/O.
  const disconnected = () => {};
  try {
    db.on('error', disconnected);
    await db.query('BEGIN');
    const result = await run(db);
    await db.query('COMMIT');
    return result;
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  } finally {
    db.off('error', disconnected);
    db.release();
  }
}
