import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:https';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import tls from 'node:tls';
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import express from 'express';

export async function httpsFixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'signpuddle-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', '/CN=synthetic', '-addext', 'subjectAltName=IP:127.0.0.1,IP:127.0.0.2,IP:127.0.0.3',
    '-keyout', 'key.pem', '-out', 'cert.pem'], { cwd: dir, stdio: 'ignore' });
  const cert = await readFile(join(dir, 'cert.pem'), 'utf8');
  const key = await readFile(join(dir, 'key.pem'));
  const original = tls.getCACertificates();
  tls.setDefaultCACertificates([cert]);
  t.after(() => tls.setDefaultCACertificates(original));
  return async (host, app) => {
    const server = createServer({ key, cert }, app).listen(0, host);
    await once(server, 'listening');
    t.after(() => server[Symbol.asyncDispose]());
    return 'https://' + host + ':' + server.address().port;
  };
}

export async function login(listen, host) {
  const app = express();
  const issuer = await listen(host, app);
  const metadata = {
    issuer, authorization_endpoint: issuer + '/authorize', token_endpoint: issuer + '/exchange',
    jwks_uri: issuer + '/keys', userinfo_endpoint: issuer + '/me', end_session_endpoint: issuer + '/end',
    revocation_endpoint: issuer + '/revoke', authorization_response_iss_parameter_supported: true,
    id_token_signing_alg_values_supported: ['RS256'],
  };
  app.get('/.well-known/openid-configuration', (_req, res) => response.unavailable ? res.sendStatus(503) : res.json(metadata));
  const codes = new Map();
  const tokens = new Set();
  const subject = '9a3efced-f923-4646-8453-21ea37760e26';
  const response = {};
  const keys = () => generateKeyPairSync('rsa', { modulusLength: 2048 });
  let key = keys();
  let kid = randomUUID();
  function rotate() {
    key = keys();
    kid = randomUUID();
  }
  app.get('/keys', (_req, res) => res.json({ keys: [
    { ...key.publicKey.export({ format: 'jwk' }), kid, alg: 'RS256', use: 'sig' },
  ] }));
  app.get('/authorize', (req, res) => {
    const { state, nonce, code_challenge, redirect_uri } = req.query;
    const code = randomUUID();
    codes.set(code, { nonce, code_challenge, redirect_uri });
    res.redirect(redirect_uri + '?' + new URLSearchParams({ state, iss: issuer, code }));
  });
  app.post('/exchange', express.urlencoded({ extended: false }), (req, res) => {
    const grant = codes.get(req.body.code);
    codes.delete(req.body.code);
    if (!grant || req.body.grant_type !== 'authorization_code' ||
        req.body.redirect_uri !== grant.redirect_uri ||
        req.headers.authorization !== 'Basic ' + Buffer.from('synthetic:synthetic%2Dsecret').toString('base64') ||
        createHash('sha256').update(req.body.code_verifier).digest('base64url') !== grant.code_challenge) {
      return res.status(400).json({ error: 'invalid_grant' });
    }
    const access_token = randomUUID();
    tokens.add(access_token);
    const now = Math.floor(Date.now() / 1000);
    const claims = {
      iss: issuer, sub: subject, aud: 'synthetic', sid: randomUUID(), nonce: grant.nonce,
      auth_time: now, iat: now, exp: now + 600,
      at_hash: createHash('sha256').update(access_token).digest().subarray(0, 16).toString('base64url'),
    };
    Object.assign(claims, response.claims);
    const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
    const payload = encode({ alg: response.alg ?? 'RS256', kid }) + '.' + encode(claims);
    const id_token = payload + '.' + sign('RSA-SHA256', Buffer.from(payload), response.signer ?? key.privateKey).toString('base64url');
    res.json({ id_token, access_token, token_type: 'Bearer', expires_in: response.expiresIn ?? 600, scope: 'openid profile' });
  });
  app.get('/end', (req, res) => res.redirect(req.query.post_logout_redirect_uri));
  app.get('/me', (req, res) => {
    if (!tokens.has(req.headers.authorization?.replace(/^Bearer /, ''))) return res.sendStatus(401);
    res.json({ sub: subject, locale: 'pt-BR', ...response.profile });
  });
  return { issuer, metadata, response, rotate, get signer() { return key.privateKey; } };
}
