import { once } from 'node:events';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { cp, mkdtemp, readFile, rm } from 'node:fs/promises';
import { test } from 'node:test';
import { clickAndNavigate } from '../support/navigation.js';
import { release, releaseRoles } from '../support/release.js';
import { chromium } from 'playwright';
import express from 'express';
import { createApp } from '../dist/app.js';
import { importWorker } from '../dist/import-worker.js';
import { exportWorker } from '../dist/export-worker.js';
import { reportActivity } from '../dist/activity.js';
import { httpsFixture, login } from '../support/login.js';
import { docker } from '../support/service.js';

test('owner migrations and runtime grants can be replayed without granting DDL or access to other queues', async t => {
  const { owner, web, worker, activity, claims, sql, url } = await release(t);
  for (const role of releaseRoles) {
    if (role === 'claims') continue;
    await sql('-c', `CREATE ROLE signpuddle_${role} LOGIN PASSWORD 'synthetic'`);
  }
  await sql('-c', 'CREATE DATABASE signpuddle OWNER signpuddle_owner');
  const production = url('owner').replaceAll('signpuddle_test', 'signpuddle');
  execFileSync(process.execPath, ['dist/migrate.js'], { env: { DATABASE_URL: production } });
  const grantRuntime = () => sql('-d', 'signpuddle', '-c', 'SET ROLE signpuddle_owner', '-f', '/tmp/deploy/runtime.sql');
  await grantRuntime();
  assert.equal(await sql('-d', 'signpuddle', '-Atc', `SELECT to_regrole('signpuddle_claims') IS NULL
    AND has_table_privilege('signpuddle_web','public_entries','SELECT')`), 't');
  await sql('-c', "CREATE ROLE signpuddle_claims LOGIN PASSWORD 'synthetic'");
  await grantRuntime();
  assert.equal(await sql('-d', 'signpuddle', '-Atc',
    "SELECT has_table_privilege('signpuddle_claims','claim_bindings','INSERT')"), 't');
  for (const [prefix, other] of [['signpuddle', 'signpuddle_test'], ['signpuddle_test', 'signpuddle']]) {
    for (const role of releaseRoles) {
      assert.equal(await sql('-Atc', `SELECT has_database_privilege('${prefix}_${role}', '${other}', 'CONNECT')`), 'f');
    }
  }
  await owner.query(await readFile('db/demo.sql', 'utf8'));
  const denied = query => assert.rejects(query, { code: '42501' });
  for (const db of [web, worker, activity]) {
    await denied(db.query('CREATE TABLE extra (id int)'));
    await denied(db.query('DELETE FROM schema_migrations'));
    await denied(db.query('SELECT * FROM local_accounts'));
    await denied(db.query('SELECT * FROM claim_bindings'));
    await denied(db.query('INSERT INTO claim_bindings DEFAULT VALUES'));
    await denied(db.query('SELECT * FROM legacy_entry_owners'));
    await denied(db.query('INSERT INTO legacy_entry_owners DEFAULT VALUES'));
    await denied(db.query('SELECT * FROM legacy_entry_transfers'));
    await denied(db.query('INSERT INTO legacy_entry_transfers DEFAULT VALUES'));
    await denied(db.query('SELECT owner_digest FROM migration_items'));
  }
  await web.query('UPDATE partner_sessions SET authorization_revision=1 WHERE false');
  await web.query('SELECT fields FROM collection_settings_forms');
  await web.query('DELETE FROM partner_choices WHERE false');
  await denied(web.query('UPDATE partner_choices SET expires_at=now()'));
  await web.query('UPDATE collection_creation_forms SET fields=fields WHERE false');
  await web.query('SELECT * FROM unassigned_entry_references');
  await web.query('UPDATE assignable_entries SET owner_id=NULL WHERE false');
  for (const db of [worker, activity, claims]) {
    await denied(db.query('UPDATE partner_sessions SET authorization_revision=1'));
    await denied(db.query('SELECT fields FROM collection_settings_forms'));
    await denied(db.query('SELECT * FROM partner_choices'));
    await denied(db.query('SELECT fields FROM collection_creation_forms'));
    await denied(db.query('SELECT * FROM unassigned_entry_references'));
    await denied(db.query('UPDATE assignable_entries SET owner_id=NULL'));
  }
  await claims.query('SELECT * FROM claim_bindings');
  await denied(claims.query('UPDATE claim_bindings SET evidence=username'));
  await denied(claims.query('DELETE FROM claim_bindings'));
  await denied(claims.query('SELECT * FROM partner_sessions'));
  await denied(claims.query('SELECT * FROM local_accounts'));
  await denied(claims.query('UPDATE entries SET attribution=NULL'));
  await denied(claims.query('DELETE FROM collection_grants'));
  await web.query('SELECT * FROM public_entries');
  await worker.query('SELECT * FROM exports FOR UPDATE');
  await activity.query('SELECT * FROM activity_reports FOR UPDATE');
  for (const db of [web, worker]) {
    await denied(db.query('UPDATE entries SET owner_id=created_by'));
    await denied(db.query('UPDATE jobs SET actor_id=actor_id'));
    await denied(db.query('UPDATE exports SET collection_id=collection_id'));
  }
  await web.query('UPDATE jobs SET approval_marker=NULL WHERE false');
  await worker.query('SELECT approval_marker FROM jobs');
  await denied(worker.query('UPDATE jobs SET approval_marker=NULL'));
  await denied(web.query('SELECT data FROM import_inputs'));
  await denied(activity.query('SELECT * FROM partner_sessions'));
  await denied(activity.query('SELECT * FROM login_windows'));
  await denied(worker.query('SELECT * FROM login_windows'));
  await denied(web.query('SELECT * FROM activity_reports'));
  await denied(worker.query('SELECT * FROM drafts'));
  await denied(worker.query('INSERT INTO activity_events DEFAULT VALUES'));
  await assert.rejects(sql('-d', 'health_test', '-f', '/tmp/deploy/runtime.sql'));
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
  await page.goto(origin + '/en/collections/' + cid);
  await clickAndNavigate(page.getByRole('button', { name: 'Save for this visit' }));
  await page.getByRole('button', { name: 'Remove from this visit' }).waitFor();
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

async function restore(t, { root, container, sql, url, web }, cid) {
  await web.query(`INSERT INTO login_windows VALUES ('reader', 'state', gen_random_uuid(), now() + interval '10 minutes')`);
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
  const visits = db => sql('-d', db, '-Atc', 'SELECT count(*) FROM visit_bookmarks');
  assert.equal(await visits('signpuddle_test'), '1');
  assert.equal(await visits('signpuddle_test_restore'), '0');
  const windows = db => sql('-d', db, '-Atc', 'SELECT count(*) FROM login_windows');
  assert.equal(await windows('signpuddle_test'), '1');
  assert.equal(await windows('signpuddle_test_restore'), '0');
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

  // Backups taken before migration 026 have no active window table.
  await sql('-c', 'ALTER DATABASE signpuddle_test_restore RENAME TO restored_current');
  await sql('-c', 'CREATE DATABASE signpuddle_test_restore OWNER signpuddle_test_owner');
  await docker('exec', container, 'pg_dump', '-U', 'signpuddle_test_owner', '-Fc', '-T', 'login_windows',
    '-f', '/tmp/earlier.dump', 'signpuddle_test');
  await docker('exec', container, 'sh', '/tmp/restore', 'staging', '/tmp/earlier.dump');
  assert.equal(await sessions('signpuddle_test_restore'), '0');
}

test('offline release check binds the proposed Login client and rejects premature claim delivery', () => {
  const www = {
    issuer: 'https://login.signwriting.org',
    client: {
      id: 'signpuddle-www', secret: 'synthetic-www-private-client-secret-0001', site: 'www.signpuddle.org',
      redirectUri: 'https://www.signpuddle.org/auth/callback', postLogoutUri: 'https://www.signpuddle.org/signed-out',
      backchannelLogoutUri: 'http://127.0.0.1:3200/oidc/backchannel-logout',
    },
  };
  const apex = {
    issuer: www.issuer,
    client: {
      id: 'signpuddle', secret: 'synthetic-apex-private-client-secret-0001', site: 'signpuddle.org',
      redirectUri: 'https://signpuddle.org/auth/callback', postLogoutUri: 'https://signpuddle.org/signed-out',
      backchannelLogoutUri: www.client.backchannelLogoutUri,
    },
  };
  const staging = {
    issuer: 'https://login-test.signwriting.org',
    client: {
      id: 'signpuddle-test', secret: 'synthetic-staging-private-client-secret-0001', site: 'test.signpuddle.org',
      redirectUri: 'https://test.signpuddle.org/auth/callback', postLogoutUri: 'https://test.signpuddle.org/signed-out',
      backchannelLogoutUri: 'http://127.0.0.1:4201/oidc/backchannel-logout',
    },
  };
  const check = (registration, client = {}, issuer = registration.issuer, port) => {
    const stage = registration === staging;
    const result = spawnSync('deploy/start', [stage ? 'staging' : 'production', 'verify-registration'], {
      env: {
        PATH: process.env.PATH, SIGNPUDDLE_ORIGIN: 'https://' + registration.client.site,
        OIDC_CLIENT_SECRET: registration.client.secret, SIGNPUDDLE_PORT: port ?? (stage ? '4201' : '3200'),
      },
      input: JSON.stringify({ issuer, client: { ...registration.client, ...client } }), encoding: 'utf8',
    });
    assert.doesNotMatch(result.stdout + result.stderr, /synthetic/);
    return result.status;
  };
  for (const registration of [www, apex, staging]) {
    assert.equal(check(registration), 0);
    assert.equal(check(registration, { receiveClaims: true }), 1);
    assert.equal(check(registration, { backchannelLogoutUri: 'https://' + registration.client.site + '/oidc/backchannel-logout' }), 1);
  }
  for (const field of ['id', 'secret', 'site', 'redirectUri', 'postLogoutUri']) {
    assert.equal(check(www, { [field]: apex.client[field] }), 1, field);
    assert.equal(check(staging, { [field]: www.client[field] }), 1, field);
  }
  for (const port of ['0', '65536']) {
    assert.equal(check(www, { backchannelLogoutUri: `http://127.0.0.1:${port}/oidc/backchannel-logout` }, www.issuer, port), 1);
  }
  assert.equal(check({ ...www, client: { ...www.client, secret: 'synthetic-too-short' } }), 1);
  assert.equal(check(www, {}, staging.issuer), 1);
  assert.equal(check(www, { redirectUri: www.client.redirectUri + '?next=/' }), 1);
});

test('www sign-in accepts only www Site Grants and private logout for the registered audience', async t => {
  const { web } = await release(t);
  const listen = await httpsFixture(t);
  const issuer = 'https://login.signwriting.org';
  let local;
  const provider = await login(async (host, app) => {
    local = await listen(host, app);
    return issuer;
  }, '127.0.0.2', 'signpuddle-www');
  const request = fetch;
  t.mock.method(globalThis, 'fetch', (url, options) => {
    const target = new URL(url);
    assert.equal(target.origin, issuer);
    assert.equal(options.redirect, 'manual');
    const headers = new Headers(options.headers);
    assert.equal(headers.has('cf-access-client-secret'), false);
    return request(local + target.pathname, options);
  });
  const app = express();
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server[Symbol.asyncDispose]());
  const port = server.address().port;
  const base = 'http://127.0.0.1:' + port;
  const env = { SIGNPUDDLE_ORIGIN: 'https://www.signpuddle.org', OIDC_CLIENT_SECRET: 'synthetic-secret', SIGNPUDDLE_PORT: String(port) };
  app.use((req, _res, next) => {
    if (req.path !== '/oidc/backchannel-logout') req.headers.host = 'www.signpuddle.org';
    next();
  });
  app.use(createApp(web, env));
  const get = (path, cookie = '') => request(base + path, { headers: { cookie }, redirect: 'manual' });
  async function signIn(site) {
    provider.response.profile = { site_grants: [{ site, scope: 'global', role: 'admin' }] };
    provider.response.claims = { sid: site };
    const start = await get('/auth/sign-in');
    const authorize = new URL(start.headers.get('location'));
    assert.equal(authorize.origin, issuer);
    assert.equal(authorize.searchParams.get('client_id'), 'signpuddle-www');
    assert.equal(authorize.searchParams.get('redirect_uri'), 'https://www.signpuddle.org/auth/callback');
    const redirect = await request(local + authorize.pathname + authorize.search, { redirect: 'manual' });
    const callback = new URL(redirect.headers.get('location'));
    const result = await get(callback.pathname + callback.search, start.headers.get('set-cookie').split(';')[0]);
    assert.equal(result.status, 303);
    const cookie = result.headers.getSetCookie().find(value => value.startsWith('__Host-signpuddle='));
    assert.doesNotMatch(cookie, /Domain=/i);
    return cookie.split(';')[0];
  }
  assert.equal((await get('/en/collections/new', await signIn('signpuddle.org'))).status, 403);
  const cookie = await signIn('www.signpuddle.org');
  assert.equal((await get('/en/collections/new', cookie)).status, 200);
  const deliver = (claims, headers) => request(base + '/oidc/backchannel-logout', {
    method: 'POST', headers, body: new URLSearchParams({ logout_token: provider.logoutToken('www.signpuddle.org', claims) }),
  });
  assert.equal((await deliver({}, { 'x-forwarded-host': 'www.signpuddle.org' })).status, 404);
  assert.equal((await deliver({ aud: 'signpuddle' })).status, 400);
  assert.equal((await get('/auth/session', cookie)).status, 200);
  assert.equal((await deliver({})).status, 200);
  assert.equal((await get('/auth/session', cookie)).status, 401);
});
