import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readlink, rm, writeFile } from 'node:fs/promises';
import * as oidc from 'openid-client';
import { httpsFixture, login } from '../support/login.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { configureLogin, exchange, renew } from '../dist/login.js';

const staging = {
  SIGNPUDDLE_ORIGIN: 'https://test.signpuddle.org', OIDC_CLIENT_SECRET: 'synthetic-secret',
  CF_ACCESS_CLIENT_ID: 'synthetic-id', CF_ACCESS_CLIENT_SECRET: 'synthetic-access',
};
const issuer = 'https://login-test.signwriting.org';

const production = {
  SIGNPUDDLE_ORIGIN: 'https://www.signpuddle.org', OIDC_CLIENT_SECRET: 'synthetic-production',
};

test('paired production uses its own literal Login site, audience and browser destinations', () => {
  const registration = configureLogin(production);
  assert.equal(registration.site, 'www.signpuddle.org');
  assert.equal(registration.issuer, 'https://login.signwriting.org');
  assert.equal(registration.clientId, 'signpuddle-www');
  assert.equal(registration.callback, 'https://www.signpuddle.org/auth/callback');
  assert.equal(registration.signedOut, 'https://www.signpuddle.org/signed-out');
  for (const settings of [
    { OIDC_SITE: 'signpuddle.org' }, { OIDC_CLIENT_ID: 'signpuddle' },
    { OIDC_ISSUER: issuer }, { OIDC_CLIENT_ID: 'signpuddle-test' }, { OIDC_CLIENT_SECRET: ' ' },
  ]) assert.throws(() => configureLogin({ ...production, ...settings }), /Login registration/);
});

test('a Nexus registration cannot fall back to independent OIDC under another host or port', () => {
  for (const origin of ['https://www.signpuddle.org:444', 'https://www.signpuddle.org.']) {
    assert.throws(() => configureLogin({
      ...production, SIGNPUDDLE_ORIGIN: origin, OIDC_SITE: 'independent.test',
      OIDC_ISSUER: 'https://login.example', OIDC_CLIENT_ID: 'synthetic',
    }), /Login registration/);
  }
  assert.throws(() => configureLogin({
    ...production, SIGNPUDDLE_ORIGIN: 'https://other.test', OIDC_SITE: 'www.signpuddle.org',
    OIDC_ISSUER: 'https://login.signwriting.org', OIDC_CLIENT_ID: 'signpuddle-www',
  }), /Login registration/);
});

test('only the staging registration can use Login Access credentials', () => {
  for (const settings of [
    { SIGNPUDDLE_ORIGIN: 'https://signpuddle.org' },
    { SIGNPUDDLE_ORIGIN: 'https://independent.test', OIDC_ISSUER: issuer, OIDC_CLIENT_ID: 'example' },
    { SIGNPUDDLE_ORIGIN: production.SIGNPUDDLE_ORIGIN },
    { CF_ACCESS_CLIENT_SECRET: staging.OIDC_CLIENT_SECRET },
    { CF_ACCESS_CLIENT_SECRET: 'A'.repeat(43), PARTNER_TOKEN_KEY: 'A'.repeat(43) },
    { CF_ACCESS_CLIENT_SECRET: undefined }, { CF_ACCESS_CLIENT_ID: '' },
  ]) assert.throws(() => configureLogin({ ...staging, ...settings }), /Access/);
});

test('staging Login gates discovery, JWKS, exchange, UserInfo, renewal and revocation without redirecting credentials', async t => {
  const listen = await httpsFixture(t);
  let local;
  const provider = await login(async (host, app) => {
    local = await listen(host, app);
    return issuer;
  }, '127.0.0.2', 'signpuddle-test');
  provider.response.renew = true;
  const request = fetch;
  const paths = new Set();
  t.mock.method(globalThis, 'fetch', (url, options) => {
    const target = new URL(url);
    assert.equal(target.origin, issuer);
    assert.equal(options.redirect, 'manual');
    const headers = new Headers(options.headers);
    assert.equal(headers.get('cf-access-client-id'), 'synthetic-id');
    assert.equal(headers.get('cf-access-client-secret'), 'synthetic-access');
    if (['/exchange', '/revoke'].includes(target.pathname)) assert.match(headers.get('authorization'), /^Basic /);
    if (target.pathname === '/me') assert.match(headers.get('authorization'), /^Bearer /);
    paths.add(target.pathname);
    return request(local + target.pathname, options);
  });
  const registration = configureLogin({ ...staging, OIDC_ALLOW_RENEWAL: 'true', PARTNER_TOKEN_KEY: 'A'.repeat(43) });
  const config = await registration.configuration();
  const verifier = oidc.randomPKCECodeVerifier();
  const challenge = await oidc.calculatePKCECodeChallenge(verifier);
  const start = await request(local + '/authorize?' + new URLSearchParams({
    redirect_uri: registration.callback, state: 'test', nonce: 'nonce', code_challenge: challenge,
  }), { redirect: 'manual' });
  const result = await exchange(registration, new URL(start.headers.get('location')), 'nonce', verifier, 'sign-in');
  const rotated = await renew(registration, result.refreshToken, { user_active: '1', last_activity: '123' });
  await oidc.tokenRevocation(config, rotated.refreshToken, { token_type_hint: 'refresh_token' });
  assert.equal(provider.renewals.size, 0);
  assert.deepEqual(paths, new Set(['/.well-known/openid-configuration', '/keys', '/exchange', '/me', '/revoke']));
  provider.metadata.jwks_uri = 'https://login.signwriting.org/keys';
  await assert.rejects(configureLogin(staging).configuration(), /Invalid Login discovery/);
});

