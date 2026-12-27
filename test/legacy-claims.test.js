import { enterAndNavigate, tapAndNavigate } from '../support/navigation.js';
import { assignmentConfirmation } from '../support/reassignment.js';
import { startClaimWorker as runClaimWorker } from '../dist/claim-worker.js';
import { transaction } from '../dist/transaction.js';
import { changeGrant } from '../dist/administration.js';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { before, beforeEach, test } from 'node:test';
import { claimDatabase, pairedServices, staging } from '../support/claims.js';
import express from 'express';
import { Pool } from 'pg';
import { chromium } from 'playwright';
import { createApp } from '../dist/app.js';
import { grantWebAccess } from '../support/login.js';
import { legacySnapshot, ownerExport } from '../support/legacy.js';
import { once } from 'node:events';
import { execFile, spawn } from 'node:child_process';
import { isDeepStrictEqual, promisify } from 'node:util';

const execute = promisify(execFile);

async function reconcile(settings = {}) {
  const env = { DATABASE_URL: pool.options.connectionString, ...claims.env, ...settings };
  const { stdout, stderr } = await execute(process.execPath, ['dist/reconcile-claims.js'], { env });
  assert.equal(stderr, '');
  return JSON.parse(stdout);
}

const issuer = staging.issuer;
const other = 'https://other.synthetic.test';
const claimId = 'aaaaaaaa-0000-4000-8000-000000000018';
const secondId = 'aaaaaaaa-0000-4000-8000-000000000019';
const thirdId = 'aaaaaaaa-0000-4000-8000-000000000020';
const sub = '00000000-0000-4000-8000-000000000018';
let listen, live;
let owner, importer, claims, pool, webUrl;

before(async t => {
  ({ owner, pool, webUrl, importer } = await claimDatabase(t));
  await owner.query(`CREATE ROLE signpuddle_import LOGIN PASSWORD 'synthetic';
    GRANT CONNECT ON DATABASE health_test TO signpuddle_import`);
  await owner.query(await readFile('db/import-grants.sql', 'utf8'));
  ({ listen, stage: claims, live } = await pairedServices(t, pool));
});

beforeEach(async () => {
  await owner.query('TRUNCATE collections, principals CASCADE');
  await owner.query('INSERT INTO principals(issuer,subject) VALUES ($1,$3),($2,$3)', [issuer, other, sub]);
});

function sign(fields = {}) {
  return claims.sign({ sub, legacy_username: 'Secret', claim_id: claimId, ...fields });
}

async function snapshot(t) {
  const fixture = await legacySnapshot(t, importer, 18, 19);
  fixture.source.exec(`UPDATE collections SET public_level=0,registered_level=0;
    INSERT INTO puddleuser VALUES ('sgn18','Secret',3),('sgn18','secret',5),('sgn19',' Secret ',4)`);
  return fixture;
}

async function access(iss = issuer, subject = sub) {
  const { rows } = await owner.query(`SELECT level FROM collection_access(
    (SELECT id FROM principals WHERE issuer=$1 AND subject=$2)) JOIN collections USING(id)
    ORDER BY legacy_sgn`, [iss, subject]);
  return rows.map(row => row.level);
}

test('a signed delivery binds only the exact imported name and issuer, with an evidence-linked audit', async t => {
  const { run } = await snapshot(t);
  await run('--apply');
  assert.deepEqual(await access(), [0, 0]);
  assert.equal(await claims.deliver(sign()), 204);
  assert.deepEqual(await access(), [3, 0]);
  assert.deepEqual(await access(other), [0, 0]);
  const { rows } = await owner.query(`SELECT evidence,revision,new_policy->'grant'->'level' AS level
    FROM audit_events a JOIN claim_bindings b ON b.id=a.binding_id WHERE action='legacy-claim'`);
  assert.deepEqual(rows, [{ evidence: claimId, revision: 2, level: 3 }]);
});

async function signedInContributor(t) {
  await grantWebAccess(owner);
  const web = new Pool({ connectionString: webUrl });
  t.after(() => web.end());
  const { provider } = live;
  provider.response.claims = { sub };
  const siteGrants = [{ site: 'synthetic.test', scope: 'country', country: 'BR', role: 'edit' }];
  provider.response.profile = { sub, site_grants: siteGrants };
  const app = express();
  const origin = await listen('127.0.0.1', app);
  app.use(createApp(web, {
    SIGNPUDDLE_ORIGIN: origin, OIDC_ISSUER: provider.issuer, OIDC_SITE: 'synthetic.test',
    OIDC_CLIENT_ID: 'synthetic', OIDC_CLIENT_SECRET: 'synthetic-secret',
  }));
  const request = (url, cookie = '') => fetch(url, { headers: { cookie }, redirect: 'manual' });
  const start = await request(origin + '/auth/sign-in');
  const redirect = await request(start.headers.get('location'));
  const done = await request(redirect.headers.get('location'), start.headers.get('set-cookie').split(';')[0]);
  assert.equal(done.status, 303);
  const cookie = done.headers.getSetCookie().find(value => value.startsWith('__Host-signpuddle=')).split(';')[0];
  return { provider, origin, request, cookie, siteGrants };
}

test('an existing session gains private Edit then Admin only for its own issuer and Collection', async t => {
  const { run, source } = await snapshot(t);
  source.exec("INSERT INTO puddleuser VALUES ('sgn18','Foreign',5)");
  await run('--apply');
  assert.equal(await claims.deliver(sign({ legacy_username: 'Foreign' })), 204);

  const { provider, origin, request, cookie, siteGrants } = await signedInContributor(t);
  const { rows: [first, second] } = await owner.query('SELECT id FROM collections ORDER BY legacy_sgn');
  const path = origin + '/en/collections/' + first.id;
  assert.equal((await request(origin + '/en/', cookie)).status, 200);
  const cached = async () => (await owner.query("SELECT grant_cache->'grants' AS grants FROM partner_session_status")).rows[0].grants;
  assert.deepEqual(await cached(), siteGrants);
  const policies = async () => (await owner.query(`SELECT id,policy_revision,public_level,registered_level,
    principal_id,level FROM collections LEFT JOIN collection_grants ON collection_id=id ORDER BY id,principal_id`)).rows;
  async function denied(url, session, status) {
    const before = await policies();
    const response = await request(url, session);
    assert.equal(response.status, status);
    const body = await response.text();
    assert.doesNotMatch(body, /Flower|Invented 1[89]|Private phrase|Imaginary author/);
    for (const { principal_id } of before) {
      if (principal_id) assert.ok(!body.includes(principal_id));
    }
    assert.deepEqual(await policies(), before);
  }
  await denied(path, cookie, 404);
  assert.equal(await live.deliver(live.sign({ sub, legacy_username: 'Secret', claim_id: claimId })), 204);
  assert.deepEqual(await access(provider.issuer), [3, 0]);
  assert.match(await (await request(path, cookie)).text(), /Flower/);
  await denied(path + '/admin', cookie, 403);
  const admin = live.sign({ sub, legacy_username: 'secret', claim_id: secondId });
  assert.equal(await live.deliver(admin), 204);
  assert.deepEqual(await access(provider.issuer), [5, 0]);
  assert.equal((await request(path + '/admin', cookie)).status, 200);
  await denied(origin + '/en/collections/' + second.id, cookie, 404);
  await denied(path, '', 404);
  assert.deepEqual(await cached(), siteGrants);
});

