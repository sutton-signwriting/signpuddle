import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { before, beforeEach, test } from 'node:test';
import express from 'express';
import { Pool } from 'pg';
import { reportActivity } from '../dist/activity.js';
import { httpsFixture } from '../support/login.js';
import { startDatabase } from '../support/service.js';

let db, registration, respond;
const requests = [];
const totals = new Map();
const run = (time = '2026-01-01') => reportActivity(db, registration, () => new Date(time));

before(async t => {
  t.after(() => db?.end());
  const { ownerUrl } = await startDatabase(t);
  execFileSync(process.execPath, ['dist/migrate.js'], { env: { DATABASE_URL: ownerUrl } });
  db = new Pool({ connectionString: ownerUrl });
  await db.query(await readFile('db/demo.sql', 'utf8'));
  await db.query(`INSERT INTO entries (collection_id, sign) SELECT collection_id, sign FROM entries LIMIT 1`);
  const listen = await httpsFixture(t);
  const app = express();
  app.post('/api/activity-telemetry', express.json({ limit: 4096 }), (req, res) => {
    requests.push(req.body);
    if (req.headers.authorization !== 'Bearer ' + 'a'.repeat(64)) return res.sendStatus(401);
    if (req.body.site !== 'synthetic.test') return res.sendStatus(403);
    if (!['BR', 'BR-SP'].includes(req.body.geographicCode)) return res.sendStatus(422);
    totals.set(req.body.geographicCode, req.body.count);
    respond(res);
  });
  registration = { issuer: await listen('127.0.0.1', app), site: 'synthetic.test', token: 'a'.repeat(64) };
});

beforeEach(async () => {
  requests.length = 0;
  totals.clear();
  respond = res => res.sendStatus(204);
  await db.query(`TRUNCATE activity_events, activity_reports;
    INSERT INTO activity_events (entry_id,date,country)
      SELECT id,'2025-12-01','BR' FROM entries ORDER BY id LIMIT 1`);
});

test('replay replaces changed totals and clears vanished groups, counting missing geography locally', async () => {
  await db.query(`INSERT INTO activity_events (entry_id,date,country,region)
    SELECT id,'2025-12-01','BR','BR-SP' FROM entries ORDER BY id OFFSET 1 LIMIT 1`);
  await run();
  assert.deepEqual(Object.fromEntries(totals), { BR: 2, 'BR-SP': 1 });
  await db.query('UPDATE activity_events SET country=NULL, region=NULL WHERE region IS NOT NULL');
  assert.equal((await run()).missingGeography, 1);
  assert.deepEqual(Object.fromEntries(totals), { BR: 1, 'BR-SP': 0 });
  await db.query('DELETE FROM activity_events');
  await run();
  await run();
  assert.deepEqual(Object.fromEntries(totals), { BR: 0, 'BR-SP': 0 });
  assert.equal(requests.length, 5);
});

test('lost acknowledgement, rate limiting and outages replay the same replacement with backoff', async () => {
  respond = res => res.destroy();
  await run();
  await run('2026-01-01T00:00:59Z');
  assert.equal(requests.length, 1);
  respond = res => res.sendStatus(429);
  await run('2026-01-01T00:01Z');
  respond = res => res.sendStatus(503);
  await run('2026-01-01T00:02Z');
  assert.equal(requests.length, 2);
  await run('2026-01-01T00:03Z');
  respond = res => res.sendStatus(204);
  await run('2026-01-01T00:07Z');
  await run('2026-01-02');
  assert.deepEqual(requests, Array(4).fill(requests[0]));
  assert.deepEqual(Object.fromEntries(totals), { BR: 1 });
});

test('a delayed 204 cannot acknowledge a concurrent correction or race its delivery', async () => {
  const held = Promise.withResolvers();
  respond = res => held.resolve(res);
  const first = run();
  const response = await held.promise;
  respond = res => res.sendStatus(204);
  await db.query('DELETE FROM activity_events');
  await run();
  response.sendStatus(204);
  await first;
  assert.equal(requests.length, 1);
  await run();
  assert.deepEqual(requests.map(row => row.count), [1, 0]);
});

