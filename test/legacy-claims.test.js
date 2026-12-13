import { changeGrant } from '../dist/administration.js';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { before, beforeEach, test } from 'node:test';
import { generateKeyPair, SignJWT } from 'jose';
import { Pool } from 'pg';
import { startDatabase } from '../support/service.js';
import { legacySnapshot } from '../support/legacy.js';
import { legacyClaims } from '../dist/legacy-claims.js';

const issuer = 'https://login.synthetic.test';
const other = 'https://other.synthetic.test';
const audience = 'signpuddle-test';
const sub = '00000000-0000-4000-8000-000000000018';
const keys = await generateKeyPair('RS256');
let owner, importer, claims, pool;

before(async t => {
  t.after(() => Promise.all([owner?.end(), pool?.end()]));
  const { ownerUrl } = await startDatabase(t);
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
  await claims.backfill();
  assert.deepEqual(await access(), [5]);
  await run('--apply', 19);
  await claims.backfill();
  await claims.backfill();
  assert.deepEqual(await access(), [5, 4]);
  assert.deepEqual(await access(other), [0, 0]);
  assert.equal((await owner.query("SELECT * FROM audit_events WHERE action='legacy-claim'")).rowCount, 3);
});

test('local overrides and revocations block later names, duplicate delivery and backfill', async t => {
  const { run } = await snapshot(t);
  await run('--apply');
  const token = await sign();
  await claims.deliver(token);
  const { rows: [writer] } = await owner.query('SELECT id FROM principals WHERE issuer=$1', [issuer]);
  const { rows: [admin] } = await owner.query(`INSERT INTO principals(issuer,subject)
    VALUES ($1,gen_random_uuid()) RETURNING id`, [issuer]);
  const { rows: [first, second] } = await owner.query('SELECT * FROM collections ORDER BY legacy_sgn');
  const change = (item, level) => changeGrant(owner, item, admin.id, writer.id, level, 'grant', { mode: 'oidc', issuer });
  await change(first, 0);
  await change(second, 1);
  await claims.deliver(token);
  await claims.deliver(await sign({ username: 'secret', evidence: 'second' }));
  await claims.deliver(await sign({ username: ' Secret ', evidence: 'third' }));
  await claims.backfill();
  assert.deepEqual(await access(), [0, 1]);
  assert.equal((await owner.query("SELECT * FROM pending_grants WHERE disposition='review'")).rowCount, 2);
  assert.equal((await owner.query("SELECT * FROM audit_events WHERE result='local-override'")).rowCount, 2);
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

test('a pending level that no longer matches its imported checkpoint stays inactive', async t => {
  const { run } = await snapshot(t);
  await run('--apply');
  await owner.query("UPDATE pending_grants SET level=5 WHERE username='Secret'");
  await claims.deliver(await sign());
  assert.deepEqual(await access(), [0, 0]);
  assert.equal((await owner.query("SELECT * FROM audit_events WHERE result='mismatch'")).rowCount, 1);
});

test('audit failure rolls back the binding and all matching Collections so a retry can finish', async t => {
  const { run, source } = await snapshot(t);
  source.exec("INSERT INTO puddleuser VALUES ('sgn19','Secret',2)");
  await run('--apply');
  const token = await sign();
  await owner.query('REVOKE INSERT ON audit_events FROM signpuddle_claims');
  try {
    await assert.rejects(claims.deliver(token), { code: '42501' });
  } finally {
    await owner.query('GRANT INSERT ON audit_events TO signpuddle_claims');
  }
  assert.deepEqual(await access(), [0, 0]);
  assert.equal((await owner.query('SELECT * FROM claim_bindings')).rowCount, 0);
  await claims.deliver(token);
  assert.deepEqual(await access(), [3, 2]);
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