test('duplicate deliveries serialize and a different owner or reused proof stays inactive for review', async t => {
  const { run } = await snapshot(t);
  await run('--apply');
  const token = sign();
  assert.deepEqual(await Promise.all([claims.deliver(token), claims.deliver(token)]), [204, 204]);
  const rival = '00000000-0000-4000-8000-000000000019';
  assert.equal(await claims.deliver(sign({ sub: rival })), 409);
  assert.equal(await claims.deliver(sign({ sub: rival, claim_id: secondId })), 409);
  assert.equal(await claims.deliver(sign({ legacy_username: 'secret' })), 409);
  assert.equal(await claims.deliver(sign({ claim_id: thirdId })), 409);
  assert.deepEqual(await access(), [3, 0]);
  assert.deepEqual(await access(issuer, rival), [0, 0]);
  assert.equal((await owner.query("SELECT * FROM audit_events WHERE action='legacy-claim'")).rowCount, 1);
  assert.equal((await owner.query("SELECT * FROM claim_reviews WHERE reason='conflict'")).rowCount, 4);
});

async function startClaimWorker(t) {
  const child = spawn(process.execPath, ['dist/server.js', '--claims'], {
    env: { DATABASE_URL: pool.options.connectionString, ...claims.env, PORT: '0' },
  });
  const closed = once(child, 'close');
  let diagnostics = '';
  child.stderr.on('data', chunk => { diagnostics += chunk; });
  t.after(async () => {
    child.kill();
    await closed;
    assert.equal(diagnostics, '');
  });
  const [startup] = await once(child.stdout, 'data');
  assert.match(startup.toString(), /SignPuddle listening/);
}

async function waitForAccess(expected) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (isDeepStrictEqual(await access(), expected)) return;
    await new Promise(resolve => setTimeout(resolve, 30));
  }
  assert.deepEqual(await access(), expected);
}

test('receiver startup catches missed imports and a resumed publication wakes the worker', async t => {
  const { run, source } = await snapshot(t);
  ownerExport(source)(19, ' Secret ');
  source.exec("UPDATE entries SET sign='invalid' WHERE sgn=19");
  assert.equal(await claims.deliver(sign()), 204);
  assert.equal(await claims.deliver(sign({ legacy_username: ' Secret ', claim_id: secondId })), 204);
  await run('--apply', 18);
  await run('--apply', 19, 2);
  await startClaimWorker(t);
  await waitForAccess([3]);
  await assertTransfers([]);
  assert.deepEqual(await claimHistory(), [{ revision: 2, before: null, after: 3 }]);
  source.exec("UPDATE entries SET sign='AS10011L520x520S10000490x490' WHERE sgn=19");
  await run('--resume', 19);
  await waitForAccess([3, 4]);
  await assertTransfers([{ legacy_sgn: 19, subject: sub, evidence: secondId, revision: 1, legacy_sid: 9 }]);
  assert.deepEqual(await reconcile(), { grants: 0, entries: 0, review: 0 });
});

test('the minute sweep recovers a missed import and resubscribes after database disconnect', async t => {
  const { run, source } = await legacySnapshot(t, importer, 18, 19, 20);
  source.exec(`UPDATE collections SET public_level=0,registered_level=0;
    INSERT INTO puddleuser VALUES ('sgn18','Secret',3),('sgn19','Secret',4),('sgn20','Secret',5)`);
  assert.equal(await claims.deliver(sign()), 204);
  await run('--apply', 18);
  const worker = new Pool({ connectionString: pool.options.connectionString, application_name: 'synthetic-worker' });
  worker.on('error', () => {});
  const disconnect = () => owner.query(`SELECT pg_terminate_backend(pid, 2000) FROM pg_stat_activity
    WHERE application_name='synthetic-worker'`);
  t.after(async () => {
    await disconnect();
    await worker.end();
  });
  t.mock.timers.enable({ apis: ['setInterval'] });
  runClaimWorker(worker, issuer);
  await waitForAccess([3]);
  await disconnect();
  await run('--apply', 19);
  assert.deepEqual(await access(), [3, 0]);
  t.mock.timers.tick(60_000);
  await waitForAccess([3, 4]);
  await run('--apply', 20);
  await waitForAccess([3, 4, 5]);
  assert.equal((await claimHistory()).length, 3);
  assert.deepEqual(await reconcile(), { grants: 0, entries: 0, review: 0 });
});

test('an interrupted worker releases its database wait and catches up on import replay', async t => {
  const { run } = await snapshot(t);
  assert.equal(await claims.deliver(sign()), 204);
  await run('--apply');
  await transaction(owner, async db => {
    await db.query('SELECT id FROM collections FOR UPDATE');
    await startClaimWorker(t);
    await waitForBlocked('signpuddle_claims', 1);
    await waitForBlocked('signpuddle_claims', 0);
    assert.deepEqual(await access(), [0, 0]);
  });
  await run('--resume');
  await waitForAccess([3, 0]);
  assert.deepEqual(await claimHistory(), [{ revision: 2, before: null, after: 3 }]);
});

test('a binding committed after the publication scan wakes catch-up without another delivery', async t => {
  const { run, source } = await snapshot(t);
  ownerExport(source)(18, 'Secret');
  assert.equal(await claims.deliver(sign({ legacy_username: ' Secret ', claim_id: secondId })), 204);
  await owner.query(`CREATE FUNCTION hold_binding() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN PERFORM pg_advisory_xact_lock(35); RETURN NEW; END $$;
    CREATE CONSTRAINT TRIGGER hold_binding AFTER INSERT ON claim_bindings
      DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION hold_binding()`);
  t.after(() => owner.query('DROP FUNCTION hold_binding() CASCADE'));
  let delivery;
  await transaction(owner, async db => {
    await db.query('SELECT pg_advisory_xact_lock(35)');
    delivery = claims.deliver(sign());
    await waitForBlocked('signpuddle_claims', 1);
    await run('--apply');
    await startClaimWorker(t);
    await waitForAccess([0, 4]);
    await assertTransfers([]);
  });
  assert.equal(await delivery, 204);
  await waitForAccess([3, 4]);
  await assertTransfers([{ legacy_sgn: 18, subject: sub, evidence: claimId, revision: 1, legacy_sid: 9 }]);
  assert.equal((await claimHistory()).length, 2);
});

