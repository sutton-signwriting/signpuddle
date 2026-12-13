import { randomBytes } from 'node:crypto';
import { parseCookie } from 'cookie';
import nunjucks from 'nunjucks';
import { browserRoutes, cookie, failure, type Challenge } from './auth.js';
import { destination } from './browse-paths.js';
import { isUuid } from './collections.js';
import { locales, uiContext } from './catalogs/v1/index.js';
import type { LocalSessions } from './local-sessions.js';
import { digest, sessionName } from './session-store.js';

const templates = nunjucks.configure('views', { autoescape: true, throwOnUndefined: true });
const bindingName = '__Host-signpuddle-local';

export function localAuthentication(origin: string, sessions: LocalSessions) {
  const { routes, form, protect, throttle, unavailable } = browserRoutes({ origin }, sessions, async () => '/');
  routes.get('/auth/sign-in', (req, res) => {
    const target = destination(req.query.returnTo ?? '/');
    if (!target) return failure(res, 400);
    const binding = randomBytes(32).toString('base64url');
    res.cookie(bindingName, binding, { ...cookie, maxAge: 600_000 });
    res.send(templates.render('local-auth.njk', {
      ...uiContext(target.locale ?? res.locals.locale),
      csrf: digest(binding).toString('base64url'), path: target.path,
    }));
  });
  routes.post('/auth/sign-in', throttle, form, async (req, res) => {
    const binding = parseCookie(req.headers.cookie ?? '')[bindingName];
    if (req.get('origin') !== origin || !binding || req.body?.csrf !== digest(binding).toString('base64url')) {
      return failure(res, 403);
    }
    const target = destination(req.body.returnTo ?? '/');
    if (!target) return failure(res, 400);
    const locale = res.locals.locale = target.locale ?? res.locals.locale;
    const value = await sessions.open(req, req.body.username, req.body.password, locale);
    if (!value) return failure(res, 401);
    res.clearCookie(bindingName, cookie);
    res.cookie(sessionName, value, cookie).redirect(303, target.locale ? target.path : '/' + locale + target.path);
  });
  const challenge: Challenge = (res, path) => {
    res.send(templates.render('local-auth.njk', {
      ...uiContext(res.locals.locale), confirm: true, path, csrf: sessions.csrfToken(res.req),
    }));
  };
  routes.post('/auth/step-up', throttle, form, protect, async (req, res) => {
    const actor = await sessions.use(req);
    if (!actor) return failure(res, 401);
    res.locals.locale = actor.locale;
    const path = req.body.returnTo ?? '/auth/session';
    if (path !== '/auth/session') {
      const match = typeof path === 'string' && /^\/([^/]+)\/collections\/(?:new|([^/]+)\/(?:admin|recover))$/.exec(path);
      const target = destination(path);
      const entry = target?.locale && target.path === path && /\/entries\/[a-f0-9-]+(?:\/delete)?$/i.test(path);
      const approval = target?.locale && target.path === path && /\/imports\/[a-f0-9-]+$/i.test(path);
      if (!approval && !entry && (!match || !locales.some(tag => tag === match[1]) || (match[2] && !isUuid(match[2])))) {
        return failure(res, 400);
      }
    }
    if (req.body.password === undefined) return challenge(res, path, 'step-up', actor.sessionId);
    if (!await sessions.confirm(actor, req.body.password)) return failure(res, 401);
    res.redirect(303, path);
  });
  routes.use(unavailable);
  return { routes, challenge };
}
