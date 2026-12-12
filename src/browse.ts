import type { Sessions } from './sessions.js';
import { render } from './render.js';
import { findEntry, preview } from './entries.js';
import { fields, findCollection, isUuid, listCollections, type Filters } from './collections.js';
import { Router, urlencoded, type RequestHandler } from 'express';
import type { Pool } from 'pg';
import nunjucks from 'nunjucks';
import { languages, locales, messages, legacyUI } from './catalogs/v1/index.js';

const templates = nunjucks.configure('views', { autoescape: true, throwOnUndefined: true });

function place(country: string, locale: string) {
  const flag = Array.from(country, letter => String.fromCodePoint(127397 + letter.charCodeAt(0))).join('');
  return flag + ' ' + new Intl.DisplayNames(locale, { type: 'region' }).of(country);
}

function parseBrowseQuery(params: Record<string, unknown>) {
  const filters: Filters = {};
  const rules = {
    country: /^[A-Z]{2}$/,
    region: /^[A-Z]{2}-[A-Z0-9]{1,3}$/,
    language: /^[^\p{Cc}]{1,100}$/u,
    kind: /^(dictionary|literature|encyclopedia)$/,
  };
  let invalid = false;
  for (const field of fields) {
    const value = params[field];
    if (value === undefined || value === '') continue;
    if (typeof value === 'string' && rules[field].test(value)) filters[field] = value;
    else invalid = true;
  }
  const page = params.page ?? '1';
  if (typeof page !== 'string' || !/^[1-9]\d{0,7}$/.test(page)) invalid = true;
  return { filters, page: invalid ? 1 : Number(page), invalid };
}

function browseQuery(filters: Filters, page: number) {
  const params = new URLSearchParams(filters);
  if (page > 1) params.set('page', String(page));
  return params.size ? '?' + params : '';
}

async function entryPage(
  entry: Awaited<ReturnType<typeof findEntry>>,
  result: ReturnType<typeof preview> | null,
  context: object,
) {
  const image = result && !result.invalid ? await render(result.field, result.fsw, 'svg') : null;
  return templates.render('entry.njk', { ...context, entry, result, image: image?.toString('base64') });
}

export function browse(db: Pool, sessions?: Sessions) {
  const routes = Router();
  const entryPath = '/collections/:cid/entries/:eid';
  const show: RequestHandler = async (req, res, next) => {
    const prefix = locales.find(tag => tag.toLowerCase() === String(req.params.locale).toLowerCase());
    if (req.params.locale && !prefix) return next();
    const principal = await sessions?.use(req, 'interactive');
    res.set('Cache-Control', principal ? 'private, no-store' : 'no-store');
    res.set('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    const cid = req.params.cid as string | undefined;
    const eid = req.params.eid as string | undefined;
    const { filters, page, invalid } = parseBrowseQuery(cid ? { page: eid ? undefined : req.query.page } : req.query);
    const query = (n: number) => browseQuery(filters, n);
    const ui = req.query.ui;
    const mapped = typeof ui === 'string' && /^[1-9]\d*$/.test(ui) ? legacyUI[Number(ui)] : undefined;
    const accepted = req.acceptsLanguages(...locales);
    const locale = prefix ?? mapped ?? principal?.locale ?? locales.find(tag => tag === accepted) ?? 'en';
    const t = messages[locale];
    const context = { signedIn: !!principal, locale, t, dir: locale === 'ar' ? 'rtl' : 'ltr' };
    if (res.locals.tooLarge) {
      res.status(413).send(templates.render('error.njk', { ...context, message: t.tooLarge }));
      return;
    }
    if (invalid) {
      res.status(422).send(templates.render('error.njk', { ...context, message: t.invalid }));
      return;
    }
    const collection = cid ? 'collections/' + (isUuid(cid) ? cid : 'missing') : '';
    const destination = collection + (eid ? '/entries/' + (isUuid(eid) ? eid : 'missing') : query(page));
    const switchTo = cid && locales.find(tag => tag === req.query.switch);
    if (!prefix || switchTo) {
      res.vary('Accept-Language').redirect('/' + (switchTo || locale) + '/' + destination);
      return;
    }
    const signIn = sessions && !principal ? '/auth/sign-in?returnTo=' + encodeURIComponent('/' + locale + '/' + destination) : null;
    const switches = (missing: boolean) => locales.map(tag => ({
      tag, name: languages[tag],
      // Relative links keep hidden and absent responses byte-identical.
      href: missing ? '?switch=' + tag : '/' + tag + '/' + destination,
    }));
    let result;
    try {
      if (cid && eid) {
        const entry = await findEntry(db, cid, eid);
        const previewResult = entry && req.method === 'POST' ? preview(req.body) : null;
        res.status(!entry ? 404 : previewResult?.invalid ? 422 : 200).send(await entryPage(entry, previewResult, {
          ...context, signIn: entry && signIn, collection, destination, switches: switches(!entry),
        }));
        return;
      }
      result = cid ? await findCollection(db, cid, page) : await listCollections(db, filters, page);
    } catch {
      res.status(503).send(templates.render('error.njk', { ...context, message: t.unavailable }));
      return;
    }
    const items = result.items.map(item => ({ ...item, place: place(item.country, locale) }));
    const listing = 'total' in result ? result : null;
    const controls = !listing ? [] : fields.map(field => ({
      field, selected: filters[field],
      options: listing[field].map(value => ({
        value, label: field === 'country' ? place(value, locale)
          : field === 'kind' ? t[value as keyof typeof t] : value,
      })),
    }));
    const missing = cid && !items.length;
    res.status(missing ? 404 : 200).send(templates.render('browse.njk', {
      ...context,
      signIn: !missing && signIn, switches: switches(!!missing),
      items, cid, missing, controls, total: listing?.total,
      previous: page > 1 ? '/' + locale + '/' + collection + query(page - 1) : null,
      next: result.hasNext ? '/' + locale + '/' + collection + query(page + 1) : null,
    }));
  };
  routes.get(['/', '/collections/:cid', '/:locale/', '/:locale/collections/:cid', entryPath, '/:locale' + entryPath], show);
  const parse = urlencoded({ extended: false, limit: '32kb' });
  routes.post('/:locale' + entryPath + '/preview', (req, res, next) => {
    parse(req, res, error => {
      if (error?.status !== 413) return next(error);
      res.locals.tooLarge = true;
      next();
    });
  }, show);
  routes.get('/:locale' + entryPath + '/:field.:format', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Content-Security-Policy', "default-src 'none'; sandbox");
    const { locale, cid, eid, field, format } = req.params;
    const language = locales.find(tag => tag.toLowerCase() === String(locale).toLowerCase());
    if (!language) return res.sendStatus(404);
    const t = messages[language];
    if (typeof cid !== 'string' || typeof eid !== 'string' ||
        (field !== 'sign' && field !== 'signtext') || (format !== 'svg' && format !== 'png')) {
      return res.status(404).type('text').send(t.noEntry);
    }
    const value = (await findEntry(db, cid, eid))?.[field];
    if (!value) return res.status(404).type('text').send(t.noEntry);
    const bytes = await render(field, value, format);
    if (!bytes) return res.status(503).type('text').send([t.noImage, t[field], value].join('\n'));
    res.type(format).send(bytes);
  });
  return routes;
}