test('local reconciliation requires the paired registration and restricted role, and races safely', async t => {
  const { run, source } = await snapshot(t);
  ownerExport(source)(18, 'Secret');
  assert.equal(await claims.deliver(sign()), 204);
  await run('--apply');
  for (const settings of [
    { SIGNPUDDLE_ORIGIN: undefined }, { OIDC_CLIENT_SECRET: '' }, { AUTH_MODE: 'local' },
    { SIGNPUDDLE_ORIGIN: 'https://signpuddle.org' }, { OIDC_ISSUER: live.provider.issuer },
    { OIDC_CLIENT_ID: 'wrong' }, { DATABASE_URL: importer }, { DATABASE_URL: webUrl },
  ]) {
    await assert.rejects(reconcile(settings), {
      code: 1, stdout: '', stderr: 'Account Claim reconciliation unavailable\n',
    });
  }
  assert.deepEqual(await reconcile(live.env), { grants: 0, entries: 0, review: 0 });
  assert.deepEqual(await access(), [0, 0]);
  await assertTransfers([]);
  assert.deepEqual(await claimHistory(), []);
  let passes;
  await transaction(owner, async db => {
    await db.query('SELECT id FROM collections FOR UPDATE');
    passes = Promise.all([reconcile(), reconcile()]);
    await waitForBlocked('signpuddle_claims', 2);
  });
  assert.deepEqual((await passes).sort((a, b) => a.entries - b.entries), [
    { grants: 0, entries: 0, review: 0 }, { grants: 1, entries: 1, review: 0 },
  ]);
  assert.deepEqual(await access(), [3, 0]);
  await assertTransfers([{ legacy_sgn: 18, subject: sub, evidence: claimId, revision: 1, legacy_sid: 9 }]);
  assert.deepEqual(await claimHistory(), [{ revision: 2, before: null, after: 3 }]);
});

test('backfill after import resolves earlier claims, combining multiple names only within the intended Collection', async t => {
  const { run } = await snapshot(t);
  await owner.query('DELETE FROM principals WHERE issuer=$1', [issuer]);
  assert.equal(await claims.deliver(sign()), 204);
  assert.equal(await claims.deliver(sign({ legacy_username: 'secret', claim_id: secondId })), 204);
  assert.equal(await claims.deliver(sign({ legacy_username: ' Secret ', claim_id: thirdId })), 204);
  await run('--apply', 18);
  assert.equal(await claims.deliver(sign()), 204);
  assert.deepEqual(await access(), [0]);
  assert.deepEqual(await reconcile(), { grants: 2, entries: 0, review: 0 });
  assert.deepEqual(await access(), [5]);
  await run('--apply', 19);
  assert.deepEqual(await reconcile(), { grants: 1, entries: 0, review: 0 });
  assert.deepEqual(await reconcile(), { grants: 0, entries: 0, review: 0 });
  assert.deepEqual(await access(), [5, 4]);
  assert.deepEqual(await access(other), [0, 0]);
  assert.equal((await owner.query("SELECT * FROM audit_events WHERE action='legacy-claim'")).rowCount, 3);
});

async function claimHistory() {
  const { rows } = await owner.query(`SELECT revision,old_policy->'grant'->'level' AS before,
    new_policy->'grant'->'level' AS after FROM audit_events WHERE action='legacy-claim' AND new_policy ? 'grant' ORDER BY revision`);
  return rows;
}

async function setupGrantAdministrator() {
  const { rows: [writer] } = await owner.query('SELECT id FROM principals WHERE issuer=$1', [issuer]);
  const { rows: [admin] } = await owner.query(`INSERT INTO principals(issuer,subject)
    VALUES ($1,gen_random_uuid()) RETURNING id`, [issuer]);
  await owner.query(`INSERT INTO collection_grants(collection_id,principal_id,level,grantor_id,origin)
    SELECT id,$1,5,$1,'creation' FROM collections`, [admin.id]);
  return (sgn, level, whileLocked) => transaction(owner, async db => {
    const { rows: [item] } = await db.query('SELECT * FROM collections WHERE legacy_sgn=$1 FOR UPDATE', [sgn]);
    await changeGrant(db, item, admin.id, writer.id, level, 'grant', { mode: 'oidc', issuer });
    await whileLocked?.();
  });
}

test('Login times out, rejects a substituted receipt and retries with fresh proof after each lease', async t => {
  const { run, source } = await snapshot(t);
  const add = ownerExport(source);
  add(18, 'secret');
  add(18, 'Secret');
  await run('--apply');
  const change = await setupGrantAdministrator();
  // Local reconciliation cannot manufacture a missing Login delivery.
  assert.deepEqual(await reconcile(), { grants: 0, entries: 0, review: 0 });
  assert.deepEqual(await access(), [0, 0]);
  await assertTransfers([]);

  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const fields = { legacy_username: 'secret', claim_id: secondId };
  const tokens = [];
  let due = Date.now();
  async function attempt(deliver, substitute) {
    if (Date.now() < due) return 'leased';
    due = Date.now() + 60_000;
    const token = sign(fields);
    tokens.push(token);
    let received;
    const status = await deliver(token, {
      signal: AbortSignal.timeout(5000), loseResponse: tokens.length === 1,
      onReceipt: value => { received = substitute ?? value; },
    });
    return status === 204 && received === await claims.receiptFor(token) ? 'acknowledged' : 'pending';
  }
  const lost = assert.rejects(attempt(claims.deliver), { name: 'AbortError' });
  await waitForAccess([5, 0]);
  await lost;
  await change(18, 0);
  await owner.query('UPDATE entries SET owner_id=(SELECT id FROM principals WHERE issuer=$1)', [other]);
  const restarted = await claims.start();
  t.mock.timers.tick(59_999);
  assert.equal(await attempt(restarted), 'leased');
  t.mock.timers.tick(1);
  assert.equal(await restarted(tokens[0]), 400);
  assert.equal(await attempt(restarted, await claims.receiptFor(tokens[0])), 'pending');
  t.mock.timers.tick(60_000);
  assert.equal(await attempt(restarted), 'acknowledged');
  assert.equal(new Set(tokens).size, 3);
  assert.deepEqual(await reconcile(), { grants: 0, entries: 0, review: 0 });
  assert.deepEqual(await access(), [0, 0]);
  assert.deepEqual(await claimHistory(), [{ revision: 2, before: null, after: 5 }]);
  assert.equal(await restarted(sign()), 204);
  assert.deepEqual(await access(), [5, 0]);
  await assertTransfers([{ legacy_sgn: 18, subject: sub, evidence: secondId, revision: 1, legacy_sid: 9 }]);
  assert.equal((await owner.query('SELECT FROM entries JOIN principals ON owner_id=principals.id WHERE issuer=$1', [other])).rowCount, 2);
});

test('only a new qualifying name restores revoked Admin, even when the new name had Edit', async t => {
  const { run } = await snapshot(t);
  await run('--apply');
  const change = await setupGrantAdministrator();
  const fields = { legacy_username: 'secret', claim_id: secondId };
  const issued = Math.floor(Date.now() / 1000) - 10;
  const admin = sign({ ...fields, iat: issued, exp: issued + 60 });
  assert.equal(await claims.deliver(admin), 204);
  assert.deepEqual(await access(), [5, 0]);
  await change(18, 0);
  assert.equal(await claims.deliver(sign(fields)), 204);
  assert.deepEqual(await access(), [0, 0]);
  assert.equal(await claims.deliver(sign({ legacy_username: ' Secret ', claim_id: thirdId })), 204);
  await reconcile();
  assert.deepEqual(await access(), [0, 4]);
  assert.equal(await claims.deliver(sign()), 204);
  assert.deepEqual(await access(), [5, 4]);
});

