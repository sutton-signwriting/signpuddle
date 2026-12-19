import { pageContext, switchLocale } from './browse-paths.js';
import { downloadRange } from './download-range.js';
import { Router, urlencoded, type Response } from 'express';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import nunjucks from 'nunjucks';
import type { Pool } from 'pg';
import { languages, locales, timestampFor, uiContext } from './catalogs/v1/index.js';
import { isUuid } from './collections.js';
import { removePrivateFile } from './export-cleanup.js';
import { entries, type Format } from './export-data.js';
import { enqueue, privateAccess, privateReceipt, type Receipt } from './private-export-jobs.js';
import { AuthorizationRequired, SessionEnded, type SessionStore } from './session-store.js';
import { maxAttempts } from './worker-lease.js';
import { transaction } from './transaction.js';

const retryAfter = '3';
const templates = nunjucks.configure('views', { autoescape: true, throwOnUndefined: true });

function deny(res: Response) {
  res.removeHeader('Content-Length');
  return res.status(404).end();
}

function attachment(res: Response, format: Format) {
  res.set({
    'Content-Type': (format === 'csv' ? 'text/csv' : 'application/json') + '; charset=utf-8',
    'Content-Disposition': 'attachment; filename="entries.' + format + '"',
    'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox",
  });
}

export function privateExports(db: Pool, sessions: SessionStore, origin: string, root: string) {
  const routes = Router({ caseSensitive: true, strict: true });
  routes.all('/:locale/collections/:cid/exports/entries.:format', (req, res, next) => {
    res.set('Referrer-Policy', 'same-origin');
    res.set('Cache-Control', 'private, no-store');
    res.set('Content-Security-Policy', "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    if (req.method !== 'POST') return next();
    urlencoded({ extended: false, limit: '1kb' })(req, res, error => {
      if (!error) return next();
      const context = uiContext(locales.find(tag => tag === req.params.locale) ?? 'en');
      const large = error.status === 413;
      res.status(large ? 413 : 422).send(templates.render('error.njk', {
        ...context, message: large ? context.t.formTooLarge : context.t.invalid,
      }));
    });
  }, async (req, res) => {
    const locale = locales.find(tag => tag === req.params.locale);
    const { format } = req.params;
    const cid = req.params.cid.toLowerCase();
    if (!locale || !isUuid(cid) || !['GET','HEAD','POST'].includes(req.method) ||
        (format !== 'csv' && format !== 'json')) return deny(res);
    const { job, status } = req.query;
    if ((job !== undefined && (typeof job !== 'string' || !isUuid(job))) ||
        (status !== undefined && (!job || status !== '1')) ||
        Object.keys(req.query).some(key => key !== 'job' && key !== 'status')) return deny(res);
    const actor = await sessions.use(req, job ? 'poll' : 'background');
    if (!actor?.id) return deny(res);
    const request = { actor: actor.id, cid, format } as const;
    const context = pageContext(locale, true);
    const path = context.links.collection(cid) + '/exports/entries.' + format;
    const download = path + '?job=' + job;
    const receipt = download + '&status=1';
    const csrf = sessions.csrfToken(req);
    const show = (name: string, result?: Receipt) => {
      const destination = job ? receipt : path;
      res.send(templates.render('export.njk', {
        ...context, cid, name, path, csrf, receipt, download, format, result, maxAttempts, retryAfter,
        timestamp: timestampFor(locale),
        switches: locales.map(tag => ({ tag, name: languages[tag], href: switchLocale({ locale, path: destination }, tag) })),
      }));
    };
    if (req.method === 'POST') {
      if (!csrf || req.body?.csrf !== csrf || req.get('origin') !== origin) return res.status(403).end();
      const queued = await sessions.write(actor, 'ordinary', (client, _, check) => enqueue(client, request, check, job))
        .catch(error => {
          if (!(error instanceof SessionEnded || error instanceof AuthorizationRequired)) throw error;
        });
      if (!queued) return deny(res);
      await removePrivateFile(root, queued.replaced);
      return res.redirect(303, path + '?job=' + queued.id + (req.body.receipt === '1' ? '&status=1' : ''));
    }
    const sameSession = async () => {
      const current = await sessions.use(req, 'poll');
      return current?.id === actor.id && current.sessionId === actor.sessionId;
    };
    if (job !== undefined) {
      const initial = await privateReceipt(db, request, job);
      if (!initial) return deny(res);
      const retrieve = !status && initial.status === 'succeeded';
      const file = retrieve && initial.private_file
        ? await open(join(root, 'export-private', initial.private_file)).catch(error => {
            if (error.code !== 'ENOENT') throw error;
          })
        : undefined;
      try {
        const info = await file?.stat();
        if (!await sameSession()) return deny(res);
        // Opening the file or renewing credentials may outlast the receipt or its grant.
        const result = await privateReceipt(db, request, job);
        if (!result) return deny(res);
        if (result.status === 'queued' || result.status === 'running') {
          res.status(202).location(receipt).set('Retry-After', retryAfter);
        }
        if (!retrieve) return show(result.name, result);
        if (!file || !info || result.status !== 'succeeded' || result.private_file !== initial.private_file) return deny(res);
        attachment(res, format);
        const range = downloadRange(req, res, info.size);
        if (range === null) return res.end();
        res.set('Content-Length', String(range ? range.end - range.start + 1 : info.size));
        if (req.method === 'HEAD') return res.end();
        await pipeline(file.createReadStream(range), res);
      } finally { await file?.close(); }
      return;
    }
    const { rows: [plan] } = await db.query(`SELECT content_revision, policy_revision, EXISTS(
      SELECT FROM active_entries WHERE collection_id=c.id OFFSET 200) AS slow ${privateAccess}`, [actor.id, cid]);
    if (!plan || !await sameSession()) return deny(res);
    await transaction(db, async client => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const { rows: [item] } = await client.query(`SELECT c.name ${privateAccess}
        AND content_revision=$3 AND policy_revision=$4`, [actor.id, cid, plan.content_revision, plan.policy_revision]);
      if (!item) return deny(res);
      if (plan.slow) return show(item.name);
      attachment(res, format);
      if (req.method === 'HEAD') return res.end();
      await pipeline(entries(client, cid, format), res);
    });
  });
  return routes;
}
