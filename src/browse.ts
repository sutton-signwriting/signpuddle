import { attachments } from './media.js';
import { columnOptions, fitsImage, styleOptions } from './display.js';
import { AdminError } from './administration.js';
import { searchSnapshot } from './search-db.js';
import { passage, translation } from './translation.js';
import { searchSigns, BroadSearch } from './sign-search.js';
import { rateLimit } from 'express-rate-limit';
import { searchWords } from './word-search.js';
import { levels } from './policy.js';
import { displayTools, isDisplayTool, isEntryTool, isTool, isTranslationTool, parseBrowseQuery, browseQuery, searchQuery } from './browse-paths.js';
import type { Challenge } from './auth.js';
import { AuthorizationRequired, type SessionStore } from './session-store.js';
import { render, renderDisplay } from './render.js';
import { findEntry, preview } from './entries.js';
import { fields, findCollection, isUuid, listCollections } from './collections.js';
import { Router, urlencoded, type RequestHandler } from 'express';
import type { Pool } from 'pg';
import nunjucks from 'nunjucks';
import { languages, locales, messages, uiContext } from './catalogs/v1/index.js';

const templates = nunjucks.configure('views', { autoescape: true, throwOnUndefined: true });

function place(country: string, locale: string) {
  const flag = Array.from(country, letter => String.fromCodePoint(127397 + letter.charCodeAt(0))).join('');
  return flag + ' ' + new Intl.DisplayNames(locale, { type: 'region' }).of(country);
}

async function entryPage(
  entry: Awaited<ReturnType<typeof findEntry>>,
  result: ReturnType<typeof preview> | null,
  context: object,
) {
  const image = result && !result.invalid ? await render(result.field, result.fsw, 'svg') : null;
  return templates.render('entry.njk', { ...context, displayTools, entry, result, image: image?.toString('base64') });
}