test('a claim consumes pending Admin evidence from before import so backfill respects a later revocation', async t => {
  const { run } = await snapshot(t);
  const admin = sign({ legacy_username: 'secret', claim_id: secondId });
  assert.equal(await claims.deliver(admin), 204);
  await run('--apply');
  const change = await setupGrantAdministrator();
  assert.equal(await claims.deliver(sign()), 204);
  assert.deepEqual(await access(), [5, 0]);
  await change(18, 0);
  await reconcile();
  assert.equal(await claims.deliver(admin), 204);
  assert.deepEqual(await access(), [0, 0]);
  const { rows } = await owner.query(`SELECT evidence,disposition,a.revision FROM audit_events a
    JOIN claim_bindings b ON b.id=a.binding_id JOIN pending_grants g ON g.collection_id=a.collection_id
      AND g.source=b.source AND g.username=b.username ORDER BY a.revision`);
  assert.deepEqual(rows, [
    { evidence: claimId, disposition: 'bound', revision: 2 },
    { evidence: secondId, disposition: 'bound', revision: 3 },
  ]);
});

test('a higher local grant stays intact and a new Admin claim replaces a downgrade', async t => {
  const { run } = await snapshot(t);
  await run('--apply');
  const change = await setupGrantAdministrator();
  await change(18, 4);
  const grant = async () => (await owner.query(`SELECT level,origin,grantor_id,changed_at FROM collection_grants
    JOIN principals ON principal_id=id WHERE issuer=$1 AND subject=$2`, [issuer, sub])).rows[0];
  const manager = await grant();
  assert.equal(await claims.deliver(sign()), 204);
  assert.deepEqual(await grant(), manager);
  await change(18, 1);
  await reconcile();
  assert.deepEqual(await access(), [1, 0]);
  assert.equal(await claims.deliver(sign({ legacy_username: 'secret', claim_id: secondId })), 204);
  assert.deepEqual(await access(), [5, 0]);
  const restored = await grant();
  assert.equal(restored.origin, 'legacy-claim');
  assert.equal(restored.grantor_id, null);
  assert.deepEqual(await claimHistory(), [{ revision: 3, before: 4, after: 4 }, { revision: 5, before: 1, after: 5 }]);
});

