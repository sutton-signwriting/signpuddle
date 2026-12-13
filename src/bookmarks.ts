import { searchQuery } from './browse-paths.js';
import type { RequestHandler } from 'express';
import type { Pool } from 'pg';
import nunjucks from 'nunjucks';
import { locales, uiContext } from './catalogs/v1/index.js';

const templates = nunjucks.configure('views', { autoescape: true, throwOnUndefined: true });
const prefix = /^\/(?:sp20|(?:signpuddle|SignPuddle)(?:2\.0|1\.6))\//;

function positive(value: string) {
  return /^[1-9]\d{0,9}$/.test(value) && Number(value) <= 2147483647;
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
  const filters = word ? ['word', 'search', 'q', 'mode'] : ['query', 'q'];
  for (const [key, value] of params) {
    if (params.getAll(key).length !== 1) return;
    if (['ui', 'sgn', 'sid'].includes(key)) {
      if (!positive(value)) return;
    } else if (!search || !filters.includes(key)) return;
  }
  if (entry && !sid) return;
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
    const terms = filters.filter(key => key !== 'mode' && params.has(key));
    if (terms.length > 1) return;
    const q = params.get(terms[0]) ?? undefined;
    const parsed = searchQuery(word ? { q, mode: params.get('mode') ?? undefined } : { type: 'query', q });
    if (parsed.invalid) return;
    suffix = '/search' + parsed.query(1);
  }

  // A hidden or deleted namesake still makes a bare sid ambiguous.
  const { rows: [target] } = await db.query(`
    SELECT c.id, e.id AS entry FROM collections c JOIN public_collections p USING (id)
    LEFT JOIN entries e ON e.collection_id=c.id AND e.legacy_sid=$2 AND e.deleted_at IS NULL
    WHERE c.legacy_sgn IS NOT NULL AND ($1::integer IS NULL OR c.legacy_sgn=$1)
      AND ($2::integer IS NULL OR e.id IS NOT NULL)
      AND ($1 IS NOT NULL OR NOT EXISTS (
        SELECT FROM entries other WHERE other.legacy_sid=$2 AND other.id<>e.id))`, [sgn, sid]);
  if (!target) return;
  const collection = root + 'collections/' + target.id;
  if (tool) return collection + '/tools/' + page.slice(0, -4) + (sid ? '?entry=' + target.entry : '');
  return sid ? collection + '/entries/' + target.entry : collection + suffix;
}

export function bookmarks(db: Pool, origin: string, media: boolean, status = '302'): RequestHandler {
  if (status !== '302' && status !== '301') throw Error('Invalid LEGACY_REDIRECT_STATUS');
  return async (req, res, next) => {
    const match = prefix.exec(req.path);
    if (!match || !['GET', 'HEAD'].includes(req.method)) return next();
    const page = req.path.slice(match[0].length);
    const raw = req.url.slice(req.path.length);
    const params = new URLSearchParams(raw);
    const [ui] = params.getAll('ui');
    const mapped = ui && positive(ui) && params.getAll('ui').length === 1 &&
      (await db.query('SELECT locale FROM legacy_ui WHERE ui=$1', [ui])).rows[0]?.locale;
    const locale = locales.find(tag => tag === mapped) ?? 'en';
    const destination = !/%(?![0-9a-f]{2})/i.test(raw) && !params.toString().includes('%EF%BF%BD') &&
      await resolve(db, page, params, origin, locale, media);
    res.set('Referrer-Policy', 'no-referrer');
    if (status === '302' || !destination) res.set('Cache-Control', 'no-store');
    if (destination) return res.redirect(Number(status), destination);
    const context = uiContext(locale);
    res.status(404).send(templates.render('error.njk', {
      ...context, origin, message: context.t.missingBookmark, signIn: origin + '/auth/sign-in',
    }));
  };
}
