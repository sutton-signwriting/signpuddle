import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:https';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import tls from 'node:tls';
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import express from 'express';
import { loginInteractions } from './login-interactions.js';
import { grantVisits } from './service.js';

export async function useAccount(page, cookie, url) {
  const [name, value] = cookie.split('=');
  await page.context().addCookies([{ name, value, url, secure: true, httpOnly: true }]);
}

export function grantConfirmation(html) {
  const review = /name="review" value="([\w-]+)"/.exec(html)?.[1];
  assert.ok(review, 'Expected a grant confirmation form');
  return review;
}

export function formSender(get, origin, cookie, csrf) {
  return (url, data) => get(url, { method: 'POST', redirect: 'manual', headers: { origin, cookie },
    body: new URLSearchParams({ csrf, ...data }) });
}

export async function submitWithReview(get, origin, cookie, path, form) {
  const send = formSender(get, origin, cookie, form.csrf);
  return confirmSettings(await send(path, form), get, send);
}

export async function confirmSettings(response, get, post) {
  const url = response.headers.get('location');
  if (!url?.includes('/admin/settings/')) return response;
  assert.equal(response.status, 303);
  const page = await get(url);
  if (page.status !== 200) return page;
  return post(url, { action: 'confirm', review: grantConfirmation(await page.text()) });
}

export async function checkSessionLayout(page, locale) {
  assert.equal(await page.locator('html').getAttribute('lang'), locale);
  assert.equal(await page.locator('html').getAttribute('dir'), locale === 'ar' ? 'rtl' : 'ltr');
  for (const [width, height] of [[390, 844], [768, 1024], [1440, 900]]) {
    await page.setViewportSize({ width, height });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.ok(await page.getByRole('button').evaluateAll(buttons =>
      buttons.every(button => button.getBoundingClientRect().height >= 44)));
  }
}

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
  const listen = async (host, app) => {
    const server = createServer({ key, cert }, app).listen(0, host);
    await once(server, 'listening');
    t.after(() => server[Symbol.asyncDispose]());
    return 'https://' + host + ':' + server.address().port;
  };
  listen.certPath = join(dir, 'cert.pem');
  return listen;
}