async function waitForBlocked(role, count) {
  for (let attempt = 0; ; attempt++) {
    const waiting = await owner.query(`SELECT FROM pg_stat_activity
      WHERE usename=$1 AND cardinality(pg_blocking_pids(pid))>0`, [role]);
    if (waiting.rowCount === count) return;
    assert.ok(attempt < 300, `Expected ${count} blocked connections for ${role}`);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

test('competing claims wait for an administrator and consume each name once after revocation', async t => {
  const { run, source } = await snapshot(t);
  source.exec("INSERT INTO puddleuser VALUES ('sgn18','Alias',2)");
  await run('--apply');
  const change = await setupGrantAdministrator();
  assert.equal(await claims.deliver(sign({ legacy_username: 'secret', claim_id: secondId })), 204);
  const edit = sign();
  const add = sign({ legacy_username: 'Alias', claim_id: thirdId });
  let deliveries;
  await change(18, 0, async () => {
    deliveries = Promise.all([claims.deliver(edit), claims.deliver(add)]);
    await waitForBlocked('signpuddle_claims', 2);
  });
  assert.deepEqual(await deliveries, [204, 204]);
  assert.deepEqual(await access(), [5, 0]);
  await change(18, 0);
  assert.equal(await claims.deliver(edit), 204);
  assert.equal(await claims.deliver(add), 204);
  await reconcile();
  assert.deepEqual(await access(), [0, 0]);
  assert.deepEqual(await claimHistory(), [
    { revision: 2, before: null, after: 5 },
    { revision: 4, before: null, after: 5 },
    { revision: 5, before: 5, after: 5 },
  ]);
  assert.equal((await run('--resume', 18, 2)).conflicts, 1);
  assert.equal((await owner.query(`SELECT revision FROM migration_items JOIN collections ON collection_id=id
    WHERE legacy_sgn=18 AND entity='collections'`)).rows[0].revision, 2);
});

test('an identical CLI replay reconciles a binding and changed source levels require review', async t => {
  const { run, source } = await snapshot(t);
  await run('--apply');
  assert.equal(await claims.deliver(sign()), 204);
  assert.equal((await run('--resume')).grants.skipped, 3);
  assert.equal((await run('--reconcile')).pending, 2);
  source.exec("UPDATE puddleuser SET security=5 WHERE user='Secret'");
  assert.equal((await run('--apply', 18, 2)).conflicts, 1);
  assert.deepEqual(await access(), [3, 0]);
});

test('a claim advances only the matching accepted Collection checkpoint', async t => {
  const { run } = await snapshot(t);
  await run('--apply');
  await owner.query(`INSERT INTO migration_items(collection_id,entity,source_key,digest,revision)
    SELECT id,'collections',sha256('wrong key'),digest,revision FROM collections
    JOIN migration_items ON collection_id=id WHERE legacy_sgn=18 AND entity='collections';
    UPDATE migration_items SET digest=sha256('drift') WHERE entity='collections' AND
      collection_id=(SELECT id FROM collections WHERE legacy_sgn=19)`);
  assert.equal(await claims.deliver(sign()), 204);
  assert.equal(await claims.deliver(sign({ legacy_username: ' Secret ', claim_id: thirdId })), 204);
  assert.deepEqual(await access(), [3, 4]);
  const { rows } = await owner.query(`SELECT legacy_sgn,policy_revision,revision,
    source_key=sha256('wrong key') AS unrelated FROM collections
    JOIN migration_items ON collection_id=id WHERE entity='collections' ORDER BY legacy_sgn,revision`);
  assert.deepEqual(rows, [
    { legacy_sgn: 18, policy_revision: 2, revision: 1, unrelated: true },
    { legacy_sgn: 18, policy_revision: 2, revision: 2, unrelated: false },
    { legacy_sgn: 19, policy_revision: 2, revision: 1, unrelated: false },
  ]);
});

test('unpublished and archived Collections stay inactive on delivery and backfill', async t => {
  const { run, source } = await snapshot(t);
  source.exec("INSERT INTO puddleuser VALUES ('sgn19','Secret',2)");
  await run('--apply');
  await owner.query(`UPDATE collections SET published=false WHERE legacy_sgn=18;
    UPDATE collections SET archived_at=now() WHERE legacy_sgn=19`);
  assert.equal(await claims.deliver(sign()), 204);
  await reconcile();
  assert.deepEqual(await access(), []);
  assert.deepEqual(await claimHistory(), []);
  assert.equal((await owner.query('SELECT FROM collection_grants')).rowCount, 0);
  assert.equal((await owner.query("SELECT FROM pending_grants WHERE disposition='pending'")).rowCount, 4);
});

test('a pending level that no longer matches its imported checkpoint stays inactive', async t => {
  const { run } = await snapshot(t);
  await run('--apply');
  await owner.query("UPDATE pending_grants SET level=5 WHERE username='Secret'");
  assert.equal(await claims.deliver(sign()), 204);
  assert.deepEqual(await access(), [0, 0]);
  assert.equal((await owner.query("SELECT * FROM audit_events WHERE result='mismatch'")).rowCount, 1);
});

test('local review counts missing Entry evidence and quarantines a mismatched grant once', async t => {
  const { run, source } = await snapshot(t);
  ownerExport(source)(18, 'Secret');
  assert.equal(await claims.deliver(sign()), 204);
  await run('--apply', 18);
  await owner.query(`DELETE FROM migration_items WHERE entity='entries';
    UPDATE pending_grants SET level=5 WHERE username='Secret'`);
  assert.deepEqual(await reconcile(), { grants: 0, entries: 0, review: 2 });
  assert.deepEqual(await reconcile(), { grants: 0, entries: 0, review: 1 });
  assert.deepEqual(await access(), [0]);
  await assertTransfers([]);
  assert.equal((await owner.query("SELECT FROM pending_grants WHERE disposition='review'")).rowCount, 1);
  assert.equal((await owner.query("SELECT FROM audit_events WHERE result='mismatch'")).rowCount, 1);
});

test('a mismatched new name cannot trigger restoration and a drifted bound Admin cannot outrank Edit', async t => {
  const { run, source } = await snapshot(t);
  source.exec("INSERT INTO puddleuser VALUES ('sgn18','Alias',4)");
  await run('--apply');
  const change = await setupGrantAdministrator();
  assert.equal(await claims.deliver(sign({ legacy_username: 'secret', claim_id: secondId })), 204);
  await change(18, 0);
  await owner.query("UPDATE pending_grants SET revision=revision+1 WHERE username='Alias'");
  assert.equal(await claims.deliver(sign({ legacy_username: 'Alias', claim_id: thirdId })), 204);
  assert.deepEqual(await access(), [0, 0]);
  await owner.query("UPDATE pending_grants SET level=4 WHERE username='secret'");
  assert.equal(await claims.deliver(sign()), 204);
  await reconcile();
  assert.deepEqual(await access(), [3, 0]);
  const { rows } = await owner.query(`SELECT username,disposition FROM pending_grants JOIN collections ON collection_id=id
    WHERE legacy_sgn=18 ORDER BY username`);
  assert.deepEqual(rows, [
    { username: 'Alias', disposition: 'review' },
    { username: 'Secret', disposition: 'bound' },
    { username: 'secret', disposition: 'bound' },
  ]);
});

test('audit failure rolls back the binding and all matching Collections so a retry can finish', async t => {
  const { run, source } = await snapshot(t);
  source.exec("INSERT INTO puddleuser VALUES ('sgn19','Secret',2)");
  await run('--apply');
  const token = sign();
  const { rows: [last] } = await owner.query('SELECT id FROM collections ORDER BY id DESC LIMIT 1');
  await owner.query(`ALTER TABLE audit_events ADD CONSTRAINT fail_last_claim
    CHECK (action <> 'legacy-claim' OR collection_id <> '${last.id}')`);
  try {
    assert.equal(await claims.deliver(token), 503);
  } finally {
    await owner.query('ALTER TABLE audit_events DROP CONSTRAINT fail_last_claim');
  }
  assert.deepEqual(await access(), [0, 0]);
  assert.equal((await owner.query('SELECT * FROM claim_bindings')).rowCount, 0);
  assert.equal((await owner.query("SELECT FROM audit_events WHERE action='legacy-claim'")).rowCount, 0);
  assert.equal((await owner.query("SELECT FROM pending_grants WHERE disposition='pending'")).rowCount, 4);
  assert.equal((await owner.query(`SELECT FROM collections JOIN migration_items ON collection_id=id
    WHERE entity='collections' AND policy_revision=1 AND revision=1`)).rowCount, 2);
  assert.equal(await claims.deliver(token), 204);
  assert.deepEqual(await access(), [3, 2]);
  assert.equal((await owner.query("SELECT FROM audit_events WHERE action='legacy-claim'")).rowCount, 2);
});

test('a claim without a grant transfers only exact historical ownership and preserves credit', async t => {
  const { run, source } = await legacySnapshot(t, importer, 18, 19, 20);
  const add = ownerExport(source);
  add(18, 'Secret');
  add(19, 'secret');
  source.exec("UPDATE entries SET attribution='Secret' WHERE sgn=20");
  await run('--apply');
  assert.equal(await claims.deliver(sign()), 204);
  const { rows } = await owner.query(`SELECT legacy_sgn, issuer, subject, original_credit, attribution, revision
    FROM entries e JOIN collections c ON e.collection_id=c.id LEFT JOIN principals p ON e.owner_id=p.id
    ORDER BY legacy_sgn`);
  assert.deepEqual(rows, [
    { legacy_sgn: 18, issuer, subject: sub, original_credit: 'Imaginary author', attribution: 'Imaginary author', revision: 1 },
    { legacy_sgn: 19, issuer: null, subject: null, original_credit: 'Imaginary author', attribution: 'Imaginary author', revision: 1 },
    { legacy_sgn: 20, issuer: null, subject: null, original_credit: 'Secret', attribution: 'Secret', revision: 1 },
  ]);
});

async function assertTransfers(expected) {
  const effects = await owner.query(`SELECT c.legacy_sgn,e.legacy_sid,p.subject,b.evidence,t.revision
    FROM legacy_entry_transfers t JOIN claim_bindings b ON b.id=t.binding_id JOIN principals p ON p.id=b.principal_id
    JOIN entries e ON e.id=t.entry_id JOIN collections c ON c.id=e.collection_id ORDER BY c.legacy_sgn,e.legacy_sid`);
  assert.deepEqual(effects.rows, expected);
  const audits = await owner.query(`SELECT c.legacy_sgn,e.legacy_sid,p.subject,b.evidence,a.revision
    FROM audit_events a JOIN claim_bindings b ON b.id=a.binding_id JOIN principals p ON p.id=b.principal_id
    JOIN collections c ON c.id=a.collection_id JOIN entries e ON e.collection_id=c.id
      AND e.id::text=a.new_policy->>'entry_id'
    WHERE action='legacy-claim' AND result='applied' AND a.new_policy->>'owner_id'=b.principal_id::text
    ORDER BY c.legacy_sgn,e.legacy_sid`);
  assert.deepEqual(audits.rows, expected);
}

test('overlapping names and import replay cannot claim a transferred Entry again', async t => {
  const { run, source } = await legacySnapshot(t, importer, 18, 19);
  const add = ownerExport(source);
  add(18, 'Secret', 'spml-usr');
  add(18, 'Alias');
  add(19, 'Alias');
  await run('--apply');
  const first = sign();
  assert.equal(await claims.deliver(first), 204);
  const applied = { legacy_sgn: 18, subject: sub, evidence: claimId, revision: 1, legacy_sid: 9 };
  await assertTransfers([applied]);
  assert.equal((await run('--resume')).owners.transferred, 1);
  // Even clearing the current owner must not make a consumed alias eligible again.
  await owner.query('UPDATE entries SET owner_id=NULL');
  assert.equal(await claims.deliver(first), 204);
  assert.equal(await claims.deliver(sign({ legacy_username: 'Alias', claim_id: secondId })), 204);
  await reconcile();
  await assertTransfers([applied, { ...applied, legacy_sgn: 19, evidence: secondId }]);
  assert.deepEqual((await owner.query(`SELECT legacy_sgn FROM entries JOIN collections ON collection_id=collections.id
    WHERE owner_id IS NOT NULL`)).rows, [{ legacy_sgn: 19 }]);
});

test('backfill finds ownership imported after proof and skips inactive or untrusted work', async t => {
  const { run, source } = await legacySnapshot(t, importer, 18, 19, 20, 21, 22, 23, 24, 25);
  const add = ownerExport(source);
  for (let sgn = 18; sgn <= 25; sgn++) add(sgn, 'Secret');
  add(23, 'Another');
  const token = sign();
  assert.equal(await claims.deliver(token), 204);
  await run('--apply');
  await owner.query(`UPDATE collections SET published=false WHERE legacy_sgn=19;
    UPDATE collections SET archived_at=now() WHERE legacy_sgn=20;
    UPDATE entries SET deleted_at=now() WHERE collection_id=(SELECT id FROM collections WHERE legacy_sgn=21);
    UPDATE migration_items SET owner_digest=sha256('drift') WHERE entity='entries'
      AND collection_id=(SELECT id FROM collections WHERE legacy_sgn=22);
    UPDATE legacy_entry_owners SET username='Changed' WHERE username='Another';
    UPDATE legacy_entry_owners SET sgn=18 WHERE sgn=24;
    UPDATE entries SET owner_id=(SELECT id FROM principals WHERE issuer='https://other.synthetic.test')
      WHERE collection_id=(SELECT id FROM collections WHERE legacy_sgn=25)`);
  assert.equal(await claims.deliver(token), 204);
  await assertTransfers([]);
  assert.deepEqual(await reconcile(), { grants: 0, entries: 1, review: 3 });
  assert.deepEqual(await reconcile(), { grants: 0, entries: 0, review: 3 });
  await assertTransfers([{ legacy_sgn: 18, subject: sub, evidence: claimId, revision: 1, legacy_sid: 9 }]);
  const { rows } = await owner.query(`SELECT legacy_sgn,issuer FROM entries e JOIN collections c ON c.id=e.collection_id
    JOIN principals p ON p.id=e.owner_id ORDER BY legacy_sgn`);
  assert.deepEqual(rows, [{ legacy_sgn: 18, issuer }, { legacy_sgn: 25, issuer: other }]);
});

test('two owners racing for overlapping references transfer once and respect a waiting reassignment', async t => {
  const { run, source } = await legacySnapshot(t, importer, 18, 19);
  const add = ownerExport(source);
  for (const sgn of [18, 19]) {
    add(sgn, 'Secret');
    add(sgn, 'Alias');
  }
  await run('--apply');
  const rival = '00000000-0000-4000-8000-000000000019';
  const tokens = [sign(), sign({ sub: rival, legacy_username: 'Alias', claim_id: secondId })];
  let deliveries;
  await transaction(owner, async db => {
    await db.query(`UPDATE entries SET owner_id=(SELECT id FROM principals WHERE issuer=$1)
      WHERE collection_id=(SELECT id FROM collections WHERE legacy_sgn=19)`, [other]);
    deliveries = Promise.all(tokens.map(token => claims.deliver(token)));
    await waitForBlocked('signpuddle_claims', 2);
  });
  assert.deepEqual(await deliveries, [204, 204]);
  const { rows: [winner, assigned] } = await owner.query(`SELECT p.issuer,p.subject FROM entries e
    JOIN collections c ON c.id=e.collection_id JOIN principals p ON p.id=e.owner_id ORDER BY c.legacy_sgn`);
  assert.equal(winner.issuer, issuer);
  assert.ok([sub, rival].includes(winner.subject));
  assert.deepEqual(assigned, { issuer: other, subject: sub });
  await assertTransfers([{ legacy_sgn: 18, subject: winner.subject,
    evidence: winner.subject === sub ? claimId : secondId, revision: 1, legacy_sid: 9 }]);
});

test('a claim waits for an in-flight CLI import and audits the committed Entry revision', async t => {
  const { run, source } = await legacySnapshot(t, importer, 18);
  ownerExport(source)(18, 'Secret');
  await run('--apply');
  source.exec("UPDATE entries SET detail='Revised'");
  let importing, delivery;
  await transaction(owner, async db => {
    await db.query('SELECT id FROM entries FOR UPDATE');
    importing = run('--resume');
    await waitForBlocked('signpuddle_import', 1);
    delivery = claims.deliver(sign());
    await waitForBlocked('signpuddle_claims', 1);
  });
  assert.equal((await importing).entries.accepted, 1);
  assert.equal(await delivery, 204);
  await assertTransfers([{ legacy_sgn: 18, subject: sub, evidence: claimId, revision: 2, legacy_sid: 9 }]);
  assert.deepEqual((await owner.query('SELECT detail,revision,original_credit FROM entries')).rows,
    [{ detail: 'Revised', revision: 2, original_credit: 'Imaginary author' }]);
});

test('an Entry audit failure rolls back ownership, the effect, grant and binding together', async t => {
  const { run, source } = await snapshot(t);
  source.exec(`INSERT INTO entries SELECT sgn,10,sign,signtext,text,source,detail,attribution,created_at,updated_at
    FROM entries WHERE sgn=18`);
  const add = ownerExport(source);
  add(18, 'Secret');
  add(18, 'Secret', 'reviewed', 10);
  add(19, 'Secret');
  await run('--apply');
  const token = sign();
  await owner.query(`ALTER TABLE audit_events ADD CONSTRAINT fail_transfer
    CHECK (action <> 'legacy-claim' OR NOT new_policy ? 'entry_id')`);
  try {
    assert.equal(await claims.deliver(token), 503);
  } finally {
    await owner.query('ALTER TABLE audit_events DROP CONSTRAINT fail_transfer');
  }
  for (const table of ['claim_bindings', 'collection_grants', 'legacy_entry_transfers']) {
    assert.equal((await owner.query('SELECT FROM ' + table)).rowCount, 0);
  }
  assert.equal((await owner.query('SELECT FROM entries WHERE owner_id IS NOT NULL')).rowCount, 0);
  assert.equal((await owner.query("SELECT FROM audit_events WHERE action='legacy-claim'")).rowCount, 0);
  assert.equal((await owner.query("SELECT FROM pending_grants WHERE disposition='pending'")).rowCount, 3);
  assert.deepEqual(await access(), [0, 0]);
  assert.equal(await claims.deliver(token), 204);
  assert.deepEqual(await access(), [3, 0]);
  const first = { legacy_sgn: 18, legacy_sid: 9, subject: sub, evidence: claimId, revision: 1 };
  await assertTransfers([first, { ...first, legacy_sid: 10 }, { ...first, legacy_sgn: 19 }]);
  assert.equal((await owner.query(`SELECT FROM entries e JOIN principals p ON p.id=e.owner_id
    WHERE p.issuer=$1 AND p.subject=$2`, [issuer, sub])).rowCount, 3);
});

for (const javaScriptEnabled of [false, true]) {
  test('claimed work uses ordinary localized Mine and Edit controls with JavaScript ' + javaScriptEnabled, async t => {
    const { run, source } = await legacySnapshot(t, importer, 18, 19, 20);
    const add = ownerExport(source);
    add(18, 'Secret');
    add(19, 'Secret');
    source.exec(`UPDATE collections SET registered_level=1;
      UPDATE collections SET public_level=0,registered_level=0 WHERE sgn=19;
      UPDATE entries SET attribution='Secret' WHERE sgn=20;
      UPDATE terms SET term='${'Magnolia'.repeat(20)}' WHERE ordinal=1 AND sgn=18`);
    await run('--apply');
    await owner.query('UPDATE collections SET require_site_grant=true WHERE legacy_sgn=18');
    // Close Chromium before the HTTPS servers wait for idle browser connections.
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const { provider, origin, cookie, siteGrants, request } = await signedInContributor(t);
    const { rows: [work, hidden, credit] } = await owner.query(`SELECT collection_id,e.id FROM entries e
      JOIN collections c ON c.id=e.collection_id ORDER BY c.legacy_sgn`);
    const collection = item => origin + '/en/collections/' + item.collection_id;
    const entry = item => collection(item) + '/entries/' + item.id;
    const split = async item => (await request(entry(item), cookie)).text();
    const before = await split(work);
    assert.match(before, /Imaginary author/);
    assert.doesNotMatch(before, /Secret|Edit Entry|connect-signpuddle|Linked identities|claim|link your/i);
    assert.equal(await live.deliver(live.sign({ sub, legacy_username: 'Secret', claim_id: claimId })), 204);
    assert.deepEqual(await access(provider.issuer), [1, 0, 1]);
    assert.match(await split(credit), /Original credit.*Secret/s);
    assert.doesNotMatch(await split(credit), /Edit Entry/);
    for (const [path, status] of [[entry(credit) + '/edit', 403], [entry(hidden) + '/edit', 404],
      [entry(hidden), 404], [collection(hidden) + '?list=mine', 404]]) {
      const response = await request(path, cookie);
      assert.equal(response.status, status);
      assert.doesNotMatch(await response.text(), /Flower|Imaginary author|Secret|Private phrase/);
    }
    assert.equal((await owner.query('SELECT FROM entries WHERE owner_id IS NOT NULL')).rowCount, 2);
    assert.equal((await owner.query('SELECT FROM drafts')).rowCount, 0);

    const page = await browser.newPage({ ignoreHTTPSErrors: true, javaScriptEnabled, hasTouch: true });
    page.setDefaultTimeout(5000);
    await page.context().addCookies([{ url: origin, name: '__Host-signpuddle', value: cookie.split('=')[1], secure: true }]);
    const link = name => page.getByRole('link', { name, exact: true });
    const publish = name => enterAndNavigate(page.getByRole('button', { name, exact: true }));
    const fits = async () => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.goto(entry(work) + '/edit');
    provider.response.profile.site_grants = [];
    await page.locator('[name=detail]').fill('Held privately');
    const denial = page.waitForResponse(response => response.request().method() === 'POST' && response.status() === 403);
    await publish('Publish');
    await denial;
    const feedback = await page.locator('body').innerText();
    assert.match(feedback, /Nothing was published/);
    assert.doesNotMatch(feedback, /Held privately|Private phrase|Secret/);
    assert.doesNotMatch(await split(work), /Held privately/);
    assert.deepEqual((await owner.query('SELECT revision,detail FROM entries WHERE id=$1', [work.id])).rows,
      [{ revision: 1, detail: 'Detail' }]);
    provider.response.profile.site_grants = siteGrants;
    for (const [locale, mine, edit, submit, invalid] of [
      ['en', 'Mine', 'Edit Entry', 'Publish', 'Invalid SignWriting'],
      ['pt-BR', 'Minhas', 'Editar entrada', 'Publicar', 'SignWriting inválido'],
      ['ar', 'مداخلي', 'تعديل المدخل', 'نشر', 'غير صالحة'],
    ]) {
      const root = collection(work).replace('/en/', '/' + locale + '/');
      for (const [width, height] of [[390, 844], [768, 1024], [1440, 900]]) {
        await page.setViewportSize({ width, height });
        await page.goto(root);
        await link(mine).press('Enter');
        await page.waitForURL(root + '?list=mine');
        const card = page.getByRole('link', { name: /Magnolia/ });
        await tapAndNavigate(card);
        await link(edit).waitFor();
        assert.equal(await page.evaluate(() => document.dir), locale === 'ar' ? 'rtl' : 'ltr');
        assert.doesNotMatch(await page.locator('main').innerText(), /Secret|claim|link your|Linked identities|الهويات المرتبطة|vincular/i);
        assert.equal(await page.locator('a[href*="connect-signpuddle"]').count(), 0);
        await fits();
        await page.goBack();
        assert.equal(page.url(), root + '?list=mine');
        await enterAndNavigate(card);
        await link(edit).focus();
        assert.ok(await link(edit).evaluate(el => document.activeElement === el));
        await enterAndNavigate(link(edit));
        const signField = page.locator('[name=sign]');
        const original = await signField.inputValue();
        await signField.fill('unfinished');
        await publish(submit);
        assert.ok(await page.getByRole('alert').filter({ hasText: invalid }).isVisible());
        assert.ok(await signField.evaluate(el => document.activeElement === el));
        await fits();
        await signField.fill(original);
        const note = locale + '-' + width;
        await page.locator('[name=detail]').fill(note);
        await publish(submit);
        await page.getByText(note, { exact: true }).waitFor();
        assert.ok(await page.getByText('Imaginary author', { exact: true }).isVisible());
      }
    }
    assert.deepEqual((await owner.query(`SELECT revision,owner_id=updated_by AS edited,original_credit
      FROM entries WHERE id=$1`, [work.id])).rows, [{ revision: 10, edited: true, original_credit: 'Imaginary author' }]);
  });
}

async function assignmentManager(t) {
  const { provider, origin, cookie, request } = await signedInContributor(t);
  const { rows: [recipient] } = await owner.query(`INSERT INTO principals(issuer,subject)
    VALUES ($1,$2) RETURNING id`, [provider.issuer, secondId]);
  await owner.query('UPDATE partner_sessions SET recent_auth_time=clock_timestamp()');
  await owner.query(`INSERT INTO collection_grants(collection_id,principal_id,level,grantor_id,origin)
    SELECT c.id,p.id,4,p.id,'manual' FROM collections c,principals p WHERE p.issuer=$1 AND p.subject=$2`,
  [provider.issuer, sub]);
  const post = (url, body) => fetch(url, { headers: { cookie, origin }, method: 'POST',
    redirect: 'manual', body: new URLSearchParams(body) });
  return { origin, cookie, request, recipient, post };
}

test('reviewed historical reassignment survives import replay and a later claim, but a claim first invalidates review', async t => {
  const { run, source } = await legacySnapshot(t, importer, 18, 19);
  const add = ownerExport(source);
  add(18, 'Old name', 'spml-usr');
  add(18, 'Alias');
  add(19, 'Early');
  await run('--apply');
  const { origin, cookie, request, recipient, post } = await assignmentManager(t);
  const { rows: entries } = await owner.query(`SELECT e.id,collection_id FROM entries e
    JOIN collections c ON c.id=e.collection_id ORDER BY legacy_sgn`);
  async function review({ id, collection_id }, name) {
    const path = origin + '/en/collections/' + collection_id + '/entries/' + id + '/reassign';
    const page = await request(path, cookie);
    assert.equal(page.status, 200);
    const text = await page.text();
    assert.match(text, name);
    const csrf = /name="csrf" value="([^"]+)"/.exec(text)[1];
    const fields = { csrf, account: recipient.id };
    const result = await post(path, { ...fields, action: 'review' });
    assert.equal(result.status, 200);
    const html = await result.text();
    assert.match(html, name);
    const confirmation = assignmentConfirmation(html, recipient.id);
    return () => post(path, confirmation);
  }
  const confirm = await review(entries[0], /Old name/);
  const stale = await review(entries[1], /Early/);
  assert.equal((await confirm()).status, 303);
  assert.equal((await run('--resume')).owners.transferred, 1);
  const deliver = (legacy_username, claim_id) => live.deliver(live.sign({ sub, legacy_username, claim_id }));
  assert.equal(await deliver('Alias', claimId), 204);
  assert.equal(await deliver('Early', secondId), 204);
  assert.equal((await stale()).status, 409);
  assert.deepEqual((await owner.query(`SELECT p.subject,e.original_credit,e.revision FROM entries e
    JOIN collections c ON c.id=e.collection_id JOIN principals p ON p.id=e.owner_id ORDER BY legacy_sgn`)).rows, [
    { subject: secondId, original_credit: 'Imaginary author', revision: 1 },
    { subject: sub, original_credit: 'Imaginary author', revision: 1 },
  ]);
  assert.deepEqual((await owner.query(`SELECT old_policy,new_policy FROM audit_events WHERE action='entry-reassign'`)).rows,
    [{ old_policy: { entry_id: entries[0].id, owner_id: null, historical: ['Alias', 'Old name'] },
      new_policy: { entry_id: entries[0].id, owner_id: recipient.id } }]);
  assert.deepEqual((await owner.query('SELECT entry_id FROM legacy_entry_transfers')).rows, [{ entry_id: entries[1].id }]);
  assert.deepEqual((await owner.query('SELECT username FROM claim_bindings ORDER BY username')).rows,
    [{ username: 'Alias' }, { username: 'Early' }]);
});

