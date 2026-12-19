import { createHmac } from 'node:crypto';
import express from 'express';
import { errors, jwtVerify } from 'jose';
import type { Pool } from 'pg';
import { isUuid } from './collections.js';
import { startClaimWorker } from './claim-worker.js';
import { bindClaim } from './legacy-claims.js';
import { configureLogin, invalidProof, signingKeys, type Login } from './login.js';

const path = '/account-claims';

function verifier(login: Login) {
  const keys = signingKeys(login);
  const audience = login.origin + path;
  return async (token: string) => {
    try {
      const { payload } = await jwtVerify(token, async (header, jws) => {
        if (header.typ !== 'account-claim+jwt' || typeof header.kid !== 'string' || !header.kid.trim()) {
          throw new errors.JWSInvalid();
        }
        return (await keys())(header, jws);
      }, {
        algorithms: ['RS256'], issuer: login.issuer, audience, maxTokenAge: 60,
      });
      const { sub, claim_id, legacy_username, iat, exp } = payload;
      if (Object.keys(payload).length !== 9 || payload.aud !== audience || payload.client_id !== login.clientId ||
          typeof sub !== 'string' || !isUuid(sub) || typeof claim_id !== 'string' || !isUuid(claim_id) ||
          payload.source !== 'sp20' || typeof legacy_username !== 'string' || !legacy_username ||
          /[\0\ud800-\udfff]/u.test(legacy_username) ||
          typeof iat !== 'number' || !Number.isSafeInteger(iat) || exp !== iat + 60) return;
      return { issuer: login.issuer, sub, claimId: claim_id.toLowerCase(), username: legacy_username };
    } catch (error) {
      if (!invalidProof(error)) throw error;
    }
  };
}

export function claimRegistration(env: NodeJS.ProcessEnv) {
  const login = configureLogin(env);
  const secret = env.OIDC_CLIENT_SECRET;
  if (!login?.isNexus || login.site === 'signpuddle.org' || !secret || (env.AUTH_MODE ?? 'oidc') !== 'oidc') {
    throw Error('Invalid Account Claim registration');
  }
  return { login, secret };
}

export function createClaimReceiver(pool: Pool, env: NodeJS.ProcessEnv, { reconcile = false } = {}) {
  const { login, secret } = claimRegistration(env);
  if (reconcile) startClaimWorker(pool, login.issuer);
  const verify = verifier(login);
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', '127.0.0.1');
  const raw = express.raw({ type: 'application/jwt', inflate: false, limit: '16kb' });
  app.use((req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    if (!req.secure || req.headers.host !== login.site || req.originalUrl !== path || req.method !== 'POST') {
      return res.status(404).end();
    }
    if (req.headers['content-type']?.toLowerCase() !== 'application/jwt' || req.headers['content-encoding']) {
      return res.status(415).end();
    }
    raw(req, res, error => error ? res.status(error.status === 413 ? 413 : 400).end() : next());
  });
  app.use(async (req, res) => {
    const token: string = req.body?.toString('latin1') ?? '';
    // Reject padding, whitespace and alternate encodings of the same signature.
    const parts = token.split('.');
    if (parts.length !== 3 || parts.some(part => !part || Buffer.from(part, 'base64url').toString('base64url') !== part)) {
      return res.status(400).end();
    }
    try {
      const claim = await verify(token);
      if (!claim) return res.status(400).end();
      if (!await bindClaim(pool, claim, token)) return res.status(409).end();
      const receipt = createHmac('sha256', secret).update('account-claim-accepted:').update(req.body).digest('base64url');
      res.set('SignPuddle-Claim-Receipt', receipt).status(204).end();
    } catch {
      // Discovery, keys and storage can recover. Never log proofs or database errors.
      res.status(503).end();
    }
  });
  return app;
}
