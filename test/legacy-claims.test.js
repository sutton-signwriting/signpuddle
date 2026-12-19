import { transaction } from '../dist/transaction.js';
import { changeGrant } from '../dist/administration.js';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { before, beforeEach, test } from 'node:test';
import { generateKeyPair, SignJWT } from 'jose';
import express from 'express';
import { Pool } from 'pg';
import { chromium } from 'playwright';
import { createApp } from '../dist/app.js';
import { grantWebAccess, httpsFixture, login } from '../support/login.js';
import { startDatabase } from '../support/service.js';
import { legacySnapshot, ownerExport } from '../support/legacy.js';
import { legacyClaims } from '../dist/legacy-claims.js';

const issuer = 'https://login.synthetic.test';
const other = 'https://other.synthetic.test';
const audience = 'signpuddle-test';
const sub = '00000000-0000-4000-8000-000000000018';
const keys = await generateKeyPair('RS256');
let owner, importer, claims, pool, webUrl;

before(async t => {
  t.after(() => Promise.all([owner?.end(), pool?.end()]));
  const database = await startDatabase(t);
  const { ownerUrl } = database;
  webUrl = database.webUrl;
  execFileSync(process.execPath, ['dist/migrate.js'], { env: { DATABASE_URL: ownerUrl } });
  owner = new Pool({ connectionString: ownerUrl });
  await owner.query(`CREATE ROLE signpuddle_import LOGIN PASSWORD 'synthetic';
    CREATE ROLE signpuddle_claims LOGIN PASSWORD 'synthetic';
    GRANT CONNECT ON DATABASE health_test TO signpuddle_import,signpuddle_claims`);
  await owner.query(await readFile('db/import-grants.sql', 'utf8'));
  await owner.query(await readFile('db/claim-grants.sql', 'utf8'));
  const url = new URL(ownerUrl);
  url.password = 'synthetic';
  url.username = 'signpuddle_import';
  importer = url.href;
  url.username = 'signpuddle_claims';
  pool = new Pool({ connectionString: url.href });
  claims = legacyClaims(pool, { issuer, audience, key: keys.publicKey });
});

beforeEach(async () => {
  await owner.query('TRUNCATE collections, principals CASCADE');
  await owner.query('INSERT INTO principals(issuer,subject) VALUES ($1,$3),($2,$3)', [issuer, other, sub]);
});

function sign(fields = {}) {
  return new SignJWT({ iss: issuer, aud: audience, sub, source: 'sp20', verified: true,
    username: 'Secret', evidence: 'proof-18', iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 120, ...fields })
    .setProtectedHeader({ alg: 'RS256', typ: 'sp20-claim+jwt' }).sign(keys.privateKey);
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
  await claims.deliver(await sign());
  assert.deepEqual(await access(), [3, 0]);
  assert.deepEqual(await access(other), [0, 0]);
  const { rows } = await owner.query(`SELECT evidence,revision,new_policy->'grant'->'level' AS level
    FROM audit_events a JOIN claim_bindings b ON b.id=a.binding_id WHERE action='legacy-claim'`);
  assert.deepEqual(rows, [{ evidence: 'proof-18', revision: 2, level: 3 }]);
});

async function signedInContributor(t) {
  await grantWebAccess(owner);
  const web = new Pool({ connectionString: webUrl });
  t.after(() => web.end());
  const listen = await httpsFixture(t);
  const provider = await login(listen, '127.0.0.2');
  provider.response.claims = { sub };
  const siteGrants = [{ site: 'synthetic.test', scope: 'country', country: 'BR', role: 'edit' }];
  provider.response.profile = { sub, site_grants: siteGrants };
  const app = express();
  const origin = await listen('127.0.0.1', app);
  app.use(createApp(web, {
    SIGNPUDDLE_ORIGIN: origin, OIDC_ISSUER: provider.issuer, OIDC_SITE: 'synthetic.test',
    OIDC_CLIENT_ID: 'synthetic', OIDC_CLIENT_SECRET: 'synthetic-secret',
  }));
  const consumer = legacyClaims(pool, { issuer: provider.issuer, audience, key: keys.publicKey });
  const request = (url, cookie = '') => fetch(url, { headers: { cookie }, redirect: 'manual' });
  const start = await request(origin + '/auth/sign-in');
  const redirect = await request(start.headers.get('location'));
  const done = await request(redirect.headers.get('location'), start.headers.get('set-cookie').split(';')[0]);
  assert.equal(done.status, 303);
  const cookie = done.headers.getSetCookie().find(value => value.startsWith('__Host-signpuddle=')).split(';')[0];
  return { provider, consumer, origin, request, cookie, siteGrants };
}

