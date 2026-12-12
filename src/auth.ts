import { parseCookie } from 'cookie';
import { digest, sessionName, type Sessions } from './sessions.js';
import { exchange, type Login } from './login.js';
import nunjucks from 'nunjucks';
import { Router, urlencoded, type ErrorRequestHandler, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import * as oidc from 'openid-client';
import type { Pool } from 'pg';
import { locales, messages, type Locale } from './catalogs/v1/index.js';

const cookie = { secure: true, httpOnly: true, sameSite: 'lax', path: '/' } as const;
const bindingName = '__Host-signpuddle-login';
const templates = nunjucks.configure('views', { autoescape: true, throwOnUndefined: true });

function destination(value: unknown) {
  if (typeof value !== 'string' || value.length > 2048 || /[\\#\s]/.test(value)) return;
  const [path, query] = value.split('?');
  const locale = locales.find(tag => path.startsWith('/' + tag + '/'));
  const route = locale ? path.slice(locale.length + 1) : path;
  if (route !== '/' && !/^\/collections\/[a-f\d-]{36}(?:\/entries\/[a-f\d-]{36})?$/i.test(route)) return;
  const params = new URLSearchParams(query);
  for (const key of params.keys()) {
    if (!['country', 'region', 'language', 'kind', 'page'].includes(key)) return;
  }
  return { locale, path: path + (params.size ? '?' + params : '') };
}

function failure(res: Response, status: number) {
  const locale: Locale = res.locals.locale ?? 'en';
  const t = messages[locale];
  const message = status === 503 ? t.unavailable : status === 401 ? t.signInRequired : t.authFailed;
  res.status(status).send(templates.render('error.njk', {
    locale, t, dir: locale === 'ar' ? 'rtl' : 'ltr', message,
  }));
}

export function authentication(db: Pool, login: Login, sessions: Sessions) {
  const routes = Router({ strict: true, caseSensitive: true });
  routes.use(['/auth', '/signed-out'], (req, res, next) => {
    res.locals.locale = req.acceptsLanguages(...locales) || 'en';
    res.set('Cache-Control', 'private, no-store');
    res.set('Content-Security-Policy', "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self' " + login.issuer);
    res.set('Referrer-Policy', 'no-referrer');
    next();
  });
  const throttle = rateLimit({
    limit: 30, windowMs: 60_000, handler: (_req, res) => failure(res, 429),
  });
  routes.get('/auth/sign-in', throttle, async (req, res) => {
    const target = destination(req.query.returnTo ?? '/');
    if (!target) return failure(res, 400);
    res.locals.locale = target.locale ?? res.locals.locale;
    const config = await login.configuration();
    const state = oidc.randomState();
    const binding = oidc.randomState();
    const nonce = oidc.randomNonce();
    const verifier = oidc.randomPKCECodeVerifier();
    const url = oidc.buildAuthorizationUrl(config, {
      redirect_uri: login.callback, response_type: 'code', scope: 'openid profile',
      ui_locales: res.locals.locale,
      state, nonce, code_challenge_method: 'S256',
      code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
    });
    await db.query('DELETE FROM auth_transactions WHERE expires_at <= clock_timestamp()');
    await db.query(`INSERT INTO auth_transactions
      (state_digest, browser_digest, issuer, client_id, redirect_uri, intent, nonce, verifier, return_path)
      VALUES ($1,$2,$3,$4,$5,'sign-in',$6,$7,$8)`,
      [digest(state), digest(binding), login.issuer, login.clientId, login.callback, nonce, verifier, target.path]);
    res.cookie(bindingName, binding, { ...cookie, maxAge: 600_000 }).redirect(303, url.href);
  });
  routes.get('/auth/callback', async (req, res) => {
    const binding = parseCookie(req.headers.cookie ?? '')[bindingName];
    const url = new URL(login.callback);
    url.search = new URL(req.originalUrl, login.origin).search;
    const state = url.searchParams.get('state');
    if (!binding || !state) return failure(res, 400);
    const { rows: [transaction] } = await db.query<{ nonce: string; verifier: string; return_path: string }>(`
      DELETE FROM auth_transactions
      WHERE state_digest=$1 AND browser_digest=$2 AND issuer=$3 AND client_id=$4 AND redirect_uri=$5
        AND intent='sign-in' AND expires_at > clock_timestamp()
      RETURNING nonce, verifier, return_path
    `, [digest(state), digest(binding), login.issuer, login.clientId, login.callback]);
    if (!transaction) return failure(res, 400);
    res.clearCookie(bindingName, cookie);
    const target = destination(transaction.return_path);
    res.locals.locale = target?.locale ?? res.locals.locale;
    if (!target || url.searchParams.get('iss') !== login.issuer || !url.searchParams.get('code')) {
      return failure(res, 400);
    }
    let authorization;
    try {
      authorization = await exchange(login, url, transaction.nonce, transaction.verifier);
    } catch {
      return failure(res, 400);
    }
    const session = await sessions.open(req, authorization);
    res.cookie(sessionName, session.value, cookie)
      .redirect(303, target.locale ? target.path : '/' + session.locale + target.path);
  });
  routes.get('/auth/session', async (req, res) => {
    const principal = await sessions.use(req, 'interactive');
    if (!principal) return failure(res, 401);
    // A same-origin form POST must retain its Origin for the logout check.
    res.set('Referrer-Policy', 'same-origin');
    const { id, locale } = principal;
    res.send(templates.render('session.njk', {
      id, locale, t: messages[locale], dir: locale === 'ar' ? 'rtl' : 'ltr', csrf: sessions.logoutToken(req),
    }));
  });
  routes.post('/auth/sign-out', urlencoded({ extended: false, limit: '1kb' }), async (req, res) => {
    const token = sessions.logoutToken(req);
    if (req.get('origin') !== login.origin || !token || req.body?.csrf !== token) return failure(res, 403);
    if (!await sessions.close(req)) return failure(res, 401);
    res.clearCookie(sessionName, cookie);
    const config = await login.configuration();
    res.redirect(303, oidc.buildEndSessionUrl(config, {
      client_id: login.clientId, post_logout_redirect_uri: login.signedOut,
    }).href);
  });
  routes.get('/signed-out', (_req, res) => {
    res.redirect(303, '/');
  });
  const unavailable: ErrorRequestHandler = (error, _req, res, _next) => {
    failure(res, error?.status === 413 ? 413 : 503);
  };
  routes.use(unavailable);
  return routes;
}