export async function login(listen, host, client = 'synthetic') {
  const app = express();
  const issuer = await listen(host, app);
  const metadata = {
    pushed_authorization_request_endpoint: issuer + '/push',
    issuer, authorization_endpoint: issuer + '/authorize', token_endpoint: issuer + '/exchange',
    jwks_uri: issuer + '/keys', userinfo_endpoint: issuer + '/me', end_session_endpoint: issuer + '/end',
    revocation_endpoint: issuer + '/revoke', authorization_response_iss_parameter_supported: true,
    id_token_signing_alg_values_supported: ['RS256'],
  };
  app.get('/.well-known/openid-configuration', (_req, res) => response.unavailable ? res.sendStatus(503) : res.json(metadata));
  const codes = new Map();
  const tokens = new Map();
  const renewals = new Map();
  let lastIssued;
  const exchanges = [];
  const revocations = [];
  const basic = 'Basic ' + Buffer.from(client.replaceAll('-', '%2D') + ':synthetic%2Dsecret').toString('base64');
  const subject = '9a3efced-f923-4646-8453-21ea37760e26';
  const response = {};
  const keys = () => generateKeyPairSync('rsa', { modulusLength: 2048 });
  let key = keys();
  let kid = randomUUID();
  const signingKey = () => ({ ...key.publicKey.export({ format: 'jwk' }), kid, alg: 'RS256', use: 'sig' });
  let outgoing = [];
  function rotate(overlap = false) {
    outgoing = overlap ? [signingKey()] : [];
    key = keys();
    kid = randomUUID();
  }
  function jwt(claims, header, signer = key.privateKey) {
    const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
    const payload = encode({ alg: 'RS256', kid, ...header }) + '.' + encode(claims);
    return payload + '.' + sign('RSA-SHA256', Buffer.from(payload), signer).toString('base64url');
  }
  function logoutToken(sid, claims, header, signer) {
    const now = Math.floor(Date.now() / 1000);
    return jwt({
      iss: issuer, aud: client, sub: subject, sid, jti: randomUUID(), iat: now, exp: now + 120,
      events: { 'http://schemas.openid.net/event/backchannel-logout': {} }, ...claims,
    }, { typ: 'logout+jwt', ...header }, signer);
  }
  app.get('/keys', (_req, res) => response.keysUnavailable ? res.sendStatus(503) : res.json({ keys: [
    signingKey(), ...outgoing,
  ] }));
  const pushes = [];
  const requests = new Map();
  app.post('/push', express.urlencoded({ extended: false }), async (req, res) => {
    if (response.pushUnavailable) return res.sendStatus(503);
    if (req.headers.authorization !== basic || req.body.client_id !== client) return res.sendStatus(401);
    if (!/^(?:read|save):[1-9][0-9]{0,15}$/.test(req.body.signpuddle)) return res.sendStatus(400);
    const request_uri = 'urn:ietf:params:oauth:request_uri:' + randomUUID();
    pushes.push(req.body);
    await response.onPush?.();
    requests.set(request_uri, req.body);
    res.status(201).json({ request_uri, expires_in: 60 });
  });
  app.get('/authorize', (req, res) => {
    if (req.query.signpuddle !== undefined) return res.sendStatus(400);
    let params = req.query;
    if (params.request_uri !== undefined) {
      if (params.client_id !== client || Object.keys(params).length !== 2) return res.sendStatus(400);
      const pushed = requests.get(params.request_uri);
      if (!pushed) return res.sendStatus(400);
      requests.delete(params.request_uri);
      params = pushed;
    }
    if (response.interactive) return interactions.start(res, params);
    approve(res, params);
  });
  const interactions = loginInteractions(app, issuer, subject, approve);
  function approve(res, { state, nonce, code_challenge, redirect_uri }, sub = subject) {
    const code = randomUUID();
    codes.set(code, { sub, nonce, code_challenge, redirect_uri });
    res.redirect(redirect_uri + '?' + new URLSearchParams({ state, iss: issuer, code }));
  }
  app.post('/exchange', express.urlencoded({ extended: false }), async (req, res) => {
    if (req.headers.authorization !== basic) return res.status(401).json({ error: 'invalid_client' });
    const refresh = req.body.grant_type === 'refresh_token';
    const grant = refresh ? renewals.get(req.body.refresh_token) : codes.get(req.body.code);
    if (refresh) {
      exchanges.push(req.body);
      await response.onRefreshRequest?.();
      if (response.refreshUnavailable) return res.sendStatus(503);
      renewals.delete(req.body.refresh_token);
      if (response.disconnect) return req.socket.destroy();
      await response.beforeRotation?.();
    } else {
      codes.delete(req.body.code);
    }
    if (!grant || (!refresh && (req.body.grant_type !== 'authorization_code' ||
        req.body.redirect_uri !== grant.redirect_uri ||
        createHash('sha256').update(req.body.code_verifier).digest('base64url') !== grant.code_challenge))) {
      return res.status(400).json({ error: 'invalid_grant' });
    }
    const access_token = randomUUID();
    tokens.set(access_token, grant.sub);
    const now = Math.floor(Date.now() / 1000);
    const claims = {
      iss: issuer, sub: grant.sub, aud: client, sid: grant.sid ?? randomUUID(), nonce: grant.nonce,
      auth_time: grant.auth_time ?? now, iat: now, exp: now + 600,
      at_hash: createHash('sha256').update(access_token).digest().subarray(0, 16).toString('base64url'),
    };
    Object.assign(claims, response.claims);
    const id_token = jwt(claims, { alg: response.alg ?? 'RS256' }, response.signer);
    const refresh_token = (refresh || response.renew) && !response.noSuccessor ? randomUUID() : undefined;
    if (refresh_token) lastIssued = refresh_token;
    if (refresh_token) renewals.set(refresh_token, claims);
    res.json({ refresh_token, id_token, access_token, token_type: 'Bearer', expires_in: response.expiresIn ?? 600, scope: response.scope ?? (refresh_token ? 'openid profile offline_access' : undefined) });
  });
  app.post('/revoke', express.urlencoded({ extended: false }), (req, res) => {
    if (req.headers.authorization !== basic || req.body.token_type_hint !== 'refresh_token') return res.sendStatus(400);
    revocations.push(req.body.token);
    if (response.revokeUnavailable) return res.sendStatus(503);
    renewals.delete(req.body.token);
    res.status(200).end();
  });
  app.get('/end', (req, res) => {
    const url = new URL(req.query.post_logout_redirect_uri);
    if (req.query.state) url.searchParams.set('state', req.query.state);
    res.redirect(url.href);
  });
  app.post('/api/v1/partner/accounts/:operation', express.json(), async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (req.headers.authorization !== basic || !tokens.has(req.body.actor_access_token)) {
      return res.status(401).json({ error: 'invalid_credentials' });
    }
    if (!response.lookup) return res.status(403).json({ error: 'forbidden' });
    return response.lookup(req, res);
  });
  app.get('/me', async (req, res) => {
    await response.onUserInfo?.();
    if (response.invalidToken) return res.set('WWW-Authenticate', 'Bearer error="invalid_token"').sendStatus(401);
    if (response.userInfoUnavailable) return res.sendStatus(503);
    const sub = tokens.get(req.headers.authorization?.replace(/^Bearer /, ''));
    if (!sub) return res.sendStatus(401);
    res.json({ sub, locale: 'pt-BR', site_grants: [], ...response.profile });
  });
  return { jwt, issuer, metadata, pushes, interactions, logoutToken, response, renewals, exchanges, revocations, rotate, get lastIssued() { return lastIssued; }, get signer() { return key.privateKey; } };
}