test('an existing session gains private Edit then Admin only for its own issuer and Collection', async t => {
  const { run, source } = await snapshot(t);
  source.exec("INSERT INTO puddleuser VALUES ('sgn18','Foreign',5)");
  await run('--apply');
  await claims.deliver(await sign({ username: 'Foreign' }));

  const { provider, consumer, origin, request, cookie, siteGrants } = await signedInContributor(t);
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
  assert.equal(await consumer.deliver(await sign({ iss: provider.issuer })), 'accepted');
  assert.deepEqual(await access(provider.issuer), [3, 0]);
  assert.match(await (await request(path, cookie)).text(), /Flower/);
  await denied(path + '/admin', cookie, 403);
  const admin = await sign({ iss: provider.issuer, username: 'secret', evidence: 'admin' });
  assert.equal(await consumer.deliver(admin), 'accepted');
  assert.deepEqual(await access(provider.issuer), [5, 0]);
  assert.equal((await request(path + '/admin', cookie)).status, 200);
  await denied(origin + '/en/collections/' + second.id, cookie, 404);
  await denied(path, '', 404);
  assert.deepEqual(await cached(), siteGrants);
});

test('invalid proof is quarantined without storing the delivery or granting access', async t => {
  const { run } = await snapshot(t);
  await run('--apply');
  const token = await sign();
  const [header, , signature] = token.split('.');
  const altered = (await sign({ username: 'secret' })).split('.')[1];
  const invalid = [null, undefined, { verified: true }, `${header}.${altered}.${signature}`, 'untrusted',
    ...await Promise.all([{ verified: false }, { verified: undefined }, { iss: other },
      { aud: 'other' }, { aud: [audience, 'other'] }, { source: 'sp21' }, { exp: 1 },
      { sub: 'bad' }, { evidence: '' }, { username: 'Secret\0' }, { username: '\ud800' }].map(sign))];
  for (const delivery of invalid) assert.equal(await claims.deliver(delivery), 'review');
  assert.deepEqual(await access(), [0, 0]);
  assert.equal((await owner.query('SELECT * FROM claim_bindings')).rowCount, 0);
  assert.equal((await owner.query("SELECT * FROM claim_reviews WHERE reason='invalid'")).rowCount, invalid.length);
});

test('duplicate deliveries serialize and a different owner or reused proof stays inactive for review', async t => {
  const { run } = await snapshot(t);
  await run('--apply');
  const token = await sign();
  await Promise.all([claims.deliver(token), claims.deliver(token)]);
  const rival = '00000000-0000-4000-8000-000000000019';
  assert.equal(await claims.deliver(await sign({ sub: rival, evidence: 'proof-19' })), 'review');
  assert.equal(await claims.deliver(await sign({ username: 'secret' })), 'review');
  assert.equal(await claims.deliver(await sign({ evidence: 'changed' })), 'review');
  assert.deepEqual(await access(), [3, 0]);
  assert.deepEqual(await access(issuer, rival), [0, 0]);
  assert.equal((await owner.query("SELECT * FROM audit_events WHERE action='legacy-claim'")).rowCount, 1);
  assert.equal((await owner.query("SELECT * FROM claim_reviews WHERE reason='conflict'")).rowCount, 3);
});

test('backfill after import resolves earlier claims, combining multiple names only within the intended Collection', async t => {
  const { run } = await snapshot(t);
  await owner.query('DELETE FROM principals WHERE issuer=$1', [issuer]);
  await claims.deliver(await sign());
  await claims.deliver(await sign({ username: 'secret', evidence: 'proof-19' }));
  await claims.deliver(await sign({ username: ' Secret ', evidence: 'proof-20' }));
  await run('--apply', 18);
  assert.equal(await claims.deliver(await sign()), 'accepted');
  assert.deepEqual(await access(), [0]);
  await claims.backfill();
  assert.deepEqual(await access(), [5]);
  await run('--apply', 19);
  await claims.backfill();
  await claims.backfill();
  assert.deepEqual(await access(), [5, 4]);
  assert.deepEqual(await access(other), [0, 0]);
  assert.equal((await owner.query("SELECT * FROM audit_events WHERE action='legacy-claim'")).rowCount, 3);
});

