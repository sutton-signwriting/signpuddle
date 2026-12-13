import { protectedPages } from './browse-paths.js';
import { downloadRange } from './download-range.js';
import { Router, urlencoded, type Response } from 'express';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import nunjucks from 'nunjucks';
import type { Pool, PoolClient } from 'pg';
import { locales, uiContext } from './catalogs/v1/index.js';
import { isUuid } from './collections.js';
import { entries, type Format } from './export-data.js';
import type { SessionStore } from './session-store.js';
import { transaction } from './transaction.js';

const templates = nunjucks.configure('views', { autoescape: true, throwOnUndefined: true });
const access = `FROM collection_access($1) a JOIN collections c USING(id)
  WHERE c.id=$2 AND a.level>=1 AND c.public_level=0`;

function attachment(res: Response, format: Format) {
  res.set({
    'Content-Type': (format === 'csv' ? 'text/csv' : 'application/json') + '; charset=utf-8',
    'Content-Disposition': 'attachment; filename="entries.' + format + '"',
    'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox",
  });
}

async function enqueue(db: PoolClient, actor: string, cid: string, format: Format, recheck: () => Promise<void>) {
  await db.query('SELECT id FROM collections WHERE id=$1 FOR UPDATE', [cid]);
  const { rows: [item] } = await db.query('SELECT content_revision, policy_revision ' + access, [actor, cid]);
  if (!item) return;
  await recheck();
  const args = [actor, cid, format, item.content_revision, item.policy_revision];
  await db.query(`DELETE FROM exports WHERE actor_id=$1 AND collection_id=$2 AND format=$3
    AND (revision<>$4 OR policy_revision<>$5 OR expires_at<=now() OR status='failed')`, args);
  const { rows: [job] } = await db.query(`INSERT INTO exports(actor_id,collection_id,format,revision,policy_revision,expires_at)
    VALUES ($1,$2,$3,$4,$5,now()+interval '1 hour')
    ON CONFLICT (collection_id,actor_id,format) DO UPDATE SET revision=excluded.revision RETURNING id`, args);
  return job.id as string;
}

export function privateExports(db: Pool, sessions: SessionStore, origin: string, root: string) {
  const routes = Router({ caseSensitive: true, strict: true });
  routes.all('/:locale/collections/:cid/exports/entries.:format', (req, res, next) => {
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
        (format !== 'csv' && format !== 'json')) return res.status(404).end();
    const actor = await sessions.use(req, 'background');
    if (!actor?.id) return res.status(404).end();
    const path = '/' + locale + '/collections/' + cid + '/exports/entries.' + format;
    const csrf = sessions.csrfToken(req);
    const context = uiContext(locale);
    const show = (id?: string, failure?: string) => {
      const link = id && path + '?job=' + id;
      if (link) res.status(202).location(link).set('Retry-After', '3');
      res.send(templates.render('export.njk', { ...context, links: protectedPages(locale), path, csrf, link, format, failure, signedIn: true }));
    };
    if (req.method === 'POST') {
      if (!csrf || req.body?.csrf !== csrf || req.get('origin') !== origin) return res.status(403).end();
      const id = await sessions.write(actor, 'ordinary', (client, _, check) => enqueue(client, actor.id, cid, format, check));
      if (!id) return res.status(404).end();
      return res.redirect(303, path + '?job=' + id);
    }
    const job = req.query.job;
    if (job !== undefined) {
      if (typeof job !== 'string' || !isUuid(job)) return res.status(404).end();
      const { rows: [result] } = await db.query(`SELECT x.status, x.failure, x.private_file FROM exports x
        JOIN collections c ON c.id=x.collection_id JOIN collection_access($1) a ON a.id=c.id
        WHERE x.actor_id=$1 AND c.id=$2 AND x.format=$3 AND x.id=$4 AND c.public_level=0 AND a.level>=1
          AND x.revision=c.content_revision AND x.policy_revision=c.policy_revision AND x.expires_at>now()`,
        [actor.id, cid, format, job]);
      if (!result) return res.status(404).end();
      if (result.status === 'failed') return show(undefined, result.failure);
      if (result.status !== 'succeeded') return show(job);
      const file = await open(join(root, 'export-private', result.private_file));
      try {
        attachment(res, format);
        const { size } = await file.stat();
        const range = downloadRange(req, res, size);
        if (range === null) return res.end();
        res.set('Content-Length', String(range ? range.end - range.start + 1 : size));
        if (req.method === 'HEAD') return res.end();
        await pipeline(file.createReadStream(range), res);
      } finally { await file.close(); }
      return;
    }
    await transaction(db, async client => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const { rows: [item] } = await client.query(`SELECT EXISTS(
        SELECT FROM active_entries WHERE collection_id=c.id OFFSET 200) AS slow ${access}`, [actor.id, cid]);
      if (!item) return res.status(404).end();
      if (item.slow) return show();
      attachment(res, format);
      if (req.method === 'HEAD') return res.end();
      await pipeline(entries(client, cid, format), res);
    });
  });
  return routes;
}
