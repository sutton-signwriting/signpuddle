import type { Pool, PoolClient } from 'pg';

type Database = Pool | PoolClient;
export type Claim = { id: string; lease: string; attempts: number; progress: number };
export class LeaseLost extends Error {}

export const heartbeatMs = 5000;
const claimed = "id=$1 AND lease=$2 AND status='running'";
const owned = claimed + " AND lease_until>clock_timestamp()";
const maxAttempts = 3;
const deadline = "clock_timestamp()+interval '30 seconds'";

// Queue SQL fragments are constants supplied by the worker, never job data.
export function workerLease({ table, filter, onClaim }: {
  table: 'jobs' | 'exports'; filter: string; onClaim: string;
}) {
  async function claim<Job extends Claim>(db: Database) {
    const { rows } = await db.query<Job & { exhausted: boolean }>(`
      WITH candidate AS (
        SELECT id, attempts>=$1 AS exhausted FROM ${table} WHERE (${filter}) AND
          ((status='queued' AND available_at<=clock_timestamp()) OR
           (status='running' AND lease_until<=clock_timestamp()))
        ORDER BY available_at LIMIT 1 FOR UPDATE SKIP LOCKED
      ) UPDATE ${table} j SET status='running', attempts=least(attempts+1, $1), progress=0,
        lease=gen_random_uuid(), lease_until=${deadline}, ${onClaim}
        FROM candidate c WHERE j.id=c.id RETURNING j.*, c.exhausted`, [maxAttempts]);
    return rows.at(0);
  }

  async function renew(db: Database, job: Claim) {
    const result = await db.query<{ lease_until: Date }>(`UPDATE ${table}
      SET progress=$3, lease_until=${deadline} WHERE ${owned} RETURNING lease_until`,
      [job.id, job.lease, job.progress]);
    if (!result.rowCount) throw new LeaseLost();
    return result.rows[0].lease_until;
  }

  function heartbeat(db: Pool, job: Claim) {
    const timer = setInterval(async () => {
      try {
        await renew(db, job);
      } catch (error) {
        // Retry temporary connection failures at the next tick.
        if (error instanceof LeaseLost) stop();
      }
    }, heartbeatMs);
    const stop = () => clearInterval(timer);
    return stop;
  }

  async function complete(db: Database, job: Claim, updates: string, values: unknown[] = []) {
    const result = await db.query(`UPDATE ${table} SET ${updates}, lease=NULL, lease_until=NULL
      WHERE ${owned}`, [job.id, job.lease, ...values]);
    if (!result.rowCount) throw new LeaseLost();
  }

  function retryStatus(job: Claim, exhausted: 'retryable' | 'failed') {
    return job.attempts >= maxAttempts ? exhausted : 'queued';
  }

  async function fail(db: Database, job: Claim, outcome: {
    status: 'paused' | 'failed' | 'retryable' | 'queued';
    renewedUntil?: Date; updates?: string; values?: unknown[];
  }) {
    // Rollback discards transaction renewals. Only an error may use that deadline.
    const result = await db.query(`UPDATE ${table} SET status=$3, lease=NULL, lease_until=NULL
      ${outcome.status === 'queued' ? ', available_at=clock_timestamp()+make_interval(secs=>attempts*5)' : ''}
      ${outcome.updates ? ', ' + outcome.updates : ''}
      WHERE ${claimed} AND greatest(lease_until, $4::timestamptz)>clock_timestamp()`,
      [job.id, job.lease, outcome.status, outcome.renewedUntil, ...outcome.values ?? []]);
    if (!result.rowCount) throw new LeaseLost();
  }

  return { owned, claim, renew, heartbeat, complete, fail, retryStatus };
}
