import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { once } from 'node:events';
import { request } from 'node:https';
import { execFileSync } from 'node:child_process';
import { Pool } from 'pg';
import { docker, startDatabase } from './service.js';
import { mock } from 'node:test';
import { httpsFixture, login } from './login.js';
import { createClaimReceiver } from '../dist/account-claims.js';

export const staging = {
  host: 'test.signpuddle.org', issuer: 'https://login-test.signwriting.org',
  client: 'signpuddle-test', secret: 'synthetic staging secret with UTF-8 ñ',
};
export const production = {
  host: 'www.signpuddle.org', issuer: 'https://login.signwriting.org',
  client: 'signpuddle-www', secret: 'synthetic production secret with UTF-8 ü',
};

export async function claimDatabase(t) {
  let owner, pool;
  // Close idle connections before startDatabase removes its container.
  t.after(() => Promise.all([owner?.end(), pool?.end()]));
  const { ownerUrl, webUrl, container } = await startDatabase(t);
  execFileSync(process.execPath, ['dist/migrate.js'], { env: { DATABASE_URL: ownerUrl } });
  owner = new Pool({ connectionString: ownerUrl });
  const url = new URL(ownerUrl);
  url.username = 'signpuddle_claims';
  url.password = 'synthetic';
  pool = new Pool({ connectionString: url.href, statement_timeout: 2000 });
  pool.on('error', () => {});
  await owner.query(`CREATE ROLE signpuddle_claims LOGIN PASSWORD 'synthetic';
    GRANT CONNECT ON DATABASE health_test TO signpuddle_claims`);
  await docker('cp', 'db/claim-grants.sql', container + ':/tmp/claim-grants.sql');
  await docker('exec', container, 'psql', '-X', '-v', 'ON_ERROR_STOP=1', '-v', 'claims=signpuddle_claims',
    '-U', 'postgres', '-d', 'health_test', '-f', '/tmp/claim-grants.sql');
  url.username = 'signpuddle_import';
  return { owner, pool, webUrl, importer: url.href };
}

export async function pairedServices(t, pool) {
  const listen = await httpsFixture(t);
  const destinations = new Map();
  const send = fetch;
  const transport = mock.method(globalThis, 'fetch', (url, options) => {
    const target = new URL(url);
    if (target.hostname === '127.0.0.1') return send(url, options);
    const local = destinations.get(target.origin);
    assert.ok(local, 'Unexpected Login destination');
    return send(local + target.pathname + target.search, options);
  });
  t.after(() => transport.mock.restore());

  async function pair({ host, issuer, client, secret }) {
    const provider = await login(async (address, app) => {
      destinations.set(issuer, await listen(address, app));
      return issuer;
    }, '127.0.0.2');
    const env = { SIGNPUDDLE_ORIGIN: 'https://' + host, OIDC_CLIENT_SECRET: secret };
    const audience = env.SIGNPUDDLE_ORIGIN + '/account-claims';
    const encoder = new TextEncoder();
    const key = await webcrypto.subtle.importKey('raw', encoder.encode(secret),
      { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    function sign(fields, header, signer) {
      const now = Math.floor(Date.now() / 1000);
      return provider.jwt({
        iss: issuer, aud: audience, client_id: client, source: 'sp20',
        iat: now, exp: now + 60, ...fields,
      }, { typ: 'account-claim+jwt', ...header }, signer);
    }
    async function receiptFor(token) {
      const expected = await webcrypto.subtle.sign('HMAC', key, encoder.encode('account-claim-accepted:' + token));
      return Buffer.from(expected).toString('base64url');
    }
    async function start() {
      const local = await listen('127.0.0.3', createClaimReceiver(pool, env));
      return async (token, { path = '/account-claims', method = 'POST', headers, signal, onReceipt, loseResponse } = {}) => {
        const req = request(local + path, { method, signal, servername: '', headers: { host, 'content-type': 'application/jwt', ...headers } });
        // Let the receiver commit normally but withhold the response from Login.
        if (loseResponse) req.once('finish', () => req.socket.pause());
        req.end(token);
        const [response] = await once(req, 'response');
        const chunks = [];
        for await (const chunk of response) chunks.push(chunk);
        assert.equal(Buffer.concat(chunks).length, 0);
        assert.equal(response.headers.location, undefined);
        assert.equal(response.headers['set-cookie'], undefined);
        assert.match(response.headers['cache-control'], /no-store/);
        const receipt = response.headers['signpuddle-claim-receipt'];
        if (response.statusCode === 204) {
          assert.equal(receipt, await receiptFor(token));
          onReceipt?.(receipt);
        } else assert.equal(receipt, undefined);
        return response.statusCode;
      };
    }
    return { provider, env, audience, sign, start, receiptFor, deliver: await start() };
  }
  return { listen, stage: await pair(staging), live: await pair(production) };
}
