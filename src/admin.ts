import { Router, urlencoded, type Response } from 'express';
import nunjucks from 'nunjucks';
import type { Pool } from 'pg';
import { type Withdraw, administer, requireLevel, AdminError, createCollection, changeGrant, loadPolicy, lockPolicy } from './administration.js';
import { isUuid } from './collections.js';
import { locales, uiContext } from './catalogs/v1/index.js';
import type { Intent, Login } from './login.js';
import { covers, roles } from './policy.js';
import { AuthorizationRequired, ConfirmationRequired, SessionEnded, type Sessions } from './sessions.js';

const templates = nunjucks.configure('views', { autoescape: true, throwOnUndefined: true });
type Challenge = (res: Response, path: string, intent: Intent, sessionId: string) => Promise<void>;

export function administration(db: Pool, login: Login, sessions: Sessions, start: Challenge, withdraw: Withdraw) {
  const routes = Router({ caseSensitive: true, strict: true });
  const parse = urlencoded({ extended: false, limit: '32kb' });
  routes.all(['/:locale/collections/new', '/:locale/collections/:cid/recover', '/:locale/collections/:cid/admin'], parse, async (req, res, next) => {
    const locale = locales.find(tag => tag === req.params.locale);
    if (!locale || !['GET', 'HEAD', 'POST'].includes(req.method)) return next();
    res.locals.locale = locale;
    res.set('Cache-Control', 'private, no-store');
    res.set('Referrer-Policy', 'same-origin');
    res.set('Content-Security-Policy', "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self' " + login.issuer);
    const cid = req.params.cid as string | undefined;
    const recover = req.path.endsWith('/recover');
    const settings = !!cid && !recover;
    const path = '/' + locale + '/collections/' + (cid ? cid + (recover ? '/recover' : '/admin') : 'new');
    const context = uiContext(locale);
    const { t } = context;
    const csrf = sessions.csrfToken(req);
    const write = req.method === 'POST';
    const fail = (status: number, lastAdmin = false) => {
      const message = lastAdmin ? t.lastAdmin : status === 404 ? t.missing : status === 409 ? t.conflict : status === 422 ? t.invalidCollection : status === 403 ? t.forbidden :
        status === 401 ? t.signInRequired : t.unavailable;
      res.status(status).send(templates.render('error.njk', {
        ...context, message, signIn: status === 401 && '/auth/sign-in',
      }));
    };
    if (cid && !isUuid(cid)) return fail(404);
    if (write && (!csrf || req.body?.csrf !== csrf || req.get('origin') !== login.origin)) return fail(403);
    const actor = await sessions.use(req);
    if (!actor) return fail(401);
    if (!actor.id) return write ? start(res, path, 'continue', actor.sessionId) : fail(401);
    try {
      if (!settings && (!write || !actor.recent) && !covers(await sessions.readSiteGrants(actor), 'admin')) return fail(cid ? 404 : 403);
      if (!write && !cid && req.query.recover !== undefined) {
        const id = req.query.recover;
        if (typeof id !== 'string' || !isUuid(id)) return fail(422);
        return res.redirect('/' + locale + '/collections/' + id + '/recover');
      }
      const previous = cid ? await loadPolicy(db, cid, actor.id) : undefined;
      // Even a missing target must pass through the same fresh global check
      // as a hidden one, including during a UserInfo outage.
      if (cid && !previous && !(recover && write && actor.recent)) return fail(404);
      if (settings && previous) requireLevel(previous, 4);
      if (!write) {
        const grants = settings && previous && previous.level === 5 && actor.recent
          ? (await db.query('SELECT principal_id, level FROM collection_grants WHERE collection_id=$1 ORDER BY principal_id', [cid])).rows
          : [];
        res.send(templates.render('admin.njk', {
          ...context, signedIn: true, csrf, recent: actor.recent, roles, item: settings ? previous : {}, path, grants, settings,
          recover, cid, revision: previous && previous.policy_revision,
        }));
        return;
      }
      if (!actor.recent) throw new ConfirmationRequired();
      if (Object.values(req.body).some(value => typeof value !== 'string' || value.includes('\0'))) return fail(422);
      const id = await sessions.privileged(actor, async (client, grants) => {
        if (!settings && !covers(grants, 'admin')) throw new AdminError(cid ? 404 : 403);
        if (cid && !previous) throw new AdminError(404);
        if (previous) {
          const item = await lockPolicy(client, previous, actor.id, req.body.revision);
          if (recover) await changeGrant(client, item, actor.id, actor.id, 5, 'recover');
          else await administer(client, item, actor.id, login.issuer, req.body, withdraw);
          return item.id;
        }
        return createCollection(client, actor.id, req.body);
      });
      const archived = settings && req.body.action === 'archive';
      res.redirect(303, '/' + locale + '/' + (archived ? '' : 'collections/' + id));
    } catch (error) {
      if (error instanceof ConfirmationRequired) return start(res, path, 'step-up', actor.sessionId);
      if (error instanceof AuthorizationRequired) return start(res, path, 'continue', actor.sessionId);
      if (error instanceof SessionEnded) return fail(401);
      fail(error instanceof AdminError ? error.status : 503, error instanceof AdminError && error.lastAdmin);
    }
  });
  return routes;
}
