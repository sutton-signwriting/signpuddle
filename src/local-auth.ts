import { randomBytes } from 'node:crypto';
import { parseCookie } from 'cookie';
import type { Response } from 'express';
import nunjucks from 'nunjucks';
import { browserRoutes, cookie, failure, type Challenge } from './auth.js';
import { destination, localized, signedInDestination, sessionPath, signInLink, switchLocale } from './browse-paths.js';
import { languages, locales, uiContext } from './catalogs/v1/index.js';
import { loginName } from './local-accounts.js';
import type { LocalSessions } from './local-sessions.js';
import { digest, sessionName } from './session-store.js';

const templates = nunjucks.configure('views', { autoescape: true, throwOnUndefined: true });
const bindingName = '__Host-signpuddle-local';

function passwordForm(res: Response, target: NonNullable<ReturnType<typeof destination>>, csrf: string, confirm: boolean) {
  const context = uiContext(target.locale ?? res.locals.locale);
  const username = res.req.body?.username;
  const failed = res.statusCode === 401;
  res.send(templates.render('local-auth.njk', {
    ...context, path: target.path, csrf, confirm,
    switches: locales.map(tag => {
      const path = switchLocale(target, tag);
      return { tag, name: languages[tag], href: confirm ? path : signInLink(path) };
    }),
    username: failed && loginName(username) ? username : '',
    message: failed && (confirm ? context.t.invalidPassword : context.t.invalidCredentials),
  }));
}

export function localAuthentication(origin: string, sessions: LocalSessions) {
  const { routes, form, protect, throttle, unavailable } = browserRoutes({ origin }, sessions, async locale => locale ? localized(locale, '/') : '/');
  routes.get('/auth/sign-in', (req, res) => {
    const target = destination(req.query.returnTo);
    if (!target) return failure(res, 400);
    const binding = randomBytes(32).toString('base64url');
    res.cookie(bindingName, binding, { ...cookie, maxAge: 600_000 });
    passwordForm(res, target, digest(binding).toString('base64url'), false);
  });
  routes.post('/auth/sign-in', throttle, form, async (req, res) => {
    const binding = parseCookie(req.headers.cookie ?? '')[bindingName];
    if (req.get('origin') !== origin || !binding || req.body?.csrf !== digest(binding).toString('base64url')) {
      return failure(res, 403);
    }
    const target = destination(req.body.returnTo);
    if (!target) return failure(res, 400);
    const locale = res.locals.locale = target.locale ?? res.locals.locale;
    const value = await sessions.open(req, req.body.username, req.body.password, locale);
    if (!value) return passwordForm(res.status(401), target, req.body.csrf, false);
    res.clearCookie(bindingName, cookie);
    res.cookie(sessionName, value, cookie).redirect(303, signedInDestination(target, locale));
  });
  const challenge: Challenge = (res, path) => {
    const target = destination(path, 'step-up');
    if (!target) return failure(res, 400);
    const csrf = sessions.csrfToken(res.req);
    if (!csrf) return failure(res, 401);
    passwordForm(res, target, csrf, true);
  };
  routes.post('/auth/step-up', throttle, form, protect, async (req, res) => {
    const actor = await sessions.use(req);
    if (!actor) return failure(res, 401);
    res.locals.locale = res.locals.explicitLocale ?? actor.locale;
    const target = destination(req.body.returnTo ?? sessionPath(res.locals.explicitLocale), 'step-up');
    if (!target) return failure(res, 400);
    if (req.body.password === undefined) return passwordForm(res, target, req.body.csrf, true);
    if (!await sessions.confirm(actor, req.body.password)) return passwordForm(res.status(401), target, req.body.csrf, true);
    res.redirect(303, target.path);
  });
  routes.use(unavailable);
  return { routes, challenge };
}
