import assert from 'node:assert/strict';
import { before, beforeEach, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { Client, Pool } from 'pg';
import { startDatabase } from '../support/service.js';
import { workerLease, LeaseLost } from '../dist/worker-lease.js';

const queue = workerLease({ table: 'jobs', filter: "kind='import'", onClaim: 'updated_at=clock_timestamp()' });
let db, other;
before(async t => {
  t.after(() => Promise.all([other?.end(), db?.end()]));
  const { ownerUrl: connectionString } = await startDatabase(t);
  db = new Pool({ connectionString, statement_timeout: 3000 });
  other = new Client({ connectionString });
  await other.connect();
  await db.query(`CREATE TABLE jobs (
    id text PRIMARY KEY, kind text DEFAULT 'import', status text DEFAULT 'queued',
    attempts int DEFAULT 0, progress int DEFAULT 9, lease uuid, lease_until timestamptz,
    available_at timestamptz DEFAULT clock_timestamp(), updated_at timestamptz)`);
});
beforeEach(() => db.query("TRUNCATE jobs; INSERT INTO jobs(id) VALUES ('first')"));

async function state() {
  return (await db.query("SELECT *, clock_timestamp() AS time FROM jobs WHERE id='first'")).rows[0];
}

test('claim skips locks in availability order and only takes due imports or expired attempts', async () => {
  await db.query(`INSERT INTO jobs(id,kind,status,available_at) VALUES
    ('other','other','queued',now()-interval '1 day'), ('done','import','succeeded',now()),
    ('future','import','queued',now()+interval '1 day'), ('last','import','queued',now()-interval '1 minute'),
    ('next','import','queued',now()-interval '2 minutes');
    UPDATE jobs SET available_at=now()-interval '3 minutes' WHERE id='first'`);
  await other.query("BEGIN; SELECT FROM jobs WHERE id='first' FOR UPDATE");
  try {
    assert.equal((await queue.claim(db)).id, 'next');
    assert.equal((await queue.claim(db)).id, 'last');
    assert.equal(await queue.claim(db), undefined);
  } finally {
    await other.query('ROLLBACK');
  }
  const first = await queue.claim(db);
  assert.equal(first.status, 'running');
  assert.equal(first.progress, 0);
  assert.equal(first.attempts, 1);
  assert.ok(first.updated_at);
  assert.ok(Math.abs(first.lease_until - (await state()).time - 30000) < 1000);
  await db.query("UPDATE jobs SET lease_until=clock_timestamp() WHERE id='first'");
  const winners = (await Promise.all([queue.claim(db), queue.claim(other)])).filter(Boolean);
  assert.equal(winners.length, 1);
  assert.notEqual(winners[0].lease, first.lease);
  assert.equal(winners[0].attempts, 2);
});

test('heartbeat reports progress and transaction renewal uses elapsed database time', async () => {
  const job = await queue.claim(db);
  const { stop } = queue.heartbeat(db, job);
  try {
    job.progress = 7;
    await other.query('BEGIN; SELECT now()');
    await delay(5500);
    const live = await state();
    assert.equal(live.progress, 7);
    assert.ok(live.lease_until - job.lease_until >= 4700);
    stop();
    const renewedUntil = await queue.renew(other, job);
    assert.ok(Math.abs(renewedUntil - live.time - 30000) < 1000);
  } finally {
    stop();
    await other.query('ROLLBACK');
  }
  const stopped = await state();
  job.progress++;
  await delay(5100);
  const after = await state();
  assert.equal(after.progress, stopped.progress);
  assert.deepEqual(after.lease_until, stopped.lease_until);
});

async function assertUnchanged({ exhausted, ...claim }) {
  const { time, ...saved } = await state();
  assert.deepEqual(saved, claim);
}

test('expired and replaced workers cannot renew or complete', async () => {
  const job = await queue.claim(db);
  await db.query('UPDATE jobs SET lease_until=clock_timestamp()');
  const stale = async () => {
    await assert.rejects(queue.renew(db, job), LeaseLost);
    await assert.rejects(queue.complete(db, job, "status='preview'"), LeaseLost);
  };
  await stale();
  const next = await queue.claim(other);
  job.progress = 42;
  await stale();
  await assertUnchanged(next);
  await queue.complete(db, next, "status='preview'");
  const done = await state();
  assert.equal(done.status, 'preview');
  assert.equal(done.lease, null);
  assert.equal(done.lease_until, null);
});

test('rolled-back renewal extends only the same running attempt’s error window', async () => {
  const job = await queue.claim(db);
  await db.query("UPDATE jobs SET lease_until=clock_timestamp()+interval '500 milliseconds'");
  await other.query('BEGIN');
  const renewedUntil = await queue.renew(other, job);
  await other.query('ROLLBACK');
  await delay(550);
  const pause = until => queue.fail(db, job, { status: 'paused', renewedUntil: until });
  const expired = await state();
  assert.ok(expired.lease_until < expired.time && expired.time < renewedUntil);
  await assert.rejects(queue.complete(db, job, "status='succeeded'"), LeaseLost);
  await assert.rejects(pause(expired.lease_until), LeaseLost);
  await pause(renewedUntil);
  const paused = await state();
  assert.equal(paused.status, 'paused');
  assert.equal(paused.lease, null);
  assert.equal(paused.lease_until, null);
});

test('a replacement token invalidates the rolled-back deadline', async () => {
  const job = await queue.claim(db);
  await other.query('BEGIN');
  const renewedUntil = await queue.renew(other, job);
  await other.query('ROLLBACK');
  await db.query('UPDATE jobs SET lease_until=clock_timestamp()');
  const next = await queue.claim(db);
  await assert.rejects(queue.fail(db, job, { status: 'paused', renewedUntil }), LeaseLost);
  await assertUnchanged(next);
});

test('transient errors wait five then ten seconds and exhaust on attempt three', async () => {
  for (const seconds of [5, 10, 0]) {
    const job = await queue.claim(db);
    assert.equal(job.exhausted, false);
    await queue.fail(db, job, { status: queue.retryStatus(job, 'retryable') });
    const saved = await state();
    assert.equal(saved.lease, null);
    assert.equal(saved.lease_until, null);
    assert.equal(await queue.claim(other), undefined);
    if (!seconds) {
      assert.equal(saved.status, 'retryable');
      assert.equal(saved.attempts, 3);
      break;
    }
    assert.equal(saved.status, 'queued');
    assert.ok(Math.abs(saved.available_at - saved.time - seconds * 1000) < 500);
    await db.query('UPDATE jobs SET available_at=clock_timestamp()');
  }
});

test('abandoned third attempt can only record exhaustion', async () => {
  await db.query('UPDATE jobs SET attempts=2');
  const third = await queue.claim(db);
  assert.equal(third.exhausted, false);
  await db.query('UPDATE jobs SET lease_until=clock_timestamp()');
  const recovery = await queue.claim(other);
  assert.equal(recovery.exhausted, true);
  assert.equal(recovery.attempts, 3);
  await queue.fail(db, recovery, { status: queue.retryStatus(recovery, 'retryable') });
  assert.equal((await state()).status, 'retryable');
  assert.equal(await queue.claim(db), undefined);
});

test('a renewal waiting on an unchanged locked row cannot revive an expired lease', async () => {
  const job = await queue.claim(db);
  await db.query("UPDATE jobs SET lease_until=clock_timestamp()+interval '500 milliseconds'");
  await other.query('BEGIN; SELECT FROM jobs FOR UPDATE');
  const result = assert.rejects(queue.renew(db, job), LeaseLost);
  await delay(600);
  await other.query('COMMIT');
  await result;
  assert.equal((await queue.claim(other)).attempts, 2);
});

test('a heartbeat signals lost ownership and stops renewing', async () => {
  const job = await queue.claim(db);
  const heartbeat = queue.heartbeat(db, job);
  try {
    await db.query('UPDATE jobs SET lease=gen_random_uuid()');
    await delay(5500);
    assert.throws(() => heartbeat.signal.throwIfAborted(), LeaseLost);
    await db.query('UPDATE jobs SET lease=$1', [job.lease]);
    job.progress = 13;
    await delay(5100);
    assert.equal((await state()).progress, 0);
  } finally {
    heartbeat.stop();
  }
});
