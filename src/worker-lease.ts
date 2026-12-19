import type { Pool, PoolClient } from 'pg';

type Database = Pool | PoolClient;
export type Claim = { id: string; lease: string; attempts: number; progress: number };
export class LeaseLost extends Error {}

export const heartbeatMs = 5000;
const claimed = "id=$1 AND lease=$2 AND status='running'";
const owned = claimed + " AND lease_until>clock_timestamp()";
export const maxAttempts = 3;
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

  // An UPDATE predicate can run before a lock wait. Check the deadline on
  // the locked row, allowing validation's foreign key references to coexist.
  function liveClaim(until: string) {
    return `id=(WITH locked AS MATERIALIZED (
      SELECT id, lease_until FROM ${table} WHERE ${claimed} FOR NO KEY UPDATE
    ) SELECT id FROM locked WHERE ${until}>clock_timestamp())`;
  }
  const live = liveClaim('lease_until');

  async function renew(db: Database, job: Claim) {
    const result = await db.query<{ lease_until: Date }>(`UPDATE ${table}
      SET progress=$3, lease_until=${deadline} WHERE ${live} RETURNING lease_until`,
      [job.id, job.lease, job.progress]);
    if (!result.rowCount) throw new LeaseLost();
    return result.rows[0].lease_until;
  }

  function heartbeat(db: Pool, job: Claim) {
    const controller = new AbortController();
    const timer = setInterval(async () => {
      try {
        await renew(db, job);
      } catch (error) {
        // Retry temporary connection failures at the next tick.
        if (error instanceof LeaseLost) {
          stop();
          controller.abort(error);
        }
      }
    }, heartbeatMs);
    const stop = () => clearInterval(timer);
    return { stop, signal: controller.signal };
  }

  function assignments(fields: Record<string, unknown>, values: unknown[]) {
    return Object.entries(fields).map(([column, value]) => {
      if (!/^[a-z_]+$/.test(column)) throw new Error('Invalid job column');
      return `, ${column}=$${values.push(value)}`;
    }).join('');
  }

  async function complete(db: Database, job: Claim, updates: string, fields: Record<string, unknown> = {}) {
    const values: unknown[] = [job.id, job.lease];
    const result = await db.query(`UPDATE ${table} SET ${updates}${assignments(fields, values)}, lease=NULL, lease_until=NULL
      WHERE ${live}`, values);
    if (!result.rowCount) throw new LeaseLost();
  }

  function retryStatus(job: Claim, exhausted: 'retryable' | 'failed') {
    return job.attempts >= maxAttempts ? exhausted : 'queued';
  }

  async function fail(db: Database, job: Claim, outcome: {
    status: 'paused' | 'failed' | 'retryable' | 'queued';
    renewedUntil?: Date; updates?: string; fields?: Record<string, unknown>;
  }) {
    const values: unknown[] = [job.id, job.lease, outcome.status, outcome.renewedUntil];
    // Rollback discards transaction renewals. Only an error may use that deadline.
    const result = await db.query(`UPDATE ${table} SET status=$3, lease=NULL, lease_until=NULL
      ${outcome.status === 'queued' ? ', available_at=clock_timestamp()+make_interval(secs=>attempts*5)' : ''}
      ${outcome.updates ? ', ' + outcome.updates : ''}
      ${assignments(outcome.fields ?? {}, values)}
      WHERE ${liveClaim('greatest(lease_until, $4::timestamptz)')}`, values);
    if (!result.rowCount) throw new LeaseLost();
  }

  return { owned, lockedOwner: live, claim, renew, heartbeat, complete, fail, retryStatus };
}