export function browse(db: Pool, sessions?: SessionStore, challenge?: Challenge, media = false) {
  const routes = Router();
  async function downloads(cid?: string) {
    if (!media || !cid) return;
    return (await db.query('SELECT * FROM public_exports WHERE id=$1', [cid])).rows[0];
  }
  const toolPath = '/:locale/collections/:cid/tools/:tool';
  const entryPath = '/collections/:cid/entries/:eid';
  const show: RequestHandler = async (req, res, next) => {
    const prefix = locales.find(tag => tag.toLowerCase() === String(req.params.locale).toLowerCase());
    if (req.params.locale && !prefix) return next();
    res.set('Cache-Control', sessions ? 'private, no-store' : 'no-store');
    res.set('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    const cid = req.params.cid as string | undefined;
    const eid = req.params.eid as string | undefined;
    const { filters, page, invalid } = parseBrowseQuery(cid ? { page: eid ? undefined : req.query.page } : req.query);
    const query = (n: number) => browseQuery(filters, n);
    const ui = req.query.ui;
    let mapped;
    const accepted = req.acceptsLanguages(...locales);
    const fallback = locales.find(tag => tag === accepted) ?? 'en';
    let principal;
    let canCreate = false;
    try {
      if (!prefix && typeof ui === 'string' && /^[1-9]\d{0,9}$/.test(ui) && Number(ui) <= 2147483647) {
        const { rows: [match] } = await db.query('SELECT locale FROM legacy_ui WHERE ui=$1', [ui]);
        mapped = locales.find(locale => locale === match?.locale);
      }
      const continued = !cid && req.query.continued === '1';
      if (!res.locals.throttled || !prefix) {
        principal = await sessions?.use(req, continued || res.locals.throttled ? 'background' : undefined);
      }
      if (!cid && prefix && sessions && principal?.id) {
        try {
          canCreate = await sessions.canCreateAndRecover(principal);
        } catch (error) {
          if (error instanceof AuthorizationRequired && challenge && !continued && !invalid) {
            res.locals.locale = prefix;
            return challenge(res, '/' + prefix + '/' + query(page), 'continue', principal.sessionId);
          }
          // Keep browsing during an issuer outage, but recheck local access
          // in case logout or expiry won while we were waiting for Login.
          principal = await sessions.use(req, 'background');
        }
      }
    } catch {
      const context = uiContext(prefix ?? mapped ?? fallback);
      res.status(503).send(templates.render('error.njk', { ...context, message: context.t.unavailable }));
      return;
    }
    const context = { signedIn: !!principal?.id, canContinue: principal && !principal.id, ...uiContext(prefix ?? mapped ?? principal?.locale ?? fallback) };
    const { locale, t } = context;
    if (res.locals.throttled) {
      res.status(429).send(templates.render('error.njk', { ...context, message: t.tooManyRequests }));
      return;
    }
    if (res.locals.tooLarge) {
      res.status(413).send(templates.render('error.njk', { ...context, message: t.tooLarge }));
      return;
    }
    const transfer = res.locals.search && req.method === 'POST'
      ? preview({ field: 'sign', encoding: 'FSW', value: req.body?.value }) : null;
    const search = res.locals.search ? searchQuery(transfer ? { type: 'sign' } : req.query) : null;
    if (transfer && search) {
      if (transfer.invalid) search.invalid = true;
      else search.q = transfer.fsw;
    }
    if (search?.invalid || invalid) {
      const message = !search ? t.invalid : search.frequency.invalid ? t.invalidFrequency
        : search.type === 'word' ? t.invalidWord : t.invalidSearch;
      res.status(422).send(templates.render('error.njk', { ...context, message }));
      return;
    }
    const collection = cid ? 'collections/' + (isUuid(cid) ? cid : 'missing') : '';
    const tool = req.params.tool;
    const translating = isTranslationTool(tool);
    if (tool && !isTool(tool)) return next();
    const entryQuery = isEntryTool(tool) && typeof req.query.entry === 'string' && isUuid(req.query.entry)
      ? '?entry=' + req.query.entry : '';
    const destination = collection + (tool ? '/tools/' + tool + entryQuery : search ? '/search' + search.query(page) : eid ? '/entries/' + (isUuid(eid) ? eid : 'missing') : query(page));
    const root = '/' + locale + '/' + collection;
    const switchTo = cid && locales.find(tag => tag === req.query.switch);
    if (!prefix || switchTo) {
      res.vary('Accept-Language').redirect('/' + (switchTo || locale) + '/' + destination);
      return;
    }
    const signIn = sessions && !principal?.id ? '/auth/sign-in?returnTo=' + encodeURIComponent('/' + locale + '/' + destination) : null;
    const switches = (missing: boolean) => locales.map(tag => ({
      tag, name: languages[tag],
      // Relative links keep hidden and absent responses byte-identical.
      href: missing ? '?switch=' + tag : '/' + tag + '/' + destination,
    }));
    let result;
    try {
      if (cid && tool) {
        const [item] = (await findCollection(db, cid, 1, principal?.id)).items;
        const entryId = isEntryTool(tool) ? req.query.entry : undefined;
        const source = item && typeof entryId === 'string' ? await findEntry(db, cid, entryId, principal?.id) : undefined;
        if (entryId !== undefined && !source) {
          return res.status(404).send(templates.render('error.njk', { ...context, message: t.noEntry }));
        }
        if (isDisplayTool(tool)) {
          const columns = tool === displayTools.signtext;
          const field = columns ? 'signtext' : 'sign';
          res.set('Cache-Control', 'private, no-store');
          if (!item || (source && !source[field])) {
            return res.status(404).send(templates.render('error.njk', { ...context, message: t.noEntry }));
          }
          const body = req.method === 'POST' ? req.body ?? {} : {};
          const value = source?.[field] ?? (typeof body.value === 'string' ? body.value : '');
          const parseOptions = columns ? columnOptions : styleOptions;
          const options = parseOptions(body);
          const action = body.action ?? 'preview';
          const submitted = !!source || req.method === 'POST';
          const invalid = !options || !(columns ? ['preview', 'print'] : ['preview', 'print', 'svg', 'png']).includes(action) ||
            (submitted && (preview({ field, value, encoding: 'FSW' }).invalid ||
              ('scale' in options && !fitsImage(value, options))));
          const output = submitted && !invalid ? await renderDisplay(value, options, action) : null;
          if (output?.download) {
            res.set('Content-Security-Policy', "default-src 'none'; sandbox");
            res.set('X-Content-Type-Options', 'nosniff');
            return res.attachment('sign.' + action).send(output.download);
          }
          const error = invalid ? t.invalidDisplay : submitted && !output ? t.noImage : null;
          return res.status(invalid ? 422 : error ? 503 : 200).send(templates.render('display.njk', {
            ...context, root, item, tool, field, value, source, options: options ?? parseOptions({}), error,
            printing: !error && action === 'print',
            pages: output?.pages, overflow: output?.overflow,
            signIn, switches: switches(false),
          }));
        }
        let input = req.body;
        if (item && translating) {
          const body = req.method === 'POST' ? req.body : undefined;
          const actor = principal?.id;
          const state = await searchSnapshot(db, client => translation(client, item.id, tool, body, actor));
          if (body?.action !== 'signtext') {
            res.send(templates.render('translate.njk', {
              ...context, ...state, item, root, signIn, switches: switches(false),
              csrf: sessions?.csrfToken(req), canWrite: actor && item.level >= levels.add,
            }));
            return;
          }
          input = { encoding: 'FSW', value: passage(state) };
        }
        const field = tool === 'signmaker' ? 'sign' : 'signtext';
        const result = item && req.method === 'POST' ? preview({ ...input, field }) : null;
        const status = !item ? 404 : result?.invalid ? 422 : 200;
        const image = result && !result.invalid ? await render(field, result.fsw, 'svg') : null;
        res.status(status).send(templates.render('tool.njk', {
          ...context, downloads: field === 'sign' && await downloads(item?.id), displayTools, item, root, destination: translating ? collection + '/tools/signtext' : destination,
          field, source, result, image: image?.toString('base64'),
          signIn: item && signIn, switches: switches(!item),
        }));
        return;
      }
      if (cid && search) {
        const result = search.type === 'word'
          ? await searchWords(db, cid, search, page, principal?.id)
          : await searchSigns(db, cid, search, page, principal?.id);
        res.status(result ? 200 : 404).send(templates.render('search.njk', {
          ...context, search, result, collection, root, signIn: result && signIn, switches: switches(!result),
          previous: page > 1 ? search.query(page - 1) : null,
          next: result?.hasNext ? search.query(page + 1) : null,
        }));
        return;
      }
      if (cid && eid) {
        const entry = await findEntry(db, cid, eid, principal?.id);
        const previewResult = entry && req.method === 'POST' ? preview(req.body) : null;
        res.status(!entry ? 404 : previewResult?.invalid ? 422 : 200).send(await entryPage(entry, previewResult, {
          csrf: sessions?.csrfToken(req), media: media && entry && await attachments(db, cid, eid, principal?.id),
          ...context, levels, signIn: entry && signIn, collection, root, destination, switches: switches(!entry),
        }));
        return;
      }
      result = cid ? await findCollection(db, cid, page, principal?.id) : await listCollections(db, filters, page, principal?.id);
    } catch (error) {
      if (translating && error instanceof AdminError) {
        const message = error.status === 404 ? t.missing : error.status === 409 ? t.conflict : t.invalidTranslation;
        res.status(error.status).send(templates.render('error.njk', { ...context, message }));
        return;
      }
      if (search && (error instanceof BroadSearch || error instanceof Error && 'code' in error && error.code === '57014')) {
        const message = search.type === 'word' ? t.broadSearch : t.broadPattern;
        res.status(422).send(templates.render('error.njk', { ...context, message }));
        return;
      }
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
      items, cid, missing, canCreate, levels, controls, downloads: cid && await downloads(items[0]?.id), media, total: listing?.total,
      previous: page > 1 ? '/' + locale + '/' + collection + query(page - 1) : null,
      next: result.hasNext ? '/' + locale + '/' + collection + query(page + 1) : null,
    }));
  };
  const throttle = () => rateLimit({
    limit: 90, windowMs: 60_000,
    handler: (_req, res, next) => {
      res.locals.throttled = true;
      next();
    },
  });
  const markSearch: RequestHandler = (_req, res, next) => {
    res.locals.search = true;
    next();
  };
  routes.get(['/collections/:cid/search', '/:locale/collections/:cid/search'], throttle(), markSearch, show);
  routes.get(['/', '/collections/:cid', '/:locale/', '/:locale/collections/:cid', entryPath, '/:locale' + entryPath], show);
  const parse = urlencoded({ extended: false, limit: '32kb' });
  // Pure conversion reads no Collection or session state. A late Accept
  // can still reach the original writer's single-use recovery binding.
  routes.post('/validate-fsw', rateLimit({ limit: 120, windowMs: 60_000 }), (req, res) => {
    res.set('Cache-Control', 'no-store');
    parse(req, res, error => {
      if (error) return res.status(error.status === 413 ? 413 : 422).json({ fsw: null });
      const result = preview(req.body);
      if (result.invalid) return res.status(422).json({ fsw: null });
      res.json({ fsw: result.fsw });
    });
  });
  const parsePreview: RequestHandler = (req, res, next) => {
    parse(req, res, error => {
      if (error?.status !== 413) return next(error);
      res.locals.tooLarge = true;
      next();
    });
  };
  const previews = throttle();
  routes.get(toolPath, previews, show);
  routes.post('/:locale/collections/:cid/search', previews, markSearch, parsePreview, show);
  routes.post([toolPath, '/:locale' + entryPath + '/preview'], previews, parsePreview, show);
  routes.get('/:locale' + entryPath + '/:field.:format', async (req, res) => {
    res.set('Cache-Control', sessions ? 'private, no-store' : 'no-store');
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
    const principal = await sessions?.use(req, 'background');
    const value = (await findEntry(db, cid, eid, principal?.id))?.[field];
    if (!value) return res.status(404).type('text').send(t.noEntry);
    const bytes = await render(field, value, format);
    if (!bytes) return res.status(503).type('text').send([t.noImage, t[field], value].join('\n'));
    res.type(format).send(bytes);
  });
  return routes;
}
