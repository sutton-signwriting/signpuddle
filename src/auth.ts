import { destination } from './browse-paths.js';
import { parseCookie } from 'cookie';
import type { Sessions } from './sessions.js';
import { digest, sessionName, type SessionStore } from './session-store.js';
import { exchange, recentAge, type Intent, type Login } from './login.js';
import nunjucks from 'nunjucks';
import { Router, urlencoded, type ErrorRequestHandler, type RequestHandler, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import * as oidc from 'openid-client';
import type { Pool } from 'pg';
import { locales, uiContext, type Locale } from './catalogs/v1/index.js';

export const cookie = { secure: true, httpOnly: true, sameSite: 'lax', path: '/' } as const;
const bindingName = '__Host-signpuddle-login';
const templates = nunjucks.configure('views', { autoescape: true, throwOnUndefined: true });

export function failure(res: Response, status: number) {
  const locale: Locale = res.locals.locale ?? 'en';
  const context = uiContext(locale);
  const message = status === 503 ? context.t.unavailable : context.t.authFailed;
  res.status(status).send(templates.render('error.njk', { ...context, message, signIn: status === 401 && '/auth/sign-in' }));
}

export type Challenge = (res: Response, path: string, intent: 'step-up' | 'continue', sessionId: string) => void;

export function browserRoutes(login: { origin: string; issuer?: string; claimOrigin?: string }, sessions: SessionStore,
  signedOut: () => Promise<string>) {
  const settings = login.issuer
    ? { referrer: 'no-referrer', attempts: 30, formLimit: '1kb' }
    : { referrer: 'same-origin', attempts: 10, formLimit: '12kb' };
  const routes = Router({ strict: true, caseSensitive: true });
  routes.use(['/auth', '/signed-out'], (req, res, next) => {
    res.locals.locale = req.acceptsLanguages(...locales) || 'en';
    res.set('Cache-Control', 'private, no-store');
    res.set('Content-Security-Policy', "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self' " + (login.issuer ?? ''));
    res.set('Referrer-Policy', settings.referrer);
    next();
  });
  const throttle = rateLimit({
    limit: settings.attempts, windowMs: 60_000, handler: (_req, res) => failure(res, 429),
  });
  const form = urlencoded({ extended: false, limit: settings.formLimit });
  const protect: RequestHandler = (req, res, next) => {
    const token = sessions.csrfToken(req);
    if (req.get('origin') !== login.origin || !token || req.body?.csrf !== token) return failure(res, 403);
    next();
  };
  routes.get('/auth/session', async (req, res) => {
    const principal = await sessions.use(req, req.query.continued === '1' ? 'background' : undefined);
    // A same-origin form POST must retain its Origin for the logout check.
    res.set('Referrer-Policy', 'same-origin');
    res.status(principal?.id ? 200 : 401).send(templates.render('session.njk', {
      ...uiContext(principal?.locale ?? res.locals.locale),
      id: principal?.id, recent: principal?.recent, canAuthorize: principal && !principal.id,
      claimOrigin: principal?.id && login.claimOrigin,
      signIn: !principal?.id && '/auth/sign-in', csrf: sessions.csrfToken(req),
    }));
  });
  routes.post('/auth/sign-out', form, protect, async (req, res) => {
    await sessions.close(req);
    res.clearCookie(sessionName, cookie);
    res.redirect(303, await signedOut());
  });
  const unavailable: ErrorRequestHandler = (error, _req, res, _next) => {
    failure(res, error?.status === 413 ? 413 : 503);
  };
  return { routes, throttle, form, protect, unavailable };
}

export function authentication(db: Pool, login: Login, sessions: Sessions) {
  const { routes, throttle, form, protect, unavailable } = browserRoutes(login, sessions, async () => {
    const config = await login.configuration();
    return oidc.buildEndSessionUrl(config, {
      client_id: login.clientId, post_logout_redirect_uri: login.signedOut,
    }).href;
  });
  routes.get('/auth/sign-in', throttle, async (req, res) => {
    const target = destination(req.query.returnTo ?? '/');
    if (!target) return failure(res, 400);
    res.locals.locale = target.locale ?? res.locals.locale;
    await start(res, target.path, 'sign-in');
  });
  routes.post('/auth/continue', throttle, form, protect, async (req, res) => {
    const session = await sessions.use(req, 'background');
    if (!session || session.id) return failure(res, 401);
    res.locals.locale = session.locale;
    await start(res, '/auth/session', 'continue', session.sessionId);
  });
  routes.post('/auth/step-up', throttle, form, protect, async (req, res) => {
    const session = await sessions.use(req);
    if (!session?.id) return failure(res, 401);
    res.locals.locale = session.locale;
    await start(res, '/auth/session', 'step-up', session.sessionId);
  });
  async function start(res: Response, path: string, intent: Intent, sessionId?: string) {
    const config = await login.configuration();
    const state = oidc.randomState();
    const binding = oidc.randomState();
    const nonce = oidc.randomNonce();
    const verifier = oidc.randomPKCECodeVerifier();
    const scope = 'openid profile remember_session' + (login.allowRenewal ? ' offline_access' : '');
    const url = oidc.buildAuthorizationUrl(config, {
      redirect_uri: login.callback, response_type: 'code',
      scope: intent === 'sign-in' ? scope : 'openid profile',
      ...(intent === 'continue' ? { prompt: 'none' } : {}),
      ...(intent === 'step-up' ? { max_age: String(recentAge) } : {}),
      ...(intent === 'sign-in' && login.allowRenewal ? { prompt: 'consent' } : {}),
      ui_locales: res.locals.locale,
      state, nonce, code_challenge_method: 'S256',
      code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
    });
    await db.query('DELETE FROM auth_transactions WHERE expires_at <= clock_timestamp()');
    await db.query(`INSERT INTO auth_transactions
      (state_digest, browser_digest, issuer, client_id, redirect_uri, intent, nonce, verifier, return_path, session_id)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [digest(state), digest(binding), login.issuer, login.clientId, login.callback, intent, nonce, verifier, path, sessionId]);
    res.cookie(bindingName, binding, { ...cookie, maxAge: 600_000 }).redirect(303, url.href);
  }
  routes.get('/auth/callback', async (req, res) => {
    const binding = parseCookie(req.headers.cookie ?? '')[bindingName];
    const url = new URL(login.callback);
    url.search = new URL(req.originalUrl, login.origin).search;
    const state = url.searchParams.get('state');
    if (!binding || !state) return failure(res, 400);
    const { rows: [transaction] } = await db.query<{
      nonce: string; verifier: string; return_path: string; intent: Intent; session_id: string | null;
    }>(`
      DELETE FROM auth_transactions
      WHERE state_digest=$1 AND browser_digest=$2 AND issuer=$3 AND client_id=$4 AND redirect_uri=$5
        AND expires_at > clock_timestamp()
      RETURNING nonce, verifier, return_path, intent, session_id
    `, [digest(state), digest(binding), login.issuer, login.clientId, login.callback]);
    if (!transaction) return failure(res, 400);
    res.clearCookie(bindingName, cookie);
    const sessionPath = transaction.intent === 'continue' ? '/auth/session?continued=1' : '/auth/session';
    const target = transaction.session_id ? { path: sessionPath, locale: undefined } : destination(transaction.return_path);
    if (transaction.session_id && url.searchParams.get('iss') === login.issuer && url.searchParams.has('error')) {
      return res.redirect(303, sessionPath);
    }
    res.locals.locale = target?.locale ?? res.locals.locale;
    if (!target || url.searchParams.get('iss') !== login.issuer || !url.searchParams.get('code')) {
      return failure(res, 400);
    }
    let authorization;
    try {
      authorization = await exchange(login, url, transaction.nonce, transaction.verifier, transaction.intent);
    } catch {
      return failure(res, 400);
    }
    if (transaction.session_id) {
      const session = await sessions.use(req, 'background', { sessionId: transaction.session_id, authorization });
      if (!session?.id) return failure(res, 403);
      // Server-selected destinations must treat a silent return as background activity.
      const path = transaction.return_path;
      const marker = transaction.intent === 'continue' ? (path.includes('?') ? '&' : '?') + 'continued=1' : '';
      return res.redirect(303, path + marker);
    }
    const session = await sessions.open(req, authorization);
    if (!session) return failure(res, 403);
    res.cookie(sessionName, session.value, { ...cookie, maxAge: session.maxAge })
      .redirect(303, target.locale ? target.path : '/' + session.locale + target.path);
  });
  routes.get('/signed-out', (_req, res) => {
    res.redirect(303, '/');
  });
  routes.use(unavailable);
  const challenge: Challenge = (res, path, intent, sessionId) => {
    throttle(res.req, res, error => {
      if (error) return failure(res, 503);
      start(res, path, intent, sessionId).catch(() => failure(res, 503));
    });
  };
  return { routes, challenge };
}
