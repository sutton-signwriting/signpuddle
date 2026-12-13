import { createHash } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { interchange, RowError, type ImportEntry, type Options } from './interchange.js';
import { transaction } from './transaction.js';
import { lockBatch, reviewedRevisions, type Batch } from './import-approval.js';
import { writeCollection } from './write-auth.js';
import { AdminError, loadPolicy } from './administration.js';
import { saveEntry } from './publication.js';
import { configureLogin, localOrigin } from './login.js';
import { LocalSessions } from './local-sessions.js';
import { Sessions } from './sessions.js';
import { AuthorizationRequired, ConfirmationRequired, SessionEnded, type SessionStore } from './session-store.js';

type Job = Options & Batch & {
  session_id: string; input_digest: string;
  attempts: number; lease: string; progress: number; renewedUntil?: Date;
};

const claimed = "id=$1 AND lease=$2 AND status='running'";
const owned = claimed + ' AND lease_until>clock_timestamp()';
class LeaseLost extends Error {}

// Retain the receipt and submission key even after removing the private input.
async function cleanup(db: Pool) {
  await db.query(`
    WITH due AS (
      SELECT id FROM jobs WHERE kind='import' AND status NOT IN ('queued','running')
        AND cleaned_at IS NULL AND updated_at < now()-interval '24 hours'
      ORDER BY updated_at LIMIT 10 FOR UPDATE SKIP LOCKED
    ), inputs AS (DELETE FROM import_inputs WHERE job_id IN (SELECT id FROM due)),
    staged AS (DELETE FROM import_rows WHERE job_id IN (SELECT id FROM due))
    UPDATE jobs SET cleaned_at=now(), status=CASE WHEN status IN ('succeeded','failed') THEN status ELSE 'expired' END
    WHERE id IN (SELECT id FROM due)`);
}

async function claim(db: Pool) {
  const { rows: [job] } = await db.query<Job>(`
    WITH candidate AS (
      SELECT id FROM jobs WHERE kind='import' AND
        ((status='queued' AND available_at<=now()) OR (status='running' AND lease_until<=now()))
      ORDER BY available_at LIMIT 1 FOR UPDATE SKIP LOCKED
    ) UPDATE jobs j SET status='running', attempts=attempts+1, progress=0,
      lease=gen_random_uuid(), lease_until=now()+interval '30 seconds', updated_at=now()
      FROM candidate c WHERE j.id=c.id RETURNING j.*`);
  return job;
}

async function* chunks(db: PoolClient, job: Job) {
  const hash = createHash('sha256');
  let offset = 0;
  while (true) {
    const { rows } = await db.query(`SELECT data FROM import_inputs
      WHERE job_id=$1 AND ordinal>=$2 ORDER BY ordinal LIMIT 16`, [job.id, offset]);
    if (!rows.length) break;
    for (const { data } of rows) {
      offset++;
      hash.update(data);
      yield data;
    }
  }
  if (hash.digest('hex') !== job.input_digest) throw new RowError(0, 'digest');
}

async function stage(db: PoolClient, job: Job, batch: ImportEntry[]) {
  if (job.mode === 'update') {
    const { rows } = await db.query(`SELECT id FROM entries WHERE collection_id=$1
      AND id=ANY($2::uuid[]) AND deleted_at IS NULL`, [job.collection_id, batch.map(row => row.id)]);
    const found = new Set(rows.map(row => row.id));
    const missing = batch.findIndex(row => !found.has(row.id));
    if (missing >= 0) throw new RowError(job.progress + missing + 1, 'id');
  }
  await db.query(`INSERT INTO import_rows (job_id,ordinal,payload)
    SELECT $1,$2::int+n,payload FROM unnest($3::text[]) WITH ORDINALITY AS r(payload,n)`,
    [job.id, job.progress, batch.map(row => JSON.stringify(row))]);
  job.progress += batch.length;
  batch.length = 0;
}

async function validate(db: PoolClient, job: Job) {
  const { rows: [item] } = await db.query('SELECT content_revision, policy_revision FROM collections WHERE id=$1', [job.collection_id]);
  const hash = createHash('sha256');
  const batch: ImportEntry[] = [];
  for await (const row of interchange(chunks(db, job), job)) {
    hash.update(JSON.stringify(row) + '\n');
    batch.push(row);
    if (batch.length >= 200) await stage(db, job, batch);
  }
  if (batch.length) await stage(db, job, batch);
  const saved = await db.query(`UPDATE jobs SET status='preview', digest=$3, total=$4, progress=$4,
    revision=$5, policy_revision=$6, updated_at=clock_timestamp(), lease=NULL, lease_until=NULL
    WHERE ${owned}`, [job.id, job.lease, hash.digest('hex'), job.progress, item.content_revision, item.policy_revision]);
  if (!saved.rowCount) throw new LeaseLost();
}

type ReviewedJob = Job & { digest: string };

const heartbeatMs = 5000;

