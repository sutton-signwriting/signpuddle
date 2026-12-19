import { pageContext, signInLink, switchLocale } from './browse-paths.js';
import { randomUUID } from 'node:crypto';
import { Router, urlencoded } from 'express';
import { rateLimit } from 'express-rate-limit';
import nunjucks from 'nunjucks';
import type { Pool } from 'pg';
import { AdminError, loadPolicy } from './administration.js';
import { languages, locales, uiContext } from './catalogs/v1/index.js';
import { isUuid } from './collections.js';
import { enqueue, UploadError } from './import-upload.js';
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
    const context = pageContext(locale, true);
    const { links, t } = context;
    const { cid, id } = req.params as { cid: string; id?: string };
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
      const requireAdmin = async () => {
        const item = await loadPolicy(db, cid, actor.id);
        if (item?.level !== levels.admin) throw new AdminError(!id && item?.level ? 403 : 404);
        return item;
      };
      const recheckSession = async () => {
        const current = await sessions.use(req, 'poll');
        if (current?.id !== actor.id || current.sessionId !== actor.sessionId) throw new AdminError(id ? 404 : 401);
      };
      const item = await requireAdmin();
      const render = (fields: object, destination = path) => res.send(templates.render('imports.njk', {
        ...context, item, csrf, path, ...fields,
        switches: locales.map(tag => ({ tag, name: languages[tag], href: switchLocale({ locale, path: destination }, tag) })),
      }));
      if (!id) {
        if (!write) return render({ key: randomUUID() });
        try {
          const location = links.imports(cid, await enqueue(db, sessions, req, item, actor, csrf));
          res.status(202).location(location);
          return render({ location }, location);
        } catch (error) {
          if (!(error instanceof UploadError)) throw error;
          // A malformed or oversized upload never reached the enqueue authorization.
          const current = await requireAdmin();
          await recheckSession();
          res.status(error.status);
          return render({ item: current, key: randomUUID(), choices: error.choices,
            feedback: error.status === 413 ? t.formTooLarge : t.invalidImport });
        }
      }
      // Read the receipt, current grant and bounded sample in one snapshot.
      const { rows: [job] } = await db.query(`
        SELECT j.*, CASE WHEN NOT $5 AND j.digest IS NOT NULL AND j.status IN ('preview','paused','retryable')
          THEN ARRAY(SELECT payload FROM import_rows WHERE job_id=j.id ORDER BY ordinal LIMIT 5)
        END AS samples
        FROM jobs j JOIN collection_access($3) a ON a.id=j.collection_id AND a.level=$4
        WHERE j.id=$1 AND j.collection_id=$2 AND j.actor_id=$3 AND j.kind='import'`,
      [id, cid, actor.id, levels.admin, write]);
      if (!job) return fail(404);
      if (write) {
        await approveImport(sessions, actor, job, req.body, item);
        return res.redirect(303, path);
      }
      await recheckSession();
      if (job.status === 'failed' && !job.digest) return render({ job, key: randomUUID(), choices: job });
      render({ job, samples: job.samples?.map((payload: string) => JSON.parse(payload)) });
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
