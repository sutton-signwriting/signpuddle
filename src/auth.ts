import { destination, localized, resolveDestination, signedInDestination, sessionPath, signInLink, supportedLocale } from './browse-paths.js';
import { isUuid } from './collections.js';
import { entryReference } from './entries.js';
import { parseCookie } from 'cookie';
import type { Sessions } from './sessions.js';
import { AuthorizationRequired, digest, saveWindow, sessionName, type SessionStore } from './session-store.js';
import { exchange, recentAge, type Intent, type Login } from './login.js';
import nunjucks from 'nunjucks';
import { Router, urlencoded, type ErrorRequestHandler, type RequestHandler, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import * as oidc from 'openid-client';
import type { Pool } from 'pg';
import { languages, locales, uiContext, type Locale } from './catalogs/v1/index.js';

export const cookie = { secure: true, httpOnly: true, sameSite: 'lax', path: '/' } as const;
const bindingName = '__Host-signpuddle-login';
const windowName = '__Host-signpuddle-window';
const readerName = '__Host-signpuddle-reader';
const focusName = '__Host-signpuddle-focus';

const deletedName = '__Host-signpuddle-deleted';

function deletedMarker(session: string, cid: string) {
  return digest('deleted:' + session + ':' + cid.toLowerCase()).toString('base64url');
}

export function markDeleted(res: Response, session: string, cid: string) {
  res.cookie(deletedName, deletedMarker(session, cid), { ...cookie, maxAge: 60_000 });
}

export function showDeleted(res: Response, session: string, cid: string) {
  if (parseCookie(res.req.headers.cookie ?? '')[deletedName] !== deletedMarker(session, cid)) return false;
  res.clearCookie(deletedName, cookie);
  return true;
}

const reassignedName = '__Host-signpuddle-reassigned';

function reassignedMarker(session: string, target: string, count: number) {
  return count + '.' + digest('reassigned:' + session + ':' + target + ':' + count).toString('base64url');
}

export function markReassigned(res: Response, session: string, target: string, count: number) {
  res.cookie(reassignedName, reassignedMarker(session, target, count), { ...cookie, maxAge: 60_000 });
}

export function showReassigned(res: Response, session: string, target: string) {
  const marker = parseCookie(res.req.headers.cookie ?? '')[reassignedName];
  const count = Number(marker?.split('.')[0]);
  if (!count || marker !== reassignedMarker(session, target, count)) return;
  res.clearCookie(reassignedName, cookie);
  return count;
}

function browserSecret(value?: string) {
  return value && /^[\w-]{43}$/.test(value) ? value : undefined;
}

function windowBinding(reader: string, channel: string) {
  return digest(reader + '.' + channel);
}

function focusMarker(path: string, task: 'read' | 'save') {
  return digest(task + ':' + path).toString('base64url');
}

export function prepareReader(res: Response, path: string, visitor: boolean) {
  const cookies = parseCookie(res.req.headers.cookie ?? '');
  if (visitor && !browserSecret(cookies[readerName])) res.cookie(readerName, oidc.randomState(), cookie);
  const focus = cookies[focusName];
  if (!focus) return;
  res.clearCookie(focusName, cookie);
  if (focus === focusMarker(path, 'read')) return 'read';
  if (visitor && focus === focusMarker(path, 'save')) return 'save';
}

const templates = nunjucks.configure('views', { autoescape: true, throwOnUndefined: true });

function sessionSignIn(locale?: Locale) {
  return locale ? signInLink(localized(locale, '/')) : '/auth/sign-in';
}

export function failure(res: Response, status: number) {
  const locale: Locale = res.locals.locale ?? 'en';
  const context = uiContext(locale);
  const { t } = context;
  const messages: Record<number, string> = {
    401: t.signInRequired, 413: t.formTooLarge, 429: t.tooManyRequests, 503: t.unavailable,
  };
  res.status(status).send(templates.render('error.njk', {
    ...context, message: messages[status] ?? t.authFailed,
    signIn: status === 401 && sessionSignIn(res.locals.explicitLocale),
  }));
}

export type Challenge = (res: Response, path: string, intent: 'step-up' | 'continue', sessionId: string) => void;

export function browserRoutes(login: { origin: string; issuer?: string; isNexus?: boolean }, sessions: SessionStore,
  signedOut: (locale?: Locale) => Promise<string>) {
  const settings = login.issuer
    ? { referrer: 'no-referrer', attempts: 30, formLimit: '1kb' }
    : { referrer: 'same-origin', attempts: 10, formLimit: '12kb' };
  const routes = Router({ strict: true, caseSensitive: true });
  routes.use(['/auth', '/signed-out'], (req, res, next) => {
    res.locals.explicitLocale = supportedLocale(req.query.locale);
    res.locals.locale = res.locals.explicitLocale ?? (req.acceptsLanguages(...locales) || 'en');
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
    const continued = req.query.continued === '1';
    const principal = await sessions.use(req, continued ? 'background' : undefined);
    const failed = !!principal && req.query.failed === '1';
    const explicit = res.locals.explicitLocale;
    const locale = explicit ?? principal?.locale ?? res.locals.locale;
    // A same-origin form POST must retain its Origin for the logout check.
    res.set('Referrer-Policy', 'same-origin');
    res.status(principal?.id ? 200 : 401).send(templates.render('session.njk', {
      ...uiContext(locale),
      switches: locales.map(tag => ({ tag, name: languages[tag], href: sessionPath(tag) })),
      localeQuery: explicit ? '?locale=' + locale : '',
      localLogin: principal?.localLogin,
      failed, continued, subject: principal?.subject, id: principal?.id, recent: principal?.recent, canAuthorize: principal && !principal.id,
      accountOrigin: principal?.id && login.isNexus && login.issuer,
      signIn: (!principal?.id || (failed && continued)) && sessionSignIn(explicit),
      csrf: sessions.csrfToken(req),
    }));
  });
  routes.post('/auth/sign-out', form, protect, async (req, res) => {
    await sessions.close(req);
    res.clearCookie(sessionName, cookie);
    res.redirect(303, await signedOut(res.locals.explicitLocale));
  });
  const unavailable: ErrorRequestHandler = (error, _req, res, _next) => {
    if (error instanceof AuthorizationRequired) return failure(res, 400);
    failure(res, error?.status === 413 ? 413 : 503);
  };
  return { routes, throttle, form, protect, unavailable };
}

export function authentication(db: Pool, login: Login, sessions: Sessions) {
  const { routes, throttle, form, protect, unavailable } = browserRoutes(login, sessions, async locale => {
    const config = await login.configuration();
    return oidc.buildEndSessionUrl(config, {
      client_id: login.clientId, post_logout_redirect_uri: login.signedOut, ...(locale && { state: locale, ui_locales: locale }),
    }).href;
  });
  routes.get('/auth/sign-in', throttle, async (req, res) => {
    if (req.query.task !== undefined && req.query.task !== 'save') return failure(res, 400);
    await start(res, req.query.returnTo, 'sign-in', undefined, req.query.task === 'save');
  });
  routes.post('/auth/dismiss-window', async (req, res) => {
    const reader = browserSecret(parseCookie(req.headers.cookie ?? '')[readerName]);
    const channel = req.get('X-Login-Window');
    if (!login.isNexus || req.get('origin') !== login.origin || !reader || !channel || !isUuid(channel)) return failure(res, 403);
    await db.query('DELETE FROM login_windows WHERE reader_digest=$1 AND channel=$2', [digest(reader), channel]);
    res.status(204).end();
  });
  routes.get('/auth/entry-return', async (req, res) => {
    const target = destination(req.query.returnTo);
    if (!login.isNexus || !target?.entry || !target.locale || Object.keys(req.query).length !== 1) return failure(res, 400);
    res.locals.locale = target.locale;
    const current = await sessions.use(req, 'background');
    const resolve = current?.id ? signedInDestination : resolveDestination;
    res.redirect(303, resolve(target, target.locale));
  });
  routes.post('/auth/continue', throttle, form, protect, async (req, res) => {
    const session = await sessions.use(req, 'background');
    if (!session || session.id) return failure(res, 401);
    res.locals.locale = res.locals.explicitLocale ?? session.locale;
    await start(res, sessionPath(res.locals.explicitLocale), 'continue', session.sessionId);
  });
  routes.post('/auth/step-up', throttle, form, protect, async (req, res) => {
    const session = await sessions.use(req);
    if (!session?.id) return failure(res, 401);
    res.locals.locale = res.locals.explicitLocale ?? session.locale;
    await start(res, sessionPath(res.locals.explicitLocale), 'step-up', session.sessionId);
  });
  async function start(res: Response, path: unknown, intent: Intent, sessionId?: string, save = false) {
    const target = destination(path, intent);
    if (!target || (save && (!login.isNexus || !target.entry))) return failure(res, 400);
    const cookies = parseCookie(res.req.headers.cookie ?? '');
    const reader = browserSecret(cookies[readerName]);
    const channel = intent === 'sign-in' ? res.req.query.window : undefined;
    if (channel !== undefined && (!login.isNexus || !target.entry || !reader || typeof channel !== 'string' ||
        !isUuid(channel) || channel !== cookies[windowName])) return failure(res, 400);
    res.locals.locale = target.locale ?? res.locals.locale;
    const initiator = intent === 'sign-in' ? await sessions.signInInitiator(res.req, target.path, save) : undefined;
    let reference;
    if (login.isNexus && intent === 'sign-in' && target.entry) {
      reference = await entryReference(db, target.entry, initiator?.actor);
      if (!reference) return failure(res, 404);
    }
    const started = new Date(Date.now());
    const state = oidc.randomState();
    // Register before contacting Login. A slow push must never replace the
    // browser binding of a later attempt, even if its response arrives last.
    const readerBound = !!reader && login.isNexus && intent === 'sign-in';
    if (readerBound) {
      await db.query('DELETE FROM login_windows WHERE expires_at <= clock_timestamp()');
      await db.query(`INSERT INTO login_windows (reader_digest, state_digest, channel, expires_at)
        VALUES ($1,$2,$3,clock_timestamp()+interval '10 minutes')
        ON CONFLICT (reader_digest) DO UPDATE SET state_digest=excluded.state_digest,
          channel=excluded.channel, expires_at=excluded.expires_at`, [digest(reader), digest(state), channel]);
    }
    const config = await login.configuration();
    const binding = oidc.randomState();
    const nonce = oidc.randomNonce();
    const verifier = oidc.randomPKCECodeVerifier();
    const scope = 'openid profile remember_session' + (login.allowRenewal ? ' offline_access' : '');
    const parameters = {
      redirect_uri: login.callback, response_type: 'code',
      scope: intent === 'sign-in' ? scope : 'openid profile',
      ...(intent === 'continue' ? { prompt: 'none' } : {}),
      ...(intent === 'step-up' ? { max_age: String(recentAge) } : {}),
      ...(intent === 'sign-in' && login.allowRenewal ? { prompt: 'consent' } : {}),
      ui_locales: res.locals.locale,
      state, nonce, code_challenge_method: 'S256',
      code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
    };
    const url = reference
      ? await oidc.buildAuthorizationUrlWithPAR(config, { ...parameters, signpuddle: (save ? 'save:' : 'read:') + reference })
      : oidc.buildAuthorizationUrl(config, parameters);
    await db.query('DELETE FROM auth_transactions WHERE expires_at <= clock_timestamp()');
    await db.query(`INSERT INTO auth_transactions
      (state_digest, browser_digest, issuer, client_id, redirect_uri, intent, nonce, verifier, return_path,
        session_id, initiator_digest, save_expires_at, expires_at, reader_bound)
      SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11, CASE WHEN $12 THEN started + $14::interval END,
        started + interval '10 minutes', $15
      FROM (SELECT greatest(clock_timestamp(), $13::timestamptz) AS started) attempt`,
      [digest(state), channel && reader ? windowBinding(reader, channel) : digest(binding),
        login.issuer, login.clientId, login.callback, intent, nonce, verifier, target.path, sessionId,
        initiator?.binding, save, started, saveWindow, readerBound]);
    if (!channel) res.cookie(bindingName, binding, { ...cookie, maxAge: 600_000 });
    res.redirect(303, url.href);
  }
  routes.get('/auth/callback', async (req, res) => {
    const cookies = parseCookie(req.headers.cookie ?? '');
    const binding = browserSecret(cookies[bindingName]);
    const reader = browserSecret(cookies[readerName]);
    const marker = cookies[windowName];
    const windowDigest = reader && marker && isUuid(marker) ? windowBinding(reader, marker) : undefined;
    const url = new URL(login.callback);
    url.search = new URL(req.originalUrl, login.origin).search;
    const state = url.searchParams.get('state');
    if ((!binding && !windowDigest) || !state) return failure(res, 400);
    const { rows: [transaction] } = await db.query<{
      reader_bound: boolean; browser_digest: Buffer; expires_at: Date; save_expires_at: Date | null; nonce: string; verifier: string; return_path: string;
      intent: Intent; session_id: string | null; initiator_digest: Buffer | null;
    }>(`
      DELETE FROM auth_transactions
      WHERE state_digest=$1 AND browser_digest IN ($2,$6) AND issuer=$3 AND client_id=$4 AND redirect_uri=$5
        AND expires_at > clock_timestamp()
      RETURNING reader_bound, browser_digest, expires_at, save_expires_at, nonce, verifier, return_path, intent, session_id, initiator_digest
    `, [digest(state), binding ? digest(binding) : null, login.issuer, login.clientId, login.callback, windowDigest]);
    if (!transaction || (transaction.intent === 'sign-in' && Date.now() >= transaction.expires_at.getTime())) return failure(res, 400);
    const channel = windowDigest?.equals(transaction.browser_digest) ? marker : undefined;
    if (!channel) res.clearCookie(bindingName, cookie);
    const target = destination(transaction.return_path, transaction.intent);
    if (!target) return failure(res, 400);
    res.locals.locale = target.locale ?? res.locals.locale;
    const params = url.searchParams;
    if (params.get('iss') !== login.issuer || ['state', 'iss', 'code', 'error'].some(key => params.getAll(key).length > 1)) {
      return failure(res, 400);
    }
    const initiator = transaction.intent === 'sign-in' ? await sessions.signInInitiator(req, target.path, !!transaction.save_expires_at) : undefined;
    if (initiator && !transaction.initiator_digest?.equals(initiator.binding)) {
      return failure(res, 403);
    }
    function resume(path: string, failed = false) {
      if (channel) {
        return res.send(templates.render('login-return.njk', { ...uiContext(res.locals.locale), channel, path }));
      }
      // Ordinary navigation has no reader script to restore the initiating
      // control. Keep matched positions and save feedback ahead of this hint.
      if (login.isNexus && target?.entry && !target.entry.hit && (!transaction.save_expires_at || params.has('error'))) {
        res.cookie(focusName, focusMarker(path, transaction.save_expires_at ? 'save' : 'read'), { ...cookie, maxAge: 60_000 });
      }
      // Silent returns must remain background activity, including issuer errors.
      const markers = new URLSearchParams();
      if (transaction.intent === 'continue') markers.set('continued', '1');
      if (failed) markers.set('failed', '1');
      return res.redirect(303, markers.size ? path + (path.includes('?') ? '&' : '?') + markers : path);
    }
    if (params.has('error')) {
      if (!params.get('error') || params.has('code')) return failure(res, 400);
      if (!transaction.session_id) {
        if (params.get('error') !== 'access_denied') return failure(res, 400);
        if (transaction.reader_bound && !(await db.query('DELETE FROM login_windows WHERE state_digest=$1', [digest(state)])).rowCount) {
          return failure(res, 403);
        }
        return resume(resolveDestination(target, res.locals.locale));
      }
      if (!await sessions.isCurrent(req, transaction.session_id)) return failure(res, 403);
      return resume(sessionPath(target.locale), true);
    }
    if (!params.get('code')) return failure(res, 400);
    let authorization;
    try {
      authorization = await exchange(login, url, transaction.nonce, transaction.verifier, transaction.intent);
    } catch {
      return failure(res, 400);
    }
    if (transaction.session_id) {
      const session = await sessions.use(req, 'background', { sessionId: transaction.session_id, authorization });
      if (!session?.id) return failure(res, 403);
      return resume(target.path);
    }
    const pending = transaction.save_expires_at && target.entry
      ? { entry: target.entry.eid, path: signedInDestination(target, res.locals.locale), expires: transaction.save_expires_at }
      : undefined;
    const session = await sessions.open(req, authorization, transaction.expires_at, initiator?.sessionId, pending,
      transaction.reader_bound ? digest(state) : undefined);
    if (!session) return failure(res, 403);
    res.cookie(sessionName, session.value, { ...cookie, maxAge: session.maxAge });
    return resume(pending?.path ?? signedInDestination(target, session.locale));
  });
  routes.get('/signed-out', (req, res) => {
    const locale = supportedLocale(req.query.state);
    res.redirect(303, locale ? localized(locale, '/') : '/');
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
