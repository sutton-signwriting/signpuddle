import { Router, urlencoded } from 'express';
import { jwtVerify } from 'jose';
import { invalidProof, signingKeys, type Login } from './login.js';
import type { Sessions } from './sessions.js';

const path = '/oidc/backchannel-logout';
const event = 'http://schemas.openid.net/event/backchannel-logout';

function nonempty(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && !value.includes('\0');
}

export function backchannelLogout(login: Login, sessions: Sessions) {
  const routes = Router({ strict: true, caseSensitive: true });
  const form = urlencoded({ extended: false, limit: '16kb', inflate: false });
  const keys = signingKeys(login);
  routes.post(path, (req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    const { localAddress, localPort, remoteAddress } = req.socket;
    const forwarded = Object.keys(req.headers).some(name =>
      name === 'forwarded' || name === 'x-real-ip' || name.startsWith('x-forwarded-'));
    if (forwarded || req.secure || req.originalUrl !== path ||
        remoteAddress !== '127.0.0.1' || localAddress !== '127.0.0.1' ||
        (login.logoutPort !== undefined && localPort !== login.logoutPort) ||
        req.headers.host !== '127.0.0.1:' + localPort) {
      res.status(404).end();
      return;
    }
    form(req, res, error => error ? res.status(400).end() : next());
  }, async (req, res) => {
    const token = req.body?.logout_token;
    if (!nonempty(token)) return res.status(400).end();
    let claims;
    try {
      ({ payload: claims } = await jwtVerify(token, await keys(), {
        issuer: login.issuer, audience: login.clientId, algorithms: ['RS256'], typ: 'logout+jwt',
        maxTokenAge: '2 minutes', requiredClaims: ['exp', 'iat', 'jti', 'events', 'sid', 'sub'],
      }));
    } catch (error) {
      if (!invalidProof(error)) throw error;
      return res.status(400).end();
    }
    const { events, sid, sub, jti } = claims;
    if (!events || typeof events !== 'object' || !(event in events) ||
        !events[event] || typeof events[event] !== 'object' || Array.isArray(events[event]) ||
        'nonce' in claims || !nonempty(sid) || !nonempty(sub) || !nonempty(jti)) {
      return res.status(400).end();
    }
    await sessions.end(sub, sid);
    res.status(200).end();
  });
  return routes;
}