async function claimHistory() {
  const { rows } = await owner.query(`SELECT revision,old_policy->'grant'->'level' AS before,
    new_policy->'grant'->'level' AS after FROM audit_events WHERE action='legacy-claim' ORDER BY revision`);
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

test('only a new qualifying name restores revoked Admin, even when the new name had Edit', async t => {
  const { run } = await snapshot(t);
  await run('--apply');
  const change = await setupGrantAdministrator();
  const admin = await sign({ username: 'secret', evidence: 'second' });
  await claims.deliver(admin);
  assert.deepEqual(await access(), [5, 0]);
  await change(18, 0);
  await claims.deliver(admin);
  await claims.deliver(await sign({ username: ' Secret ', evidence: 'third' }));
  await claims.backfill();
  assert.deepEqual(await access(), [0, 4]);
  await claims.deliver(await sign());
  assert.deepEqual(await access(), [5, 4]);
});

test('a claim consumes pending Admin evidence from before import so backfill respects a later revocation', async t => {
  const { run } = await snapshot(t);
  const admin = await sign({ username: 'secret', evidence: 'admin' });
  await claims.deliver(admin);
  await run('--apply');
  const change = await setupGrantAdministrator();
  await claims.deliver(await sign());
  assert.deepEqual(await access(), [5, 0]);
  await change(18, 0);
  await claims.backfill();
  await claims.deliver(admin);
  assert.deepEqual(await access(), [0, 0]);
  const { rows } = await owner.query(`SELECT evidence,disposition,a.revision FROM audit_events a
    JOIN claim_bindings b ON b.id=a.binding_id JOIN pending_grants g ON g.collection_id=a.collection_id
      AND g.source=b.source AND g.username=b.username ORDER BY a.revision`);
  assert.deepEqual(rows, [
    { evidence: 'proof-18', disposition: 'bound', revision: 2 },
    { evidence: 'admin', disposition: 'bound', revision: 3 },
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
  await claims.deliver(await sign());
  assert.deepEqual(await grant(), manager);
  await change(18, 1);
  await claims.backfill();
  assert.deepEqual(await access(), [1, 0]);
  await claims.deliver(await sign({ username: 'secret', evidence: 'second' }));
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
  await claims.deliver(await sign({ username: 'secret', evidence: 'admin' }));
  const edit = await sign();
  const add = await sign({ username: 'Alias', evidence: 'add' });
  let deliveries;
  await change(18, 0, async () => {
    deliveries = Promise.all([claims.deliver(edit), claims.deliver(add)]);
    await waitForBlocked('signpuddle_claims', 2);
  });
  assert.deepEqual(await deliveries, ['accepted', 'accepted']);
  assert.deepEqual(await access(), [5, 0]);
  await change(18, 0);
  await claims.deliver(edit);
  await claims.deliver(add);
  await claims.backfill();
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
  await claims.deliver(await sign());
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
  await claims.deliver(await sign());
  await claims.deliver(await sign({ username: ' Secret ', evidence: 'other' }));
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
  assert.equal(await claims.deliver(await sign()), 'accepted');
  await claims.backfill();
  assert.deepEqual(await access(), []);
  assert.deepEqual(await claimHistory(), []);
  assert.equal((await owner.query('SELECT FROM collection_grants')).rowCount, 0);
  assert.equal((await owner.query("SELECT FROM pending_grants WHERE disposition='pending'")).rowCount, 4);
});

test('a pending level that no longer matches its imported checkpoint stays inactive', async t => {
  const { run } = await snapshot(t);
  await run('--apply');
  await owner.query("UPDATE pending_grants SET level=5 WHERE username='Secret'");
  await claims.deliver(await sign());
  assert.deepEqual(await access(), [0, 0]);
  assert.equal((await owner.query("SELECT * FROM audit_events WHERE result='mismatch'")).rowCount, 1);
});

test('a mismatched new name cannot trigger restoration and a drifted bound Admin cannot outrank Edit', async t => {
  const { run, source } = await snapshot(t);
  source.exec("INSERT INTO puddleuser VALUES ('sgn18','Alias',4)");
  await run('--apply');
  const change = await setupGrantAdministrator();
  await claims.deliver(await sign({ username: 'secret', evidence: 'admin' }));
  await change(18, 0);
  await owner.query("UPDATE pending_grants SET revision=revision+1 WHERE username='Alias'");
  await claims.deliver(await sign({ username: 'Alias', evidence: 'alias' }));
  assert.deepEqual(await access(), [0, 0]);
  await owner.query("UPDATE pending_grants SET level=4 WHERE username='secret'");
  await claims.deliver(await sign());
  await claims.backfill();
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
  const token = await sign();
  const { rows: [last] } = await owner.query('SELECT id FROM collections ORDER BY id DESC LIMIT 1');
  await owner.query(`ALTER TABLE audit_events ADD CONSTRAINT fail_last_claim
    CHECK (action <> 'legacy-claim' OR collection_id <> '${last.id}')`);
  try {
    await assert.rejects(claims.deliver(token), { code: '23514', constraint: 'fail_last_claim' });
  } finally {
    await owner.query('ALTER TABLE audit_events DROP CONSTRAINT fail_last_claim');
  }
  assert.deepEqual(await access(), [0, 0]);
  assert.equal((await owner.query('SELECT * FROM claim_bindings')).rowCount, 0);
  assert.equal((await owner.query("SELECT FROM audit_events WHERE action='legacy-claim'")).rowCount, 0);
  assert.equal((await owner.query("SELECT FROM pending_grants WHERE disposition='pending'")).rowCount, 4);
  assert.equal((await owner.query(`SELECT FROM collections JOIN migration_items ON collection_id=id
    WHERE entity='collections' AND policy_revision=1 AND revision=1`)).rowCount, 2);
  await claims.deliver(token);
  assert.deepEqual(await access(), [3, 2]);
  assert.equal((await owner.query("SELECT FROM audit_events WHERE action='legacy-claim'")).rowCount, 2);
});

test('the claim consumer refuses a standalone local account namespace', async () => {
  const { rows: [installation] } = await owner.query('SELECT issuer FROM local_installation');
  assert.throws(() => legacyClaims(pool, { issuer: installation.issuer, audience, key: keys.publicKey }));
});

test('a fresh signature is required for backdated evidence even before JWT expiry', async t => {
  const { run } = await snapshot(t);
  await run('--apply');
  const now = Math.floor(Date.now() / 1000);
  t.mock.timers.enable({ apis: ['Date'], now: now * 1000 });
  const token = await sign({ exp: now + 600 });
  t.mock.timers.tick(121_000);
  assert.equal(await claims.deliver(token), 'review');
  assert.deepEqual(await access(), [0, 0]);
  assert.equal(await claims.deliver(await sign({ iat: now + 1 })), 'accepted');
  assert.deepEqual(await access(), [3, 0]);
});

test('a claim without a grant transfers only exact historical ownership and preserves credit', async t => {
  const { run, source } = await legacySnapshot(t, importer, 18, 19, 20);
  const add = ownerExport(source);
  add(18, 'Secret');
  add(19, 'secret');
  source.exec("UPDATE entries SET attribution='Secret' WHERE sgn=20");
  await run('--apply');
  await claims.deliver(await sign());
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
  const first = await sign();
  await claims.deliver(first);
  const applied = { legacy_sgn: 18, subject: sub, evidence: 'proof-18', revision: 1, legacy_sid: 9 };
  await assertTransfers([applied]);
  assert.equal((await run('--resume')).owners.transferred, 1);
  // Even clearing the current owner must not make a consumed alias eligible again.
  await owner.query('UPDATE entries SET owner_id=NULL');
  await claims.deliver(first);
  await claims.deliver(await sign({ username: 'Alias', evidence: 'second' }));
  await claims.backfill();
  await assertTransfers([applied, { ...applied, legacy_sgn: 19, evidence: 'second' }]);
  assert.deepEqual((await owner.query(`SELECT legacy_sgn FROM entries JOIN collections ON collection_id=collections.id
    WHERE owner_id IS NOT NULL`)).rows, [{ legacy_sgn: 19 }]);
});

test('backfill finds ownership imported after proof and skips inactive or untrusted work', async t => {
  const { run, source } = await legacySnapshot(t, importer, 18, 19, 20, 21, 22, 23, 24, 25);
  const add = ownerExport(source);
  for (let sgn = 18; sgn <= 25; sgn++) add(sgn, 'Secret');
  add(23, 'Another');
  const token = await sign();
  await claims.deliver(token);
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
  await claims.deliver(token);
  await assertTransfers([]);
  await claims.backfill();
  await claims.backfill();
  await assertTransfers([{ legacy_sgn: 18, subject: sub, evidence: 'proof-18', revision: 1, legacy_sid: 9 }]);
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
  const tokens = [await sign(), await sign({ sub: rival, username: 'Alias', evidence: 'rival' })];
  let deliveries;
  await transaction(owner, async db => {
    await db.query(`UPDATE entries SET owner_id=(SELECT id FROM principals WHERE issuer=$1)
      WHERE collection_id=(SELECT id FROM collections WHERE legacy_sgn=19)`, [other]);
    deliveries = Promise.all(tokens.map(token => claims.deliver(token)));
    await waitForBlocked('signpuddle_claims', 2);
  });
  assert.deepEqual(await deliveries, ['accepted', 'accepted']);
  const { rows: [winner, assigned] } = await owner.query(`SELECT p.issuer,p.subject FROM entries e
    JOIN collections c ON c.id=e.collection_id JOIN principals p ON p.id=e.owner_id ORDER BY c.legacy_sgn`);
  assert.equal(winner.issuer, issuer);
  assert.ok([sub, rival].includes(winner.subject));
  assert.deepEqual(assigned, { issuer: other, subject: sub });
  await assertTransfers([{ legacy_sgn: 18, subject: winner.subject,
    evidence: winner.subject === sub ? 'proof-18' : 'rival', revision: 1, legacy_sid: 9 }]);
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
    delivery = claims.deliver(await sign());
    await waitForBlocked('signpuddle_claims', 1);
  });
  assert.equal((await importing).entries.accepted, 1);
  assert.equal(await delivery, 'accepted');
  await assertTransfers([{ legacy_sgn: 18, subject: sub, evidence: 'proof-18', revision: 2, legacy_sid: 9 }]);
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
  const token = await sign();
  await owner.query(`ALTER TABLE audit_events ADD CONSTRAINT fail_transfer
    CHECK (action <> 'legacy-claim' OR NOT new_policy ? 'entry_id')`);
  try {
    await assert.rejects(claims.deliver(token), { code: '23514', constraint: 'fail_transfer' });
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
  await claims.deliver(token);
  assert.deepEqual(await access(), [3, 0]);
  const first = { legacy_sgn: 18, legacy_sid: 9, subject: sub, evidence: 'proof-18', revision: 1 };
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
    const { provider, consumer, origin, cookie, siteGrants, request } = await signedInContributor(t);
    const { rows: [work, hidden, credit] } = await owner.query(`SELECT collection_id,e.id FROM entries e
      JOIN collections c ON c.id=e.collection_id ORDER BY c.legacy_sgn`);
    const collection = item => origin + '/en/collections/' + item.collection_id;
    const entry = item => collection(item) + '/entries/' + item.id;
    const split = async item => (await request(entry(item), cookie)).text();
    const before = await split(work);
    assert.match(before, /Imaginary author/);
    assert.doesNotMatch(before, /Secret|Edit Entry|connect-signpuddle|Linked identities|claim|link your/i);
    await consumer.deliver(await sign({ iss: provider.issuer }));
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
    const publish = name => page.getByRole('button', { name, exact: true }).press('Enter');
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
        await card.tap();
        await link(edit).waitFor();
        assert.equal(await page.evaluate(() => document.dir), locale === 'ar' ? 'rtl' : 'ltr');
        assert.doesNotMatch(await page.locator('main').innerText(), /Secret|claim|link your|Linked identities|الهويات المرتبطة|vincular/i);
        assert.equal(await page.locator('a[href*="connect-signpuddle"]').count(), 0);
        await fits();
        await page.goBack();
        assert.equal(page.url(), root + '?list=mine');
        await card.press('Enter');
        await link(edit).focus();
        assert.ok(await link(edit).evaluate(el => document.activeElement === el));
        await link(edit).press('Enter');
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
