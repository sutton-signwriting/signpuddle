import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { cp, mkdtemp, readFile, rm } from 'node:fs/promises';
import { test } from 'node:test';
import { Pool } from 'pg';
import { chromium } from 'playwright';
import express from 'express';
import { createApp } from '../dist/app.js';
import { importWorker } from '../dist/import-worker.js';
import { exportWorker } from '../dist/export-worker.js';
import { reportActivity } from '../dist/activity.js';
import { httpsFixture, login } from '../support/login.js';
import { docker, startDatabase } from '../support/service.js';

async function release(t) {
  const pools = [];
  t.after(() => Promise.all(pools.map(db => db.end())));
  const { ownerUrl, container } = await startDatabase(t);
  const sql = (...args) => docker('exec', container, 'psql', '-X', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', ...args);
  for (const role of ['owner', 'web', 'worker', 'activity']) {
    await sql('-c', `CREATE ROLE signpuddle_test_${role} LOGIN PASSWORD 'synthetic'`);
  }
  await sql('-c', 'CREATE DATABASE signpuddle_test OWNER signpuddle_test_owner');
  const url = role => `postgres://signpuddle_test_${role}:synthetic@127.0.0.1:${new URL(ownerUrl).port}/signpuddle_test`;
  await docker('cp', 'deploy/runtime.sql', container + ':/tmp/runtime.sql');
  for (let i = 0; i < 2; i++) {
    execFileSync(process.execPath, ['dist/migrate.js'], { env: { DATABASE_URL: url('owner') } });
    await sql('-d', 'signpuddle_test', '-c', 'SET ROLE signpuddle_test_owner', '-f', '/tmp/runtime.sql');
  }
  const pool = role => {
    const db = new Pool({ connectionString: url(role) });
    pools.push(db);
    return db;
  };
  const root = await mkdtemp('/tmp/puddle-release-');
  t.after(() => rm(root, { recursive: true }));
  return { owner: pool('owner'), web: pool('web'), worker: pool('worker'), activity: pool('activity'), root, container, sql, url };
}

test('owner migrations and runtime grants can be replayed without granting DDL or access to other queues', async t => {
  const { owner, web, worker, activity, sql } = await release(t);
  await owner.query(await readFile('db/demo.sql', 'utf8'));
  const denied = query => assert.rejects(query, { code: '42501' });
  for (const db of [web, worker, activity]) {
    await denied(db.query('CREATE TABLE extra (id int)'));
    await denied(db.query('DELETE FROM schema_migrations'));
    await denied(db.query('SELECT * FROM local_accounts'));
  }
  await web.query('SELECT * FROM public_entries');
  await worker.query('SELECT * FROM exports FOR UPDATE');
  await activity.query('SELECT * FROM activity_reports FOR UPDATE');
  for (const db of [web, worker]) {
    await denied(db.query('UPDATE jobs SET actor_id=actor_id'));
    await denied(db.query('UPDATE exports SET collection_id=collection_id'));
  }
  await denied(web.query('SELECT data FROM import_inputs'));
  await denied(activity.query('SELECT * FROM partner_sessions'));
  await denied(web.query('SELECT * FROM activity_reports'));
  await denied(worker.query('SELECT * FROM drafts'));
  await denied(worker.query('INSERT INTO activity_events DEFAULT VALUES'));
  await assert.rejects(sql('-d', 'health_test', '-f', '/tmp/runtime.sql'));
});

test('Chromium rehearsal survives restart and key overlap, exchanges Entries and delivers only interactive activity', async t => {
  const { browserSmoke } = await import('../deploy/smoke.mjs');
  const copy = await release(t);
  const { owner, web, worker, activity, root } = copy;
  const listen = await httpsFixture(t);
  const provider = await login(listen, '127.0.0.2');
  provider.response.renew = true;
  provider.response.profile = { locale: 'en' };
  const app = express();
  const origin = await listen('127.0.0.1', app);
  const env = {
    SIGNPUDDLE_ORIGIN: origin, MEDIA_ROOT: root, OIDC_ISSUER: provider.issuer,
    OIDC_CLIENT_ID: 'synthetic', OIDC_CLIENT_SECRET: 'synthetic-secret',
    OIDC_ALLOW_RENEWAL: 'true', PARTNER_TOKEN_KEY: randomBytes(32).toString('base64url'),
  };
  const cid = '00000000-0000-4000-8000-000000000001';
  await owner.query(await readFile('db/demo.sql', 'utf8'));
  await owner.query(`WITH actor AS (INSERT INTO principals (issuer,subject)
    VALUES ($1,'9a3efced-f923-4646-8453-21ea37760e26') RETURNING id)
    INSERT INTO collection_grants (collection_id, principal_id, level, grantor_id, origin)
    SELECT $2, id, 5, id, 'fixture' FROM actor`, [provider.issuer, cid]);
  let current = createApp(web, env);
  app.use('/media', express.static(root + '/public'));
  app.use('/exports', express.static(root + '/exports/live'));
  app.use((req, res) => current(req, res));
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  const run = importWorker(worker, env);
  const publish = exportWorker(worker, root);
  await browserSmoke(page, origin, cid, async phase => {
    if (phase === 'restart') {
      const outgoing = provider.logoutToken('prior');
      provider.rotate(true);
      current = createApp(web, env);
      const { createLocalJWKSet, jwtVerify } = await import('jose');
      const keys = createLocalJWKSet(await (await fetch(provider.metadata.jwks_uri)).json());
      await jwtVerify(outgoing, keys);
      await jwtVerify(provider.logoutToken('next'), keys);
      t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 610000 });
    }
    if (phase === 'preview' || phase === 'apply') assert.equal(await run(), true);
    if (phase === 'apply') {
      while (await publish()) {}
      await restore(t, copy, cid);
    }
  });
  assert.equal(provider.exchanges.length, 1);
  assert.equal(provider.revocations.length, 2);
  const reports = [];
  const receiver = express();
  receiver.post('/api/activity-telemetry', express.json(), (req, res) => {
    reports.push(req.body);
    res.sendStatus(204);
  });
  const registration = { issuer: await listen('127.0.0.3', receiver), site: 'test.signpuddle.org', token: 'synthetic' };
  await reportActivity(activity, registration, () => new Date(Date.now() + 86400000));
  assert.deepEqual(reports.map(row => [row.geographicCode, row.count]), [['BR', 1], ['BR-SP', 1]]);
});

