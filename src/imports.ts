import { protectedPages, signInLink } from './browse-paths.js';
import { randomUUID } from 'node:crypto';
import { Router, urlencoded } from 'express';
import { rateLimit } from 'express-rate-limit';
import nunjucks from 'nunjucks';
import type { Pool } from 'pg';
import { AdminError, loadPolicy } from './administration.js';
import { locales, uiContext } from './catalogs/v1/index.js';
import { isUuid } from './collections.js';
import { enqueue } from './import-upload.js';
import { levels } from './policy.js';
import { approveImport } from './import-approval.js';
import type { Challenge } from './auth.js';
import { SessionEnded, ConfirmationRequired, AuthorizationRequired, type SessionStore } from './session-store.js';

const templates = nunjucks.configure('views', { autoescape: true, throwOnUndefined: true });

export function imports(db: Pool, login: { origin: string; issuer?: string }, sessions: SessionStore, challenge: Challenge) {
  const routes = Router({ caseSensitive: true, strict: true });
  const base = '/:locale/collections/:cid/imports';
  const parse = urlencoded({ extended: false, limit: '2kb' });
  const throttle = rateLimit({
    limit: 20, windowMs: 60_000,
    handler: (_req, res) => {
      const context = uiContext(res.locals.locale);
      res.status(429).send(templates.render('error.njk', { ...context, message: context.t.tooManyRequests }));
    },
  });
  routes.all([base, base + '/:id'], (req, res, next) => {
    const locale = locales.find(tag => tag === req.params.locale);
    if (!locale || !['GET', 'HEAD', 'POST'].includes(req.method)) return next('route');
    res.locals.locale = locale;
    res.set('Cache-Control', 'private, no-store');
    res.set('Referrer-Policy', 'same-origin');
    res.set('Content-Security-Policy', "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self' " + (login.issuer ?? ''));
    if (req.method === 'POST') return throttle(req, res, next);
    next();
  }, async (req, res) => {
    const locale = res.locals.locale;
    const context = uiContext(locale);
    const { t } = context;
    const { cid, id } = req.params as { cid: string; id?: string };
    const links = protectedPages(locale);
    const valid = isUuid(cid) && (!id || isUuid(id));
    const path = links.imports(cid, id);
    const write = req.method === 'POST';
    const fail = (status: number) => {
      const messages: Record<number, string> = {
        401: t.signInRequired, 403: t.forbidden, 404: t.missing, 409: t.conflict,
        413: t.formTooLarge, 422: t.invalidImport,
      };
      res.status(status).send(templates.render('error.njk', {
        ...context, message: messages[status] ?? t.unavailable, signIn: valid && (status === 401 || (status === 404 && id)) && signInLink(path),
      }));
    };
    if (!valid) return fail(404);
    const csrf = sessions.csrfToken(req);
    if (write && (!csrf || req.get('origin') !== login.origin)) return fail(403);
    let sessionId;
    try {
      if (id && write) {
        await new Promise<void>((resolve, reject) => parse(req, res, error =>
          error ? reject(new AdminError(error.status === 413 ? 413 : 422)) : resolve()));
        if (req.body?.csrf !== csrf) return fail(403);
      }
      const activity = id ? 'poll' : req.query.continued === '1' ? 'background' : undefined;
      const actor = await sessions.use(req, write ? undefined : activity);
      if (actor && !actor.id && !write && req.query.continued !== '1') {
        return challenge(res, path, 'continue', actor.sessionId);
      }
      if (!actor?.id || !csrf) return fail(id ? 404 : 401);
      sessionId = actor.sessionId;
      const item = await loadPolicy(db, cid, actor.id);
      if (item?.level !== levels.admin) return fail(!id && item?.level ? 403 : 404);
      const view = { ...context, signedIn: true, item, csrf, path, links };
      if (write && !id) {
        const location = links.imports(cid, await enqueue(db, sessions, req, item, actor, csrf));
        return res.status(202).location(location).send(templates.render('imports.njk', { ...view, location }));
      }
      if (!id) return res.send(templates.render('imports.njk', { ...view, key: randomUUID() }));
      const { rows: [job] } = await db.query(`SELECT * FROM jobs WHERE id=$1 AND collection_id=$2
        AND actor_id=$3 AND kind='import'`, [id, cid, actor.id]);
      if (!job) return fail(404);
      if (write) {
        await approveImport(sessions, actor, job, req.body, item);
        return res.redirect(303, path);
      }
      const { rows } = await db.query('SELECT payload FROM import_rows WHERE job_id=$1 ORDER BY ordinal LIMIT 5', [job.id]);
      res.send(templates.render('imports.njk', { ...view, job, samples: rows.map(row => JSON.parse(row.payload)) }));
    } catch (error) {
      if (error instanceof AuthorizationRequired && !id) return fail(401);
      if (error instanceof SessionEnded) return fail(401);
      if (sessionId && id && (error instanceof ConfirmationRequired || error instanceof AuthorizationRequired)) {
        return challenge(res, path, error instanceof ConfirmationRequired ? 'step-up' : 'continue', sessionId);
      }
      fail(error instanceof AdminError ? error.status : 503);
    }
  });
  return routes;
}