for (const [code, problem] of [[401, 'credentials'], [403, 'site'], [422, 'invalid'], [415, 'request']]) {
  test('Login ' + code + ' surfaces ' + problem + ' and waits for operator correction', async () => {
    const config = { ...registration };
    if (code === 401) config.token = 'b'.repeat(64);
    if (code === 403) config.site = 'wrong.test';
    if (code === 422) await db.query("UPDATE activity_events SET country='US'"); // Unknown to this receiver
    if (code === 415) respond = res => res.sendStatus(code);
    const summary = await reportActivity(db, config, () => new Date('2026-01-01'));
    assert.deepEqual(summary.failures, { [problem]: 1 });
    await reportActivity(db, config, () => new Date('2026-01-10'));
    assert.equal(requests.length, 1);
  });
}

test('the timer requires an isolated registration and mode-600 service token, and skips local installs', async t => {
  execFileSync(process.execPath, ['dist/report-activity.js'], { env: { AUTH_MODE: 'local' } });
  const { activityRegistration } = await import('../dist/activity.js');
  const dir = await mkdtemp('/tmp/activity-');
  t.after(() => rm(dir, { recursive: true }));
  const path = dir + '/token';
  const env = { SIGNPUDDLE_ORIGIN: 'https://test.signpuddle.org', ACTIVITY_TOKEN_FILE: path };
  await writeFile(path, registration.token + '\n', { mode: 0o600 });
  assert.deepEqual(activityRegistration(env), {
    issuer: 'https://login-test.signwriting.org', site: 'test.signpuddle.org', token: registration.token,
  });
  const www = { ...env, SIGNPUDDLE_ORIGIN: 'https://www.signpuddle.org' };
  assert.deepEqual(activityRegistration(www), {
    issuer: 'https://login.signwriting.org', site: 'www.signpuddle.org', token: registration.token,
  });
  for (const settings of [
    { OIDC_SITE: 'signpuddle.org' }, { OIDC_CLIENT_ID: 'signpuddle-test' },
    { OIDC_ISSUER: 'https://login-test.signwriting.org' }, { OIDC_CLIENT_SECRET: registration.token },
    { CF_ACCESS_CLIENT_ID: 'id', CF_ACCESS_CLIENT_SECRET: 'secret' },
  ]) assert.throws(() => activityRegistration({ ...www, ...settings }));
  assert.throws(() => activityRegistration({ ...env, CF_ACCESS_REQUIRED: '1' }), /Access/);
  assert.throws(() => activityRegistration({ ...env, CF_ACCESS_CLIENT_ID: 'synthetic-id' }), /Access/);
  const gated = { ...env, CF_ACCESS_REQUIRED: '1', CF_ACCESS_CLIENT_ID: 'synthetic-id', CF_ACCESS_CLIENT_SECRET: 'synthetic-access' };
  assert.throws(() => activityRegistration({ ...gated, SIGNPUDDLE_ORIGIN: 'https://signpuddle.org' }));
  assert.throws(() => activityRegistration({ ...gated, CF_ACCESS_CLIENT_ID: '' }));
  assert.throws(() => activityRegistration({ ...gated, CF_ACCESS_CLIENT_SECRET: registration.token }));
  assert.deepEqual(activityRegistration(gated).access, { id: 'synthetic-id', secret: 'synthetic-access' });
  assert.throws(() => activityRegistration({ ...env, OIDC_SITE: 'signpuddle.org' }));
  assert.throws(() => activityRegistration({ ...env, OIDC_ISSUER: 'https://login.signwriting.org' }));
  await chmod(path, 0o640);
  assert.throws(() => activityRegistration(env));
  await chmod(path, 0o600);
  await writeFile(path, 'wrong');
  assert.throws(() => activityRegistration(env));
});

test('a slow batch backs off from the failure time', async () => {
  let time = new Date('2026-01-01T00:00Z');
  respond = res => {
    time = new Date('2026-01-01T00:02Z');
    res.sendStatus(503);
  };
  await reportActivity(db, registration, () => time);
  await run('2026-01-01T00:02:59Z');
  assert.equal(requests.length, 1);
  await run('2026-01-01T00:03Z');
  assert.equal(requests.length, 2);
});