test('a staging Access redirect stops at the trusted issuer', async t => {
  const destinations = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    destinations.push(String(url));
    assert.equal(options.redirect, 'manual');
    return Response.redirect('https://login.signwriting.org/discovery', 307);
  });
  await assert.rejects(configureLogin(staging).configuration());
  assert.deepEqual(destinations, ['https://login-test.signwriting.org/.well-known/openid-configuration']);
});

test('staging smoke only requests challenges for explicit Access checks', async () => {
  const { stagingAccessRequired } = await import('../deploy/smoke.mjs');
  assert.equal(stagingAccessRequired({}, 'collection'), false);
  assert.equal(stagingAccessRequired({ CF_ACCESS_REQUIRED: '1' }, 'collection'), true);
  assert.equal(stagingAccessRequired({}, '--check-gate'), true);
});

test('only an Access challenge confirms the public gate, including on logout and static paths', async () => {
  const { accessChallenge } = await import('../deploy/smoke.mjs');
  for (const status of [200, 401, 403, 502]) {
    assert.equal(accessChallenge(issuer, new Response(null, { status })), false);
  }
  assert.equal(accessChallenge(issuer, Response.redirect('https://elsewhere.test/')), false);
  assert.equal(accessChallenge(issuer, Response.redirect('https://team.cloudflareaccess.com/cdn-cgi/access/login')), true);
  assert.equal(accessChallenge(issuer, Response.redirect(issuer + '/cdn-cgi/access/login')), true);
});

test('Nexus logout follows the web listener, including deployment overrides', () => {
  for (const [host, port] of [['test.signpuddle.org', 3201], ['signpuddle.org', 3200], ['www.signpuddle.org', 3200]]) {
    const env = { SIGNPUDDLE_ORIGIN: 'https://' + host, OIDC_CLIENT_SECRET: 'synthetic' };
    assert.equal(configureLogin(env).logoutPort, port);
    assert.equal(configureLogin({ ...env, SIGNPUDDLE_PORT: '4200' }).logoutPort, 4200);
  }
});