async function restore(t, { root, container, sql, url }, cid) {
  const destination = await mkdtemp('/tmp/puddle-restore-');
  t.after(() => rm(destination, { recursive: true }));
  await docker('exec', container, 'pg_dump', '-U', 'signpuddle_test_owner', '-Fc', '-f', '/tmp/test.dump', 'signpuddle_test');
  await cp(root, destination, { recursive: true, verbatimSymlinks: true });
  await sql('-c', 'CREATE DATABASE signpuddle_test_restore OWNER signpuddle_test_owner');
  await docker('cp', 'deploy/instance', container + ':/tmp/instance');
  await docker('cp', 'deploy/restore', container + ':/tmp/restore');
  await docker('exec', container, 'sh', '/tmp/restore', 'staging', '/tmp/test.dump');
  const sessions = db => sql('-d', db, '-Atc', 'SELECT count(*) FROM partner_sessions');
  assert.equal(await sessions('signpuddle_test'), '1');
  assert.equal(await sessions('signpuddle_test_restore'), '0');
  await sql('-d', 'signpuddle_test_restore', '-c', 'GRANT CONNECT ON DATABASE signpuddle_test_restore TO signpuddle_test_web');
  await rm(destination + '/public', { recursive: true });
  await rm(destination + '/exports/live', { recursive: true });
  execFileSync(process.execPath, ['dist/reconcile-media.js'], {
    env: { DATABASE_URL: url('web') + '_restore', MEDIA_ROOT: destination },
  });
  const entries = '/exports/live/' + cid + '/entries.json';
  assert.ok((await readFile(root + entries)).equals(await readFile(destination + entries)));
  const path = await sql('-d', 'signpuddle_test_restore', '-Atc',
    "SELECT '/public/' || c.id || '/' || media_generation || '/' || m.id || '.png' FROM media m JOIN entries e ON m.entry_id=e.id JOIN collections c ON c.id=e.collection_id");
  assert.ok((await readFile(root + path)).equals(await readFile(destination + path)));
}
