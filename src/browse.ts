import { fields, findCollection, listCollections, type Filters } from './collections.js';
import { Router } from 'express';
import type { Pool } from 'pg';
import nunjucks from 'nunjucks';
import { languages, locales, messages, legacyUI } from './catalogs/v1/index.js';

const templates = nunjucks.configure('views', { autoescape: true, throwOnUndefined: true });

function place(country: string, locale: string) {
  const flag = Array.from(country, letter => String.fromCodePoint(127397 + letter.charCodeAt(0))).join('');
  return flag + ' ' + new Intl.DisplayNames(locale, { type: 'region' }).of(country);
}

export function browse(db: Pool) {
  const routes = Router();
  routes.get(['/', '/collections/:cid', '/:locale/', '/:locale/collections/:cid'], async (req, res, next) => {
    const locale = locales.find(tag => tag.toLowerCase() === String(req.params.locale).toLowerCase());
    if (req.params.locale && !locale) return next();
    res.set('Cache-Control', 'no-store');
    res.set('Content-Security-Policy', "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    const cid = req.params.cid as string | undefined;
    const filters: Filters = {};
    for (const field of fields) {
      const value = req.query[field];
      if (typeof value === 'string' && value.length <= 100 && value.trim()) filters[field] = value;
    }
    const page = typeof req.query.page === 'string' && /^[1-9]\d{0,7}$/.test(req.query.page)
      ? Number(req.query.page) : 1;
    function query(n: number) {
      const params = new URLSearchParams(filters);
      if (n > 1) params.set('page', String(n));
      return params.size ? '?' + params : '';
    }
    if (!locale) {
      const ui = req.query.ui;
      const mapped = typeof ui === 'string' && /^[1-9]\d*$/.test(ui) ? legacyUI[Number(ui)] : undefined;
      const preferred = mapped || req.acceptsLanguages(...locales) || 'en';
      const destination = cid ? 'collections/' + (/^[a-f0-9-]+$/i.test(cid) ? cid : 'missing') : query(page);
      res.vary('Accept-Language').redirect('/' + preferred + '/' + destination);
      return;
    }
    const t = messages[locale];
    const result = cid ? { items: await findCollection(db, cid) } : await listCollections(db, filters, page);
    const items = result.items;
    for (const item of items) item.place = place(item.country, locale);
    const controls = cid ? [] : fields.map(field => ({
      field, selected: filters[field],
      options: result[field].map((value: string) => ({
        value, label: field === 'country' ? place(value, locale)
          : field === 'kind' ? t[value as keyof typeof t] : value,
      })),
    }));
    const missing = cid && !items.length;
    res.status(missing ? 404 : 200).send(templates.render('browse.njk', {
      locale, t, dir: locale === 'ar' ? 'rtl' : 'ltr',
      switches: locales.map(tag => ({
        tag, name: languages[tag],
        href: '/' + tag + '/' + (cid && !missing ? 'collections/' + cid : query(page)),
      })),
      items, cid, missing, controls, total: result.total,
      previous: page > 1 ? '/' + locale + '/' + query(page - 1) : null,
      next: result.hasNext ? '/' + locale + '/' + query(page + 1) : null,
    }));
  });
  return routes;
}