test('historical contributor reassignment uses distinct still-owned Entries and survives overlapping Account Claims', async t => {
  const { run, source } = await legacySnapshot(t, importer, 18, 19);
  source.exec(`INSERT INTO entries SELECT sgn,10,sign,signtext,text,source,detail,attribution,created_at,updated_at
      FROM entries WHERE sgn=18;
    INSERT INTO entries SELECT sgn,11,sign,signtext,text,source,detail,attribution,created_at,updated_at
      FROM entries WHERE sgn=18 AND sid=9`);
  const add = ownerExport(source);
  add(18, 'Old name', 'spml-usr');
  add(18, 'Old name ');
  add(18, 'Old name', 'reviewed', 10);
  add(18, 'Old name', 'reviewed', 11);
  add(19, 'Old name');
  await run('--apply');
  const { origin, cookie, request, recipient, post } = await assignmentManager(t);
  const { rows: [first, second, moved, outside] } = await owner.query(`SELECT e.id,collection_id FROM entries e
    JOIN collections c ON c.id=e.collection_id ORDER BY legacy_sgn,legacy_sid`);
  await owner.query('UPDATE entries SET owner_id=(SELECT principal_id FROM collection_grants WHERE collection_id=$1) WHERE id=$2', [moved.collection_id, moved.id]);
  const path = origin + '/en/collections/' + first.collection_id + '/reassign';
  const html = await (await request(path, cookie)).text();
  const csrf = /name="csrf" value="([^"]+)"/.exec(html)[1];
  const key = name => new RegExp('value="([^"]+)">Historical username · ' + name + '<').exec(html)[1];
  const review = async name => {
    assert.ok(html.includes('Historical username · ' + name));
    const contributor = key(name);
    const response = await post(path, { csrf, action: 'review', account: recipient.id, contributor });
    assert.equal(response.status, 200);
    const text = await response.text();
    assert.ok(text.includes(name));
    assert.ok(text.includes(name === 'Old name␠' ? 'Entries (1)' : 'Entries (2)'));
    return assignmentConfirmation(text, recipient.id, contributor);
  };
  const both = await review('Old name');
  const alias = await review('Old name␠');
  assert.equal((await post(path, { ...both, contributor: alias.contributor })).status, 409);
  assert.equal((await post(path, both)).status, 303);
  assert.equal((await post(path, alias)).status, 409);
  assert.doesNotMatch(await (await request(path, cookie)).text(), /Old name/);
  assert.equal((await run('--resume')).owners.transferred, 3);
  for (const [legacy_username, claim_id] of [['Old name ', claimId], ['Old name', thirdId]]) {
    assert.equal(await live.deliver(live.sign({ sub, legacy_username, claim_id })), 204);
  }
  assert.deepEqual((await owner.query('SELECT username FROM claim_bindings ORDER BY username')).rows,
    [{ username: 'Old name' }, { username: 'Old name ' }]);
  assert.deepEqual((await owner.query(`SELECT p.subject,e.original_credit FROM entries e JOIN collections c ON c.id=e.collection_id
    JOIN principals p ON p.id=e.owner_id ORDER BY legacy_sgn,legacy_sid`)).rows,
    [secondId, secondId, sub, sub].map(subject => ({ subject, original_credit: 'Imaginary author' })));
  assert.deepEqual((await owner.query('SELECT entry_id FROM legacy_entry_transfers')).rows, [{ entry_id: outside.id }]);
  const { rows: audits } = await owner.query(`SELECT old_policy,new_policy FROM audit_events a
    JOIN entries e ON e.id=(old_policy->>'entry_id')::uuid WHERE action='entry-reassign' ORDER BY legacy_sid`);
  assert.deepEqual(audits, [first, second].map(({ id }, index) => ({
    old_policy: { entry_id: id, owner_id: null, historical: index ? ['Old name'] : ['Old name', 'Old name '] },
    new_policy: { entry_id: id, owner_id: recipient.id },
  })));
});
