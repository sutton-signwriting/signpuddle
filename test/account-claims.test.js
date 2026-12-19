import assert from 'node:assert/strict';
import { before, beforeEach, test } from 'node:test';
import { createClaimReceiver } from '../dist/account-claims.js';
import { claimDatabase, pairedServices, staging, production } from '../support/claims.js';

const sub = '00000000-0000-4000-8000-000000000018';
const claim_id = 'aaaaaaaa-0000-4000-8000-000000000018';
const identity = { sub, claim_id, legacy_username: '  Test e\u0301 É 👐 ' };
let owner, pool, stage, live;

before(async t => {
  ({ owner, pool } = await claimDatabase(t));
  ({ stage, live } = await pairedServices(t, pool));
});

beforeEach(async () => {
  await owner.query('TRUNCATE principals CASCADE');
});

test('each paired issuer gets a receipt after committing its exact identity without a browser session', async () => {
  for (const [service, { issuer }] of [[stage, staging], [live, production]]) {
    assert.equal(await service.deliver(service.sign(identity)), 204);
    const { rows } = await owner.query(`SELECT subject AS sub, evidence AS claim_id, username AS legacy_username
      FROM claim_bindings b JOIN principals p ON b.principal_id=p.id WHERE b.issuer=$1`, [issuer]);
    assert.deepEqual(rows, [identity]);
  }
  assert.equal((await owner.query('SELECT FROM partner_sessions')).rowCount, 0);
});

test('refuse independent, local, apex and mixed registrations', () => {
  for (const settings of [
    { AUTH_MODE: 'local' }, { SIGNPUDDLE_ORIGIN: 'https://signpuddle.org' },
    { SIGNPUDDLE_ORIGIN: 'https://private.example', OIDC_ISSUER: staging.issuer, OIDC_CLIENT_ID: staging.client },
    { OIDC_ISSUER: production.issuer }, { OIDC_CLIENT_ID: production.client },
  ]) assert.throws(() => createClaimReceiver(pool, { ...stage.env, ...settings }), /registration/);
});

test('only an exact service POST with a bounded raw JWT can bind a name', async () => {
  const token = stage.sign(identity);
  for (const options of [
    { method: 'PUT' }, { path: '/en/account-claims' }, { path: '/account-claims/' },
    { path: '/ACCOUNT-CLAIMS' }, { path: '/account-claims?extra' },
    { headers: { host: production.host, 'x-forwarded-host': staging.host } },
    { headers: { host: staging.host + ':443' } },
  ]) assert.equal(await stage.deliver(token, options), 404);
  for (const headers of [
    { 'content-type': 'application/json' }, { 'content-type': 'application/jwt; charset=UTF-8' },
    { 'content-type': 'text/plain' }, { 'content-type': '' }, { 'content-encoding': 'gzip' },
  ]) assert.equal(await stage.deliver(token, { headers }), 415);
  assert.equal(await stage.deliver('a'.repeat(16385)), 413);
  for (const bad of ['', token + '\n', ' ' + token, token + '=', 'a.b.c', Buffer.concat([Buffer.from([255]), Buffer.from(token)])]) {
    assert.equal(await stage.deliver(bad), 400);
  }
  assert.equal((await owner.query('SELECT FROM principals')).rowCount, 0);
});

test('verify the complete Login proof before any lookup, even for accepted references', async t => {
  const now = Math.floor(Date.now() / 1000);
  t.mock.timers.enable({ apis: ['Date'], now: now * 1000 });
  const { deliver, sign, audience } = stage;
  const token = sign(identity);
  const [header, payload, signature] = token.split('.');
  const changed = sign({ ...identity, legacy_username: 'Other' }).split('.')[1];
  // A noncanonical final sextet can decode to the same RSA signature bytes.
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  const alternate = token.slice(0, -1) + alphabet[alphabet.indexOf(token.at(-1)) + 1];
  const malformed = [
    alternate,
    header + '.' + changed + '.' + signature, header + '.' + payload + '.' + signature.slice(1),
    sign(identity, {}, live.provider.signer), live.sign(identity),
    ...[{ kid: '' }, { kid: undefined }, { kid: 'missing' }, { kid: 7 }, { typ: undefined },
      { typ: 'sp20-claim+jwt' }, { typ: 'ACCOUNT-CLAIM+JWT' }, { alg: 'HS256' }].map(h => sign(identity, h)),
    ...[{ iss: production.issuer }, { iss: staging.issuer + '/' }, { aud: [audience] }, { aud: [audience, 'x'] },
      { aud: audience + '/' }, { aud: staging.client }, { aud: live.audience }, { client_id: production.client },
      { client_id: undefined }, { source: 'sp21' }, { sub: 'bad' }, { sub: [sub] }, { claim_id: 'bad' },
      { claim_id: undefined }, { legacy_username: '' }, { legacy_username: 1 }, { legacy_username: 'x\0' },
      { legacy_username: '\ud800' }, { legacy_username: '\udfff' }, { verified: true }, { email: 'a@example.test' },
      { iat: now + 1, exp: now + 61 }, { iat: now - 60, exp: now }, { iat: now - .5, exp: now + 59.5 },
      { exp: now + 59 }, { exp: now + 61 }, { exp: undefined }, { iat: undefined },
    ].map(fields => sign({ ...identity, ...fields })),
  ];
  for (const bad of malformed) assert.equal(await deliver(bad), 400);
  assert.equal((await owner.query('SELECT FROM principals')).rowCount, 0);
  assert.equal(await deliver(token), 204);
  for (const bad of malformed) assert.equal(await deliver(bad), 400);
  t.mock.timers.tick(59_000);
  assert.equal(await deliver(token), 204);
  t.mock.timers.tick(1000);
  assert.equal(await deliver(token), 400);
  const retry = sign(identity);
  assert.notEqual(retry, token);
  assert.equal(await (await stage.start())(retry), 204);
  assert.equal((await owner.query('SELECT FROM claim_bindings')).rowCount, 1);
  assert.equal((await owner.query('SELECT FROM claim_reviews')).rowCount, 0);
});