test('start binds each service to its instance and rejects incomplete staging Access settings', async t => {
  const dir = await mkdtemp('/tmp/nexus-start-');
  t.after(() => rm(dir, { recursive: true }));
  await writeFile(dir + '/id', '#!/bin/sh\necho "$ACCOUNT"', { mode: 0o755 });
  await writeFile(dir + '/node', '#!/bin/sh\necho "$PORT $PGPORT $DATABASE_URL $MEDIA_ROOT $SIGNPUDDLE_ORIGIN"\ncase "$DATABASE_URL" in *_claims@*) echo "$@" ;; esac', { mode: 0o755 });
  const start = (instance, role, settings = {}) => execFileSync('deploy/start', [instance, role], {
    encoding: 'utf8', stdio: 'pipe', env: {
      PATH: dir + ':/usr/bin', PGPASSWORD: 'synthetic',
      ACCOUNT: instance === 'staging' ? 'svc-signpuddle-test' : 'svc-signpuddle', ...settings,
    },
  }).trim();
  assert.equal(start('production', 'web'), '3200 5432 postgres://signpuddle_web@127.0.0.1:5432/signpuddle /var/lib/svc-signpuddle https://signpuddle.org');
  const credentials = { CF_ACCESS_CLIENT_ID: 'id', CF_ACCESS_CLIENT_SECRET: 'secret' };
  assert.throws(() => start('production', 'claims'), /paired origin/);
  assert.throws(() => start('production', 'reconcile-claims'), /paired origin/);
  assert.throws(() => start('staging', 'reconcile-claims'));
  assert.equal(start('staging', 'reconcile-claims', { ACCOUNT: 'svc-signpuddle-test-claims' }),
    '3211 5432 postgres://signpuddle_test_claims@127.0.0.1:5432/signpuddle_test /var/lib/svc-signpuddle-test https://test.signpuddle.org\ndist/reconcile-claims.js');
  for (const port of ['3201', '03201', '3281', '0', '65536', 'abc']) {
    const env = { SIGNPUDDLE_CLAIMS_PORT: port };
    assert.throws(() => start('staging', 'claims', env), /dedicated port/);
    assert.throws(() => execFileSync('deploy/nginx/render', ['staging', '--claims'], { env, stdio: 'pipe' }), /dedicated port/);
  }
  assert.throws(() => start('staging', 'claims'));
  assert.throws(() => start('production', 'claims', production));
  assert.equal(start('staging', 'claims', { ACCOUNT: 'svc-signpuddle-test-claims' }),
    '3211 5432 postgres://signpuddle_test_claims@127.0.0.1:5432/signpuddle_test /var/lib/svc-signpuddle-test https://test.signpuddle.org\ndist/server.js --claims');
  assert.equal(start('production', 'claims', { ...production, ACCOUNT: 'svc-signpuddle-claims', SIGNPUDDLE_CLAIMS_PORT: '4210' }),
    '4210 5432 postgres://signpuddle_claims@127.0.0.1:5432/signpuddle /var/lib/svc-signpuddle https://www.signpuddle.org\ndist/server.js --claims');
  for (const role of ['web', 'worker', 'activity']) {
    assert.equal(start('production', role, { SIGNPUDDLE_ORIGIN: production.SIGNPUDDLE_ORIGIN }),
      `3200 5432 postgres://signpuddle_${role}@127.0.0.1:5432/signpuddle /var/lib/svc-signpuddle https://www.signpuddle.org`);
    for (const [instance, settings] of [
      ['production', { SIGNPUDDLE_ORIGIN: staging.SIGNPUDDLE_ORIGIN }], ['staging', production],
      ['production', { SIGNPUDDLE_ORIGIN: 'http://www.signpuddle.org' }], ['production', { AUTH_MODE: 'local' }],
    ]) {
      assert.throws(() => start(instance, role, settings), /Invalid Nexus/);
      assert.throws(() => execFileSync('deploy/nginx/render', [instance], { env: settings, stdio: 'pipe' }), /Invalid Nexus/);
    }
    const expected = `3201 5432 postgres://signpuddle_test_${role}@127.0.0.1:5432/signpuddle_test /var/lib/svc-signpuddle-test https://test.signpuddle.org`;
    assert.equal(start('staging', role), expected);
    assert.equal(start('staging', role, credentials), expected);
    assert.equal(start('staging', role, { CF_ACCESS_REQUIRED: '1', ...credentials }), expected);
    for (const settings of [{ CF_ACCESS_REQUIRED: '1' }, { CF_ACCESS_CLIENT_ID: 'id' }, { CF_ACCESS_CLIENT_SECRET: 'secret' }]) {
      assert.throws(() => start('staging', role, settings), /Missing staging Access/);
    }
  }
  const env = { PGPORT: '5544', SIGNPUDDLE_PORT: '4201', SIGNPUDDLE_ORIGIN_PORT: '4281', MEDIA_ROOT: '/data/test' };
  assert.equal(start('staging', 'web', env), '4201 5544 postgres://signpuddle_test_web@127.0.0.1:5544/signpuddle_test /data/test https://test.signpuddle.org');
  const nginx = execFileSync('deploy/nginx/render', ['staging'], { env, encoding: 'utf8' });
  for (const binding of ['listen 127.0.0.1:4281;', 'proxy_pass http://127.0.0.1:4201;',
    'alias /data/test/media/public/;', 'alias /data/test/exports/live/;']) assert.ok(nginx.includes(binding));
});

test('switch updates current under the selected release root', async t => {
  const root = await mkdtemp('/tmp/nexus-switch-');
  t.after(() => rm(root, { recursive: true }));
  for (const sha of ['a'.repeat(40), 'b'.repeat(40)]) {
    const path = root + '/releases/' + sha;
    await mkdir(path + '/dist', { recursive: true });
    await writeFile(path + '/REVISION', sha);
    for (const file of ['server', 'worker']) await writeFile(path + '/dist/' + file + '.js', '');
    execFileSync('deploy/switch', ['staging', sha], { env: { SIGNPUDDLE_RELEASE_ROOT: root } });
    assert.equal(await readlink(root + '/current'), 'releases/' + sha);
  }
});
