import { createHash } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { interchange, RowError, type ImportEntry, type Options } from './interchange.js';
import { transaction } from './transaction.js';
import { approvedBatch, importExpired, lockBatch, reviewedRevisions, type Batch } from './import-approval.js';
import { writeCollection } from './write-auth.js';
import { AdminError, loadPolicy } from './administration.js';
import { saveEntry } from './publication.js';
import { configureLogin, localOrigin } from './login.js';
import { LocalSessions } from './local-sessions.js';
import { Sessions } from './sessions.js';
import { AuthorizationRequired, ConfirmationRequired, SessionEnded, type SessionStore } from './session-store.js';
import { workerLease, LeaseLost, heartbeatMs, type Claim } from './worker-lease.js';

const imports = workerLease({ table: 'jobs', filter: "kind='import'", onClaim: 'updated_at=clock_timestamp()' });

type Job = Claim & Options & Batch & {
  session_id: string; input_digest: string;
  renewedUntil?: Date;
};

// Retain the receipt and submission key even after removing the private input.
async function cleanup(db: Pool) {
  await db.query(`
    WITH due AS (
      SELECT id FROM jobs j WHERE kind='import' AND status NOT IN ('queued','running')
        AND cleaned_at IS NULL AND ${importExpired}
      ORDER BY updated_at LIMIT 10 FOR UPDATE SKIP LOCKED
    ), inputs AS (DELETE FROM import_inputs WHERE job_id IN (SELECT id FROM due)),
    staged AS (DELETE FROM import_rows WHERE job_id IN (SELECT id FROM due))
    UPDATE jobs SET cleaned_at=now(), status=CASE WHEN status IN ('succeeded','failed') THEN status ELSE 'expired' END
    WHERE id IN (SELECT id FROM due)`);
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

async function validate(db: PoolClient, job: Job, signal: AbortSignal) {
  const { rows: [item] } = await db.query('SELECT content_revision, policy_revision FROM collections WHERE id=$1', [job.collection_id]);
  const hash = createHash('sha256');
  const batch: ImportEntry[] = [];
  for await (const row of interchange(chunks(db, job), job, job.collection_id)) {
    signal.throwIfAborted();
    hash.update(JSON.stringify(row) + '\n');
    batch.push(row);
    if (batch.length >= 200) await stage(db, job, batch);
  }
  signal.throwIfAborted();
  if (batch.length) await stage(db, job, batch);
  await imports.complete(db, job, "status='preview', updated_at=clock_timestamp()", {
    digest: hash.digest('hex'), total: job.progress, progress: job.progress,
    revision: item.content_revision, policy_revision: item.policy_revision,
  });
}

type ReviewedJob = Job & { digest: string };

async function apply(pool: Pool, sessions: SessionStore, job: ReviewedJob, stopHeartbeat: () => void) {
  const actor = { id: job.actor_id, sessionId: job.session_id };
  const previous = await loadPolicy(pool, job.collection_id, actor.id);
  if (!previous) throw new AdminError(404);
  await writeCollection(sessions, actor, {
    role: 'admin', previous, ...reviewedRevisions(job),
    async prepare({ db, item, authority }) {
      const live = await lockBatch(db, actor, item.id, job);
      // The pool heartbeat would now block behind our own row lock.
      stopHeartbeat();
      const lease = await db.query(`SELECT FROM jobs WHERE ${imports.owned} AND session_id=$3`,
        [job.id, job.lease, actor.sessionId]);
      if (!lease.rowCount) throw new LeaseLost();
      if (live.approval_marker !== approvedBatch(actor, live, authority.authorizationRevision)) {
        throw new ConfirmationRequired();
      }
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
      await saveEntry(db, { cid: job.collection_id, eid: entry.id ?? null, owner: job.actor_id }, entry, entry.terms, { imported: true });
      job.progress++;
      if (performance.now() >= nextHeartbeat) {
        job.renewedUntil = await imports.renew(db, job);
        nextHeartbeat = performance.now() + heartbeatMs;
      }
    }
  }
  if (job.progress !== job.total || hash.digest('hex') !== job.digest) throw new RowError(0, 'digest');
  await db.query('UPDATE collections SET content_revision=content_revision+1 WHERE id=$1', [job.collection_id]);
  await db.query(`INSERT INTO audit_events (actor_id,collection_id,action,revision,new_policy,correlation_id)
    VALUES ($1,$2,'entry-import',$3,$4,$5)`,
    [job.actor_id, job.collection_id, job.revision + 1, { mode: job.mode, count: job.total, digest: job.digest }, job.id]);
  await imports.complete(db, job, "status='succeeded', progress=total, updated_at=clock_timestamp()");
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
  const job = await imports.claim<Job>(db);
  if (!job) return false;
  try {
    if (job.exhausted) {
      await imports.fail(db, job, { status: 'retryable', updates: 'updated_at=clock_timestamp()' });
    } else {
      await processImport(db, sessions, job);
    }
  } catch (error) {
    if (!(error instanceof LeaseLost)) throw error;
  }
  return true;
}

async function processImport(db: Pool, sessions: SessionStore, job: Job) {
  const { stop: stopHeartbeat, signal } = imports.heartbeat(db, job);
  try {
    if (job.digest !== null) await apply(db, sessions, job, stopHeartbeat);
    else await transaction(db, client => validate(client, job, signal));
  } catch (error) {
    if (error instanceof LeaseLost) throw error;
    const isRowError = error instanceof RowError;
    const paused = error instanceof AuthorizationRequired || error instanceof ConfirmationRequired ||
      error instanceof SessionEnded || (error instanceof AdminError && error.status !== 409);
    await imports.fail(db, job, {
      status: paused ? 'paused' : isRowError || error instanceof AdminError ? 'failed' : imports.retryStatus(job, 'retryable'),
      renewedUntil: job.renewedUntil,
      updates: 'updated_at=clock_timestamp()',
      fields: { error_row: isRowError ? error.row : null, error_field: isRowError ? error.field : null },
    });
  } finally {
    stopHeartbeat();
  }
}