test('rotating discovered JWKS accepts both overlapping kids and fences retired keys', async t => {
  const deliver = await live.start();
  const { provider, sign } = live;
  const now = Date.now();
  t.mock.timers.enable({ apis: ['Date'], now });
  const old = sign(identity);
  assert.equal(await deliver(old), 204);
  provider.rotate(true);
  t.mock.timers.tick(31_000);
  const fresh = sign(identity);
  assert.equal(await deliver(fresh), 204);
  assert.equal(await deliver(old), 204);
  provider.rotate();
  t.mock.timers.tick(31_000);
  assert.equal(await deliver(sign(identity)), 204);
  assert.equal(await deliver(fresh), 400);
  assert.equal((await owner.query('SELECT FROM claim_bindings')).rowCount, 1);
});

test('discovery and JWKS outages and a foreign key endpoint never acknowledge, recovery can retry', async () => {
  const { provider, sign } = stage;
  const deliver = await stage.start();
  const token = sign(identity);
  const { jwks_uri } = provider.metadata;
  try {
    provider.metadata.jwks_uri = production.issuer + '/keys';
    assert.equal(await deliver(token), 503);
    provider.metadata.jwks_uri = jwks_uri;
    provider.response.unavailable = true;
    assert.equal(await deliver(token), 503);
    provider.response.unavailable = false;
    provider.response.keysUnavailable = true;
    assert.equal(await deliver(token), 503);
    assert.equal((await owner.query('SELECT FROM principals')).rowCount, 0);
  } finally {
    provider.metadata.jwks_uri = jwks_uri;
    provider.response.unavailable = provider.response.keysUnavailable = false;
  }
  assert.equal(await deliver(token), 204);
});

for (const collision of ['claim_id', 'legacy_username']) {
  test('simultaneous claims conflicting on ' + collision + ' bind only the winning principal', async () => {
    const rival = {
      sub: '00000000-0000-4000-8000-000000000019',
      claim_id: 'bbbbbbbb-0000-4000-8000-000000000019',
      legacy_username: 'different',
      [collision]: identity[collision],
    };
    const contenders = [identity, rival];
    const results = await Promise.all(contenders.map(fields => stage.deliver(stage.sign(fields))));
    assert.deepEqual([...results].sort(), [204, 409]);
    const winner = contenders[results.indexOf(204)];
    assert.deepEqual((await owner.query(`SELECT subject AS sub, evidence AS claim_id, username AS legacy_username
      FROM principals p LEFT JOIN claim_bindings b ON b.principal_id=p.id`)).rows, [winner]);
    assert.equal((await owner.query("SELECT FROM claim_reviews WHERE reason='conflict'")).rowCount, 1);
  });
}

test('commit failure gives no receipt, rolls back even the new principal and permits retry', async () => {
  const token = stage.sign(identity);
  await owner.query(`CREATE FUNCTION fail_commit() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'synthetic commit failure'; END $$;
    CREATE CONSTRAINT TRIGGER no_commit AFTER INSERT ON claim_bindings
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fail_commit()`);
  try {
    assert.equal(await stage.deliver(token), 503);
    assert.equal((await owner.query('SELECT FROM principals')).rowCount, 0);
    assert.equal((await owner.query('SELECT FROM claim_bindings')).rowCount, 0);
  } finally {
    await owner.query('DROP FUNCTION fail_commit() CASCADE');
  }
  assert.equal(await stage.deliver(token), 204);
});

test('database outage cannot acknowledge repeats and invalid proof is still rejected before storage', async () => {
  const token = stage.sign(identity);
  assert.equal(await stage.deliver(token), 204);
  await owner.query('ALTER ROLE signpuddle_claims NOLOGIN');
  try {
    await owner.query("SELECT pg_terminate_backend(pid, 1000) FROM pg_stat_activity WHERE usename='signpuddle_claims'");
    assert.equal(await stage.deliver(token), 503);
    assert.equal(await stage.deliver(stage.sign({ ...identity, exp: 1 })), 400);
  } finally {
    await owner.query('ALTER ROLE signpuddle_claims LOGIN');
  }
  assert.equal(await stage.deliver(token), 204);
  assert.equal((await owner.query('SELECT FROM claim_bindings')).rowCount, 1);
});