async function renew(db: Pool | PoolClient, job: Job) {
  const result = await db.query<{ lease_until: Date }>(`UPDATE jobs SET progress=$3, lease_until=clock_timestamp()+interval '30 seconds'
    WHERE ${owned} RETURNING lease_until`, [job.id, job.lease, job.progress]);
  if (!result.rowCount) throw new LeaseLost();
  return result.rows[0].lease_until;
}

async function apply(pool: Pool, sessions: SessionStore, job: ReviewedJob, heartbeat: NodeJS.Timeout) {
  const actor = { id: job.actor_id, sessionId: job.session_id };
  const previous = await loadPolicy(pool, job.collection_id, actor.id);
  if (!previous) throw new AdminError(404);
  await writeCollection(sessions, actor, {
    role: 'admin', previous, ...reviewedRevisions(job),
    async prepare({ db, item }) {
      await lockBatch(db, actor, item.id, job);
      // The pool heartbeat would now block behind our own row lock.
      clearInterval(heartbeat);
      const lease = await db.query(`SELECT FROM jobs WHERE ${owned} AND session_id=$3`,
        [job.id, job.lease, actor.sessionId]);
      if (!lease.rowCount) throw new LeaseLost();
    },
    commit: ({ db }) => applyRows(db, job),
  });
}

async function applyRows(db: PoolClient, job: ReviewedJob) {
  const hash = createHash('sha256');
  let nextHeartbeat = performance.now() + heartbeatMs;
  while (job.progress < job.total) {
    const { rows } = await db.query(`SELECT payload FROM import_rows WHERE job_id=$1
      AND ordinal>$2 ORDER BY ordinal LIMIT 200`, [job.id, job.progress]);
    if (!rows.length) throw new RowError(0, 'digest');
    for (const { payload } of rows) {
      hash.update(payload + '\n');
      const entry: ImportEntry = JSON.parse(payload);
      await saveEntry(db, { cid: job.collection_id, eid: entry.id ?? null, owner: job.actor_id }, entry, entry.terms);
      job.progress++;
      if (performance.now() >= nextHeartbeat) {
        job.renewedUntil = await renew(db, job);
        nextHeartbeat = performance.now() + heartbeatMs;
      }
    }
  }
  if (job.progress !== job.total || hash.digest('hex') !== job.digest) throw new RowError(0, 'digest');
  await db.query('UPDATE collections SET content_revision=content_revision+1 WHERE id=$1', [job.collection_id]);
  await db.query(`INSERT INTO audit_events (actor_id,collection_id,action,revision,new_policy,correlation_id)
    VALUES ($1,$2,'entry-import',$3,$4,$5)`,
    [job.actor_id, job.collection_id, job.revision + 1, { mode: job.mode, count: job.total, digest: job.digest }, job.id]);
  const result = await db.query(`UPDATE jobs SET status='succeeded', progress=total,
    updated_at=clock_timestamp(), lease=NULL, lease_until=NULL WHERE ${owned}`, [job.id, job.lease]);
  if (!result.rowCount) throw new LeaseLost();
}

export function importWorker(db: Pool, env: NodeJS.ProcessEnv) {
  if (localOrigin(env)) return () => runImport(db, new LocalSessions(db));
  const login = configureLogin(env);
  if (!login) throw Error('Authentication configuration required');
  const sessions = new Sessions(db, login);
  return () => runImport(db, sessions);
}

export async function runImport(db: Pool, sessions: SessionStore) {
  await cleanup(db);
  const job = await claim(db);
  if (!job) return false;
  if (job.attempts > 3) {
    await db.query(`UPDATE jobs SET status='retryable', lease=NULL, lease_until=NULL, updated_at=now()
      WHERE ${owned}`, [job.id, job.lease]);
    return true;
  }
  const heartbeat = setInterval(() => renew(db, job).catch(() => {}), heartbeatMs);
  try {
    if (job.digest !== null) await apply(db, sessions, job, heartbeat);
    else await transaction(db, client => validate(client, job));
  } catch (error) {
    if (!(error instanceof LeaseLost)) {
      const bad = error instanceof RowError;
      const paused = error instanceof AuthorizationRequired || error instanceof ConfirmationRequired ||
        error instanceof SessionEnded || (error instanceof AdminError && error.status !== 409);
      let status = job.attempts >= 3 ? 'retryable' : 'queued';
      if (bad || error instanceof AdminError) status = 'failed';
      if (paused) status = 'paused';
      // Rollback also undoes in-transaction renewals. Honor their database deadline
      // only while the same lease still owns the running job.
      await db.query(`UPDATE jobs SET status=$3, error_row=$4, error_field=$5, lease=NULL, lease_until=NULL,
        available_at=clock_timestamp()+make_interval(secs=>attempts*5), updated_at=clock_timestamp()
        WHERE ${claimed} AND greatest(lease_until, $6::timestamptz)>clock_timestamp()`,
        [job.id, job.lease, status, bad ? error.row : null, bad ? error.field : null, job.renewedUntil]);
    }
  } finally {
    clearInterval(heartbeat);
  }
  return true;
}
