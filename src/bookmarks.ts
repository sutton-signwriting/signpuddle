import { failures } from './monitor.js';
import { destination, localized, searchQuery } from './browse-paths.js';
import type { RequestHandler } from 'express';
import type { Pool } from 'pg';
import nunjucks from 'nunjucks';
import { locales, uiContext, type Locale } from './catalogs/v1/index.js';

const templates = nunjucks.configure('views', { autoescape: true, throwOnUndefined: true });
export const bookmarkFont = 'orbit/manrope.woff2';
const wordModes = new Map([['any', 'contains'], ['start', 'prefix'], ['exact', 'exact']]);
const prefix = /^\/(?:sp20|(?:signpuddle|SignPuddle)(?:2\.0|1\.6))\//;

function positive(value: string) {
  return /^[1-9]\d{0,9}$/.test(value) && Number(value) <= 2147483647;
}

export async function legacyLocale(db: Pool, ui: unknown) {
  if (typeof ui !== 'string' || !positive(ui)) return;
  const { rows: [match] } = await db.query('SELECT locale FROM legacy_ui WHERE ui=$1', [ui]);
  return locales.find(tag => tag === match?.locale);
}

async function resolve(db: Pool, page: string, params: URLSearchParams, origin: string, locale: string, media: boolean) {
  const root = origin + '/' + locale + '/';
  const sgn = params.get('sgn');
  const sid = params.get('sid');
  const browse = page === '' || page === 'index.php';
  const word = page === 'searchword.php';
  const search = word || page === 'searchquery.php';
  const entry = page === 'canvas.php' || page === 'doc.php';
  const tool = page === 'signmaker.php' || page === 'signtext.php';
  const feed = page === 'dictionary.php' || page === 'alphabet.php';
  if (!browse && !entry && !search && !tool && !feed) return;
  const termKeys = word ? ['word', 'search', 'q', 'sTrm'] : ['query', 'q', 'qsearch'];
  const filters = word ? [...termKeys, 'mode', 'type'] : termKeys;
  for (const [key, value] of params) {
    if (params.getAll(key).length !== 1) return;
    if (['ui', 'sgn', 'sid'].includes(key)) {
      if (!positive(value)) return;
    } else if (!search || !filters.includes(key)) return;
  }
  if ((entry && !sid) || (browse && sid)) return;
  if (!sgn && !sid) return browse ? root : undefined;
  if (feed) {
    if (!media || sid) return;
    const name = page.slice(0, -4);
    const { rows: [files] } = await db.query(`
      SELECT f.* FROM public_exports f JOIN collections c USING (id) WHERE c.legacy_sgn=$1`, [sgn]);
    if (files?.[name]) return origin + '/exports/' + files.id + '/' + name + '.json';
    return;
  }
  let suffix = '';
  if (search) {
    if (sid) return;
    const terms = termKeys.filter(key => params.has(key));
    if (terms.length > 1) return;
    const q = params.get(terms[0]) ?? undefined;
    const type = params.get('type');
    if (type !== null && (params.has('mode') || !wordModes.has(type))) return;
    const mode = type === null ? params.get('mode') ?? undefined : wordModes.get(type);
    const parsed = searchQuery(word ? { q, mode } : { type: 'query', q });
    if (parsed.invalid) return;
    suffix = '/search' + parsed.query(1);
  }

  // A hidden or deleted namesake still makes a bare sid ambiguous.
  const { rows: [target] } = await db.query(`
    SELECT c.id, e.id AS entry FROM collections c JOIN public_collections p USING (id)
    LEFT JOIN entries e ON e.collection_id=c.id AND e.legacy_sid=$2 AND e.deleted_at IS NULL
    WHERE c.legacy_sgn IS NOT NULL AND ($1::integer IS NULL OR c.legacy_sgn=$1)
      AND ($2::integer IS NULL OR e.id IS NOT NULL)
      AND NOT EXISTS (
        SELECT FROM legacy_entry_keys k WHERE k.sid=$2
          AND ($1 IS NULL OR k.sgn=$1) AND (k.ambiguous OR k.sgn<>c.legacy_sgn))
      AND ($1 IS NOT NULL OR NOT EXISTS (
        SELECT FROM entries other WHERE other.legacy_sid=$2 AND other.id<>e.id))`, [sgn, sid]);
  if (!target) return;
  const collection = root + 'collections/' + target.id;
  if (tool) return collection + '/tools/' + page.slice(0, -4) + (sid ? '?entry=' + target.entry : '');
  return sid ? collection + '/entries/' + target.entry : collection + suffix;
}

export function apexBookmarks(db: Pool, origin: string): RequestHandler {
  return async (req, res, next) => {
    if (req.headers.host !== 'signpuddle.org') return next();
    res.set('Cache-Control', 'no-store');
    res.set('Referrer-Policy', 'no-referrer');
    if (req.method !== 'GET' && req.method !== 'HEAD') return res.status(405).end();
    const params = new URLSearchParams(req.originalUrl.slice(req.path.length));
    const ui = params.getAll('ui');
    if (ui.length > 1 || (ui.length && !positive(ui[0]))) return res.status(404).end();
    params.delete('ui');
    const path = ui.length ? req.path + (params.size ? '?' + params : '') : req.originalUrl;
    const target = destination(path, 'bookmark');
    if (!target || (ui.length && target.locale)) return res.status(404).end();
    const locale = ui.length && await legacyLocale(db, ui[0]);
    res.redirect(302, origin + (locale ? localized(locale, target.path) : target.path));
  };
}

export function bookmarks(db: Pool, origin: string, media: boolean, status = '302'): RequestHandler {
  if (status !== '302' && status !== '301') throw Error('Invalid LEGACY_REDIRECT_STATUS');
  return async (req, res, next) => {
    const match = prefix.exec(req.path);
    if (!match || req.headers.host !== 'signbank.org' || !['GET', 'HEAD'].includes(req.method)) return next();
    const page = req.path.slice(match[0].length);
    const raw = req.url.slice(req.path.length);
    const params = new URLSearchParams(raw);
    const ids = params.getAll('ui');
    let locale: Locale = 'en';
    let destination;
    let unavailable = false;
    try {
      if (ids.length === 1) locale = await legacyLocale(db, ids[0]) ?? locale;
      if (!/%(?![0-9a-f]{2})/i.test(raw) && !params.toString().includes('%EF%BF%BD')) {
        destination = await resolve(db, page, params, origin, locale, media);
      }
    } catch {
      unavailable = true;
    }
    res.set('Referrer-Policy', 'no-referrer');
    if (status === '302' || !destination) res.set('Cache-Control', 'no-store');
    if (destination) return res.redirect(Number(status), destination);
    if (!unavailable) failures.redirectMisses++;
    const assets = origin + '/assets/';
    res.set('Content-Security-Policy', [
      "default-src 'none'", "base-uri 'none'", "frame-ancestors 'none'",
      'style-src ' + assets + 'browse.css', 'img-src ' + assets + 'orbit/',
      'font-src ' + assets + bookmarkFont,
    ].join('; '));
    const context = uiContext(locale);
    res.status(unavailable ? 503 : 404).send(templates.render('error.njk', {
      ...context, origin, message: unavailable ? context.t.unavailable : context.t.missingBookmark,
      signIn: !unavailable && origin + '/auth/sign-in',
    }));
  };
}
