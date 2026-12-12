import { fields, findCollection, isCollectionId, listCollections, type Filters } from './collections.js';
import { Router } from 'express';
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

export function browse(db: Pool) {
  const routes = Router();
  routes.get(['/', '/collections/:cid', '/:locale/', '/:locale/collections/:cid'], async (req, res, next) => {
    const prefix = locales.find(tag => tag.toLowerCase() === String(req.params.locale).toLowerCase());
    if (req.params.locale && !prefix) return next();
    res.set('Cache-Control', 'no-store');
    res.set('Content-Security-Policy', "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    const cid = req.params.cid as string | undefined;
    const { filters, page, invalid } = parseBrowseQuery(cid ? {} : req.query);
    const query = (n: number) => browseQuery(filters, n);
    const ui = req.query.ui;
    const mapped = typeof ui === 'string' && /^[1-9]\d*$/.test(ui) ? legacyUI[Number(ui)] : undefined;
    const accepted = req.acceptsLanguages(...locales);
    const locale = prefix ?? mapped ?? locales.find(tag => tag === accepted) ?? 'en';
    const t = messages[locale];
    const context = { locale, t, dir: locale === 'ar' ? 'rtl' : 'ltr' };
    if (invalid) {
      res.status(422).send(templates.render('error.njk', { ...context, message: t.invalid }));
      return;
    }
    const destination = cid ? 'collections/' + (isCollectionId(cid) ? cid : 'missing') : query(page);
    const switchTo = cid && locales.find(tag => tag === req.query.switch);
    if (!prefix || switchTo) {
      res.vary('Accept-Language').redirect('/' + (switchTo || locale) + '/' + destination);
      return;
    }
    let result;
    try {
      result = cid ? { items: await findCollection(db, cid) } : await listCollections(db, filters, page);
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
      switches: locales.map(tag => ({
        tag, name: languages[tag],
        // Relative links keep hidden and absent responses byte-identical.
        href: missing ? '?switch=' + tag : '/' + tag + '/' + destination,
      })),
      items, cid, missing, controls, total: listing?.total,
      previous: page > 1 ? '/' + locale + '/' + query(page - 1) : null,
      next: listing?.hasNext ? '/' + locale + '/' + query(page + 1) : null,
    }));
  });
  return routes;
}
