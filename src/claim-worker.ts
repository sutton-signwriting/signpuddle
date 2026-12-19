import type { Pool, PoolClient } from 'pg';
import { backfill } from './legacy-claims.js';
import { failures } from './monitor.js';

// Notifications carry no data or authority. Subscribe before scanning so a
// commit during the scan schedules a fresh pass. Periodic scans cover downtime.
export function startClaimWorker(pool: Pool, issuer: string) {
  let listener: PoolClient | undefined;
  let running = false;
  let pending = false;

  function disconnect() {
    listener?.release(true);
    listener = undefined;
  }

  async function reconcile() {
    pending = true;
    if (running) return;
    running = true;
    try {
      if (!listener) {
        listener = await pool.connect();
        listener.on('error', disconnect);
        listener.on('notification', reconcile);
        await listener.query('LISTEN legacy_claims');
      }
      while (pending) {
        pending = false;
        try {
          const effects = await backfill(pool, issuer);
          if (effects.grants || effects.entries || effects.review) console.log(JSON.stringify(effects));
        } catch {
          // A rolled-back scan needn't interrupt a healthy subscription.
          failures.unavailable++;
        }
      }
    } catch {
      disconnect();
      failures.unavailable++;
    } finally {
      running = false;
    }
  }

  setInterval(reconcile, 60_000).unref();
  void reconcile();
}