export async function grantCollectionAccess(owner) {
  await grantVisits(owner);
  await owner.query(`
    GRANT SELECT, INSERT, DELETE ON saved_entries TO health_probe;
    GRANT SELECT, UPDATE (owner_id) ON assignable_entries TO health_probe;
    GRANT SELECT ON unassigned_entry_references TO health_probe;
    GRANT SELECT ON public_exports TO health_probe;
    GRANT SELECT, INSERT, UPDATE, DELETE ON exports TO health_probe;
    GRANT UPDATE (exports_enabled) ON media_installation TO health_probe;
    GRANT SELECT, INSERT, UPDATE ON jobs TO health_probe;
    GRANT SELECT, INSERT, DELETE ON import_inputs, import_rows TO health_probe;
    GRANT SELECT ON public_media, media_installation TO health_probe;
    GRANT SELECT, INSERT, UPDATE ON media TO health_probe;
    GRANT UPDATE (media_generation) ON collections TO health_probe;
    GRANT SELECT ON public_collections, public_entries, public_terms, public_alphabet, public_signs, public_symbols TO health_probe;
    GRANT SELECT ON collections, collection_grants, subdivisions, active_entries, active_terms, active_signs, active_symbols, active_entry_owners TO health_probe;
    GRANT INSERT, UPDATE (name, description, kind, icon, language, country, region, public_level, registered_level, policy_revision, archived_at) ON collections TO health_probe;
    GRANT INSERT, UPDATE, DELETE ON collection_grants TO health_probe;
    GRANT SELECT, INSERT, DELETE ON grant_reviews, collection_settings_forms TO health_probe;
    GRANT SELECT, INSERT, UPDATE (fields), DELETE ON collection_creation_forms TO health_probe;
    GRANT INSERT ON audit_events TO health_probe;
    GRANT SELECT, INSERT ON activity_events TO health_probe;
    GRANT SELECT, INSERT, UPDATE ON activity_reports TO health_probe;
    GRANT SELECT ON iswa_symbols, case_folds TO health_probe;
    GRANT SELECT, INSERT (sign, signtext, text, source, detail, attribution, topic, created_by, updated_by, collection_id, owner_id),
      UPDATE (sign, signtext, text, source, detail, attribution, topic,
      updated_by, updated_at, revision, deleted_at) ON entries TO health_probe;
    GRANT INSERT ON entry_revisions TO health_probe;
    GRANT SELECT, INSERT, DELETE ON terms, alphabet_mappings TO health_probe;
    GRANT UPDATE (content_revision) ON collections TO health_probe;
    GRANT SELECT, INSERT, UPDATE, DELETE ON drafts, draft_recoveries TO health_probe;
  `);
}

export async function grantWebAccess(owner) {
  await grantCollectionAccess(owner);
  await owner.query(`
    GRANT SELECT, INSERT, DELETE ON auth_transactions, partner_choices TO health_probe;
    GRANT SELECT, INSERT, DELETE, UPDATE (state_digest, channel, expires_at) ON login_windows TO health_probe;
    GRANT SELECT, INSERT, DELETE, UPDATE (expires_at) ON partner_ended_sessions TO health_probe;
    GRANT SELECT, INSERT, UPDATE (closing_at, grant_cache) ON partner_session_status TO health_probe;
    GRANT SELECT, INSERT, UPDATE (locale) ON principals TO health_probe;
    GRANT SELECT, INSERT, DELETE, UPDATE (recent_auth_time, authorization_revision, additional_sids, last_activity, first_activity,
      refresh_ciphertext, access_token, access_expires_at, save_entry, save_path, save_confirmation, save_expires_at) ON partner_sessions TO health_probe;
  `);
}
