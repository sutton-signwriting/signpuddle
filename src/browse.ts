import { accountForms, changeSaved } from './saved.js';
import { changeVisit, readVisit } from './visit.js';
import { legacyLocale } from './bookmarks.js';
import { attachments, mediaNotice } from './media.js';
import { columnControls, columnOptions, fitsImage, styleOptions } from './display.js';
import { AdminError } from './administration.js';
import { searchSnapshot } from './search-db.js';
import { translation, TranslationCorrection } from './translation.js';
import { searchSigns, BroadSearch } from './sign-search.js';
import { rateLimit } from 'express-rate-limit';
import { searchWords } from './word-search.js';
import { levels } from './policy.js';
import {
  tools, toolPage, toolLink, signText, browseLanguage, browsePage, supportedLocale, localized, switchLocale,
  layouts, splitContext, splitPath, missingPageQuery, signInLink, searchPage, searchForm, newEntryForm, pageContext,
} from './browse-paths.js';
import { prepareReader, showDeleted, showReassigned, type Challenge } from './auth.js';
import { AuthorizationRequired, SessionEnded, type SessionStore } from './session-store.js';
import { render, renderDisplay, renderEntryImage } from './render.js';
import { displayTerms, entryWriting, findEntry, notation, preview } from './entries.js';
import { personalSelections, isUuid, fields, termLanguage, sorts, collectionInfo, findCollection, listCollections } from './collections.js';
import { Router, urlencoded, type RequestHandler } from 'express';
import type { Pool } from 'pg';
import nunjucks from 'nunjucks';
import { languages, locales, messages, timestampFor, uiContext } from './catalogs/v1/index.js';

const templates = nunjucks.configure('views', { autoescape: true, throwOnUndefined: true });

function place(country: string, locale: string) {
  const flag = Array.from(country, letter => String.fromCodePoint(127397 + letter.charCodeAt(0))).join('');
  return flag + ' ' + new Intl.DisplayNames(locale, { type: 'region' }).of(country);
}

async function entryPage(
  entry: NonNullable<Awaited<ReturnType<typeof findEntry>>>,
  result: ReturnType<typeof notation>['result'],
  context: object,
) {
  const image = result && !result.invalid ? await render(result.field, result.fsw, 'svg') : null;
  return templates.render('entry.njk', { ...context, entry, result, image: image?.toString('base64') });
}

export function browse(db: Pool, sessions?: SessionStore, challenge?: Challenge, media = false, registration?: { origin: string; isNexus?: boolean }) {
  const origin = registration?.origin;
  const routes = Router();
  async function downloads(cid?: string) {
    if (!media || !cid) return;
    return (await db.query('SELECT * FROM public_exports WHERE id=$1', [cid])).rows[0];
  }
  const toolPath = '/:locale/collections/:cid/tools/:tool';
  const entryPath = '/collections/:cid/entries/:eid';
  const show: RequestHandler = async (req, res, next) => {
    const prefix = supportedLocale(req.params.locale);
    if (req.params.locale && !prefix) return next();
    res.set('Cache-Control', 'private, no-store');
    res.set('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    const cid = req.params.cid as string | undefined;
    const eid = req.params.eid as string | undefined;
    const browse = browsePage({ cid, eid, params: req.query });
    const { filters, page, invalid } = browse;
    const directoryReturn = (locale: typeof locales[number]) => !cid && localized(locale, browse.path());
    function unavailable(context: ReturnType<typeof uiContext>) {
      const recovery = !/[<>]/.test(filters.language ?? '') && directoryReturn(context.locale);
      const switches = recovery && locales.map(tag => ({ tag, name: languages[tag], href: directoryReturn(tag) }));
      res.status(503).send(templates.render('error.njk', {
        ...context, message: context.t.unavailable, recovery, recoveryLabel: context.t.tryAgain, switches,
      }));
    }
    const ui = req.query.ui;
    let mapped;
    const accepted = req.acceptsLanguages(...locales);
    const fallback = locales.find(tag => tag === accepted) ?? 'en';
    let principal;
    let canCreate = false;
    try {
      if (!prefix) mapped = await legacyLocale(db, ui);
      const continued = (!cid || !!eid) && req.method === 'GET' && req.query.continued === '1';
      if (!res.locals.throttled || !prefix) {
        principal = await sessions?.use(req, continued || res.locals.throttled ? 'background' : undefined);
      }
      if (!cid && prefix && sessions && principal?.id) {
        try {
          canCreate = await sessions.canCreateAndRecover(principal);
        } catch (error) {
          if (error instanceof AuthorizationRequired && challenge && !continued && !invalid) {
            res.locals.locale = prefix;
            return challenge(res, localized(prefix, browse.path()), 'continue', principal.sessionId);
          }
          // Keep browsing during an issuer outage, but recheck local access
          // in case logout or expiry won while we were waiting for Login.
          principal = await sessions.use(req, 'background');
        }
      }
    } catch {
      return unavailable(uiContext(prefix ?? mapped ?? fallback));
    }
    const uiLocale = prefix ?? mapped ?? principal?.locale ?? fallback;
    const context = {
      ...pageContext(uiLocale, !!principal?.id), searchForm, newEntryForm, tools, toolLink,
      canContinue: principal && !principal.id,
    };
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
    let search = res.locals.search && cid ? searchPage(cid, transfer ? { type: 'sign' } : req.query, locale) : null;
    if (transfer && search) {
      search.q = transfer.value;
      if (transfer.invalid) search.invalid = true;
    }
    const root = localized(locale, browse.root);
    function modeLink(type: 'word' | 'sign' | 'symbol' | 'query') {
      const { layout, spoken, topic, sort, list } = browse;
      const params = { type: type === 'word' ? undefined : type, layout, spoken, topic, sort, list };
      if (type === 'word' && !list) return searchForm(root);
      return searchPage(cid!, params, locale).path();
    }
    function searchError(message: string) {
      res.status(422).send(templates.render('search.njk', {
        ...context, modeLink, root, search, message, layout: browse.layout, spoken: browse.spoken,
        topic: browse.topic, sort: browse.sort, list: browse.list,
      }));
    }
    const { switch: languageSwitch, ...options } = req.query;
    let split = cid && eid && options.from !== undefined ? splitContext(cid, eid, options) : undefined;
    if (search?.invalid || invalid || (eid && req.query.from !== undefined && !split)) {
      const hints = { word: t.invalidWord, symbol: t.invalidSymbol, query: t.invalidQuery, sign: t.invalidSearch };
      const message = !search ? t.invalid : search.frequency.invalid ? t.invalidFrequency : hints[search.type];
      if (search) return searchError(message);
      const recovery = cid && !eid && !req.params.tool
        ? localized(locale, browse.path()) : directoryReturn(locale);
      res.status(422).send(templates.render('error.njk', {
        ...context, message, recovery, recoveryLabel: t.reviewFilters,
      }));
      return;
    }
    const pageTool = toolPage(root, req.params.tool, req.query.entry);
    if (req.params.tool && !pageTool) return next();
    const translating = pageTool?.tool.kind === 'translation';
    const entryUrl = (id: string, collection = cid) => collection && context.links.entry(collection, id);
    const list = pageTool ? undefined : split?.list ?? browse.list;
    const actor = principal?.id ? principal : undefined;
    // A visit continues to use the public view, including after authentication.
    const reader = list === 'visit' ? undefined : actor?.id;
    const hiddenSelection = () => res.status(404).send(templates.render('error.njk', { ...context, message: t.noEntry }));
    let visit, entryList;
    try {
      visit = cid && !pageTool && (!actor || list === 'visit') ? await readVisit(db, res) : undefined;
      if (list === 'mine' && actor) entryList = { owner: actor.id };
      else if (list === 'saved' && actor) entryList = { principal: actor.id };
      else if (list && list !== 'mine') entryList = { entries: visit?.entries ?? [] };

      const previous = split?.returnSelected ?? search?.frequency.returnSelected;
      const selected = split ? eid : browse.selection;
      if (cid && list && (previous || selected)) {
        const ids = [selected, previous].filter((id): id is string => !!id);
        const current = entryList && isUuid(cid) &&
          await personalSelections(db, cid, reader, entryList, split?.topic ?? browse.topic, ids);
        if (!current || (selected && !current.has(selected.toLowerCase()))) {
          return hiddenSelection();
        }
        if (previous && !current.has(previous)) {
          delete options.returnSelected;
          delete options.returnHit;
          if (eid) split = splitContext(cid, eid, options);
          else search = searchPage(cid, options, locale);
        }
      }
    } catch {
      return unavailable(context);
    }
    // A scan or waiting for another request may outlive the session or its Collection Grant.
    async function stillReadable() {
      if (!list || !cid) return true;
      if (actor) {
        const current = await sessions?.use(req, 'poll');
        if (current?.id !== actor.id || current.sessionId !== actor.sessionId) return false;
      }
      return !!await collectionInfo(db, cid, reader);
    }
    const destination = search?.path() ?? pageTool?.path ?? localized(locale, split?.path ?? browse.path());
    const switchTo = cid && locales.find(tag => tag === languageSwitch);
    if (!prefix || switchTo) {
      const path = pageTool?.switchPath ?? destination;
      res.vary('Accept-Language').redirect(switchTo ? switchLocale({ locale, path }, switchTo) : destination);
      return;
    }
    const offerSignIn = sessions && !principal?.id;
    const signInFor = (path: string) => offerSignIn ? signInLink(path) : null;
    const signIn = signInFor(destination);
    if (list === 'mine' && !actor) {
      return res.status(422).send(templates.render('error.njk', { ...context, signIn, message: t.mineLogin }));
    }
    const switches = (path = destination) => locales.map(tag => ({
      tag, name: languages[tag],
      href: switchLocale({ locale, path }, tag) + (split?.hit ? '#' + split.hit : ''),
    }));
    function resultFilters(detail?: { tags: Set<string>; preferred?: string }) {
      const names = new Intl.DisplayNames(locale, { type: 'language' });
      const { tags = new Set<string>(), preferred } = detail ?? {};
      const params = { spoken: browse.spoken, layout: browse.layout, sort: browse.sort };
      const criteria = { ...params, ...search?.criteria };
      function filterLink(list: typeof browse.list, topic?: string) {
        const options = { ...criteria, list, topic };
        return search ? searchPage(cid!, options, locale).path()
          : localized(locale, browsePage({ cid, params: options }).path());
      }
      const termPath = search && !list ? filterLink(undefined, browse.topic) : destination;
      const termFields = new URLSearchParams(termPath.split('?')[1]);
      termFields.delete('spoken');
      return {
        ...params, termFields: Object.fromEntries(termFields), preferred, topic: browse.topic, sorts, clearTopic: browse.topic && filterLink(browse.list),
        list: browse.list, allLink: filterLink(undefined, browse.topic),
        savedLink: filterLink(actor ? 'saved' : 'visit', browse.topic), mineLink: filterLink('mine', browse.topic),
        visitLink: filterLink('visit', browse.topic),
        unavailableLanguage: preferred && !tags.has(preferred) ? names.of(preferred) : null,
        languages: Array.from(tags, tag => ({ tag, label: names.of(tag) })),
      };
    }
    const reading = (rows: { id: string }[], results = search) => {
      const current = rows.find(row => row.id === browse.selection);
      const preview = browse.layout === 'reader' ? current ?? rows[0] : undefined;
      function resultLink(layout: typeof layouts[number], selected?: string) {
        const path = results ? results.path(page, selected, layout) : localized(locale, browse.path(page, selected, layout));
        const anchor = selected === browse.selection && results?.hit || 'card';
        return path + (selected ? layout === 'reader' ? '#preview' : '#' + anchor + '-' + selected : '#results');
      }
      return {
        preview, layout: browse.layout, selection: browse.selection,
        layouts: layouts.map(name => ({ name, href: resultLink(name, browse.selection ?? preview?.id) })),
        select: (id: string) => resultLink(browse.layout, id),
        openEntry: (id: string, hit?: string) => splitPath(context.links.entry(cid!, id), results?.path() ?? destination, hit)
          + (hit ? '#' + hit : ''),
      };
    };
    const missing = (message = t.missing) => {
      // Keep validated options in relative links without echoing the resource path.
      const query = missingPageQuery(destination, pageTool);
      const switches = locales.map(tag => {
        query.set('switch', tag);
        return { tag, name: languages[tag], href: '?' + query };
      });
      return res.status(404).send(templates.render('error.njk', { ...context, message, switches }));
    };
    let result;
    let collectionDownloads;
    let bookmark;
    try {
      if (cid && pageTool) {
        const { tool, entryParam } = pageTool;
        const item = await collectionInfo(db, cid, principal?.id);
        const source = item && typeof entryParam === 'string' ? await entryWriting(db, cid, entryParam, principal?.id) : undefined;
        if (entryParam !== undefined && !source) {
          return missing(t.noEntry);
        }
        if (tool.kind === 'display') res.set('Cache-Control', 'private, no-store');
        if (!item) return missing(tool.kind === 'display' ? t.noEntry : t.missing);
        if (tool.kind === 'display') {
          const field = tool.field;
          const columns = field === 'signtext';
          if (source && !source[field]) {
            return missing(t.noEntry);
          }
          const body = req.method === 'POST' ? req.body ?? {} : {};
          const value = source?.[field] ?? (typeof body.value === 'string' ? body.value : '');
          const { options, fields } = columns ? columnOptions(body) : styleOptions(body);
          const action = body.action ?? 'preview';
          const submitted = !!source || req.method === 'POST';
          const actions = columns ? ['preview', 'print'] : ['preview', 'svg', 'png', 'print'];
          const invalid = !options || !actions.includes(action) ||
            (submitted && (preview({ field, value, encoding: 'FSW' }).invalid ||
              ('scale' in options && !fitsImage(value, options))));
          const output = submitted && !invalid ? await renderDisplay(value, options, action) : null;
          if (output?.download) {
            res.set('Content-Security-Policy', "default-src 'none'; sandbox");
            res.set('X-Content-Type-Options', 'nosniff');
            return res.attachment('sign.' + action).send(output.download);
          }
          const correction = columns ? t.invalidColumns : t.invalidDisplay;
          const error = invalid ? correction : submitted && !output ? t.noImage : null;
          return res.status(invalid ? 422 : error ? 503 : 200).send(templates.render('display.njk', {
            ...context, root, item, entryUrl, destination, tool: tool.name, field, value, source, options: fields, error, columnControls,
            actions: error && actions.includes(action) ? [action, ...actions.filter(a => a !== action)] : actions,
            printing: !error && action === 'print',
            pages: output?.pages, overflow: output?.overflow,
            signIn, switches: switches(),
          }));
        }
        let input = req.body;
        if (translating) {
          const body = req.method === 'POST' ? req.body : undefined;
          if (body && !['review', 'signtext'].includes(body.action)) throw new AdminError(422);
          const actor = principal?.id;
          const state = await searchSnapshot(db, client => translation(client, item.id, tool.name, body, actor));
          if (!('passage' in state)) {
            res.send(templates.render('translate.njk', {
              ...context, ...state, item, root, entryUrl, destination, signIn, switches: switches(),
              csrf: sessions?.csrfToken(req), canWrite: actor && item.level >= levels.add,
            }));
            return;
          }
          input = { encoding: 'FSW', value: state.passage };
        }
        const editor = tool.kind === 'translation' ? signText : tool;
        const editorPath = toolLink(root, editor, entryParam).path;
        const field = editor.field;
        const result = req.method === 'POST' ? preview({ ...input, field }) : null;
        const status = result?.invalid ? 422 : 200;
        const image = result && !result.invalid ? await render(field, result.fsw, 'svg') : null;
        res.status(status).send(templates.render('tool.njk', {
          ...context, downloads: field === 'sign' && await downloads(item.id), entryUrl, item, root, destination: editorPath,
          field, source, result, image: image?.toString('base64'),
          signIn: signInFor(editorPath), switches: switches(editorPath),
        }));
        return;
      }
      const forms = (path: string, rows: { id: string }[]) =>
        actor ? accountForms(db, req, actor, path, rows, !eid && browse.list === 'saved') : visit?.forms(path);
      if (cid && search) {
        const query = { ...search, entryList };
        const result = query.type === 'word'
          ? await searchWords(db, cid, query, page, locale, reader)
          : await searchSigns(db, cid, query, page, locale, reader);
        if (!result) return missing();
        if (result.selected_page && result.selected_page !== page) {
          if (!await stillReadable()) return hiddenSelection();
          return res.redirect(search.path(result.selected_page, browse.selection));
        }
        const selected = result.items?.find(row => row.id === browse.selection);
        if (browse.selection && !selected) return missing(t.noEntry);
        if (search.hit && (!selected ||
          !selected.positions?.some(pos => pos.field + '-' + pos.position === search.hit))) return missing(t.noEntry);
        const filters = resultFilters(result);
        // Alphabetical order depends on the effective term language, even when it came from the UI.
        const links = search.sort !== 'featured' && !search.spoken
          ? searchPage(cid, { ...options, spoken: filters.preferred ?? locale }, locale) : search;
        const preferred = filters.preferred;
        const languageName = preferred && new Intl.DisplayNames(locale, { type: 'language' }).of(preferred);
        const cards = result.items?.map(row => {
          const terms = row.terms.map(term => ({ term }));
          if (!preferred) return { ...row, terms };
          const translation = row.translation;
          if (!translation) return { ...row, terms, fallback: languageName };
          const matches = terms.filter(item => item.term !== translation);
          return { ...row, terms: [{ term: translation, tag: preferred }, ...matches] };
        });
        bookmark = cards?.length ? await forms(links.path(), cards) : undefined;
        if (!await stillReadable()) return hiddenSelection();
        res.send(templates.render('search.njk', {
          ...reading(cards ?? [], links), cards, ...filters, bookmark,
          ...context, modeLink, search: links, result, root, entryUrl, signIn: signInFor(links.path()), switches: switches(links.path()),
          firstPage: links.path(1),
          previous: page > 1 && result.total ? links.path(page - 1) : null,
          next: result.hasNext ? links.path(page + 1) : null,
        }));
        return;
      }
      if (cid && eid) {
        const entry = await findEntry(db, cid, eid, reader);
        if (!entry) return missing(t.noEntry);
        const bookmark = await forms(destination, [entry]);
        const loginFocus = registration?.isNexus && prepareReader(res, destination, !!offerSignIn);
        const { drafts, result: previewResult } = notation(entry, req.method === 'POST' ? req.body ?? {} : undefined);
        const html = await entryPage(entry, previewResult, {
          csrf: sessions?.csrfToken(req), media: media && await attachments(db, cid, eid, principal?.id),
          ...displayTerms(entry.terms, locale), ...context, timestamp: timestampFor(locale), drafts, cid, levels, signIn, root, entryUrl, bookmark, loginFocus,
          signInToSave: registration?.isNexus && offerSignIn && signInLink(destination, 'save'),
          mediaNotice: media && principal?.id && req.method === 'GET' && mediaNotice(res, principal.sessionId, eid, entry.revision),
          reassigned: principal?.id && entry.level >= levels.manage && showReassigned(res, principal.sessionId, eid),
          destination: entryUrl(eid), switches: switches(),
          back: split && localized(locale, split.back) + '#' + (split.hit ?? 'card') + '-' + entry.id, hit: split?.hit,
        });
        if (!await stillReadable()) return hiddenSelection();
        res.status(previewResult?.invalid ? 422 : 200).send(html);
        return;
      }
      result = cid ? await findCollection(db, cid, { ...browse, entryList }, locale, reader) : await listCollections(db, filters, page, principal?.id);
      if (cid && !result.items.length) return missing();
      if (browse.selection && !('total' in result)) {
        const current = result.items[0].selected_page;
        if (!current) return missing(t.noEntry);
        if (current !== page) {
          if (!await stillReadable()) return hiddenSelection();
          return res.redirect(localized(locale, browse.path(current, browse.selection)));
        }
      }
      if (!('total' in result) && result.items[0].entries.length) bookmark = await forms(destination, result.items[0].entries);
      collectionDownloads = cid && await downloads(result.items[0]?.id);
      if (!await stillReadable()) return hiddenSelection();
    } catch (error) {
      if (translating && error instanceof AdminError) {
        if (error.status === 404) return missing();
        if (error instanceof TranslationCorrection) {
          return res.status(error.status).send(templates.render('translate.njk', {
            ...context, ...error.state, root, destination, signIn, switches: switches(),
            error: t[error.messageKey], retained: error.retained,
          }));
        }
        res.status(error.status).send(templates.render('error.njk', { ...context, message: t.invalidTranslation }));
        return;
      }
      if (search && (error instanceof BroadSearch || error instanceof Error && 'code' in error && error.code === '57014')) {
        return searchError(search.type === 'word' ? t.broadSearch : t.broadPattern);
      }
      return unavailable(context);
    }
    const detail = 'total' in result ? undefined : result.items[0];
    const names = new Intl.DisplayNames(locale, { type: 'language' });
    const preferred = detail?.preferred;
    const cards = detail?.entries.map(row => {
      const terms = row.terms.map(({ term, language }) => ({ term, tag: termLanguage(language) }));
      return { ...row, terms, fallback: preferred && terms[0]?.tag !== preferred ? names.of(preferred) : null };
    });
    const items = result.items.map(item => ({
      ...item, place: place(item.country, locale),
      url: localized(locale, browsePage({ cid: item.id }).path()),
      countryUrl: localized(locale, browsePage({ params: { country: item.country } }).path()),
    }));
    const listing = 'total' in result ? result : null;
    // Imported metadata may contain a backslash, which cannot travel in a Localized Destination.
    if (listing) listing.language = listing.language.filter(value => browseLanguage.test(value));
    const controls = !listing ? [] : fields.map(field => ({
      field, selected: filters[field],
      options: field === 'region' ? listing.region : listing[field].map(value => ({
        value, label: field === 'country' ? place(value, locale)
          : field === 'kind' ? t[value as keyof typeof t] : value,
      })),
    }));
    res.send(templates.render('browse.njk', {
      deleted: detail && detail.level >= levels.manage && principal?.id && req.method === 'GET' &&
        showDeleted(res, principal.sessionId, detail.id),
      bookmark, modeLink, search: cid && searchPage(cid, {}),
      ...context,
      signIn, switches: switches(),
      choices: detail?.choices.map(choice => ({
        ...choice, href: localized(locale, browsePage({ cid: choice.id, params: { spoken: browse.spoken } }).path()),
      })),
      ...reading(cards ?? []), cards, ...resultFilters(detail), page,
      entryUrl, items, cid, canCreate, levels, controls, timestamp: timestampFor(locale), downloads: collectionDownloads, media, total: listing?.total,
      firstPage: (listing?.total && !items.length) || (detail?.entry_count && !cards?.length) ? localized(locale, browse.path(1)) : null,
      previous: page > 1 && (cards ?? items).length ? localized(locale, browse.path(page - 1)) : null,
      next: result.hasNext ? localized(locale, browse.path(page + 1)) : null,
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
  routes.post(['/:locale' + entryPath + '/bookmark', '/:locale' + entryPath + '/save'], throttle(), (req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    res.set('Content-Security-Policy', "default-src 'self'; base-uri 'none'; frame-ancestors 'none'");
    parse(req, res, error => {
      if (error) res.locals.formError = error.status === 413 ? 413 : 422;
      next();
    });
  }, async (req, res) => {
    const locale = supportedLocale(req.params.locale) ?? 'en';
    const context = uiContext(locale);
    const { t } = context;
    function failed(status: number, message: string) {
      res.status(status).send(templates.render('error.njk', {
        ...context, message, recovery: status === 503 && './', recoveryLabel: t.tryAgain,
      }));
    }
    const account = req.path.endsWith('/save');
    const expired = account ? t.accountSaveExpired : t.visitExpired;
    if (res.locals.throttled) return failed(429, t.tooManyRequests);
    if (res.locals.formError) return failed(res.locals.formError, res.locals.formError === 413 ? t.formTooLarge : expired);
    if (req.get('origin') !== (origin ?? req.protocol + '://' + req.get('host'))) return failed(403, expired);
    const { cid, eid } = req.params;
    if (typeof cid !== 'string' || typeof eid !== 'string') return failed(404, t.noEntry);
    try {
      const actor = await sessions?.use(req, 'background');
      if (account !== !!actor?.id) return failed(403, expired);
      const result = actor?.id && sessions
        ? await changeSaved(sessions, actor, req, cid, eid)
        : await changeVisit(db, req, cid, eid);
      if (typeof result === 'number') {
        return failed(result, result === 404 ? t.noEntry : result === 409 ? t.visitFull : expired);
      }
      res.redirect(303, result.path);
    } catch (error) {
      if (error instanceof AdminError && error.status === 404) return failed(404, t.noEntry);
      if (error instanceof SessionEnded || error instanceof AuthorizationRequired) return failed(403, expired);
      return failed(503, t.unavailable);
    }
  });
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
  // Two 4096-unit drafts can each need nine URL-encoded bytes per UTF-16 unit.
  const parseNotation = urlencoded({ extended: false, limit: '80kb' });
  const parsePreview: RequestHandler = (req, res, next) => {
    const parseForm = req.params.eid ? parseNotation : parse;
    parseForm(req, res, error => {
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
    const language = supportedLocale(locale);
    if (!language) return res.sendStatus(404);
    const t = messages[language];
    if (typeof cid !== 'string' || typeof eid !== 'string' ||
        (field !== 'sign' && field !== 'signtext') || (format !== 'svg' && format !== 'png')) {
      return res.status(404).type('text').send(t.noEntry);
    }
    const image = await renderEntryImage(field, format, async () => {
      const principal = await sessions?.use(req, 'background');
      return (await entryWriting(db, cid, eid, principal?.id))?.[field];
    });
    if (image === undefined) return res.status(404).type('text').send(t.noEntry);
    if (!image) return res.status(503).type('text').send(t.noImage);
    if (!image.bytes) return res.status(503).type('text').send([t.noImage, t[field], image.value].join('\n'));
    res.type(format).send(image.bytes);
  });
  routes.use(localizedMissingPage);
  return routes;
}

export const localizedMissingPage: RequestHandler = (req, res, next) => {
  if (!['GET', 'HEAD'].includes(req.method)) return next();
  const locale = supportedLocale(/^\/([^/]+)\/.+/.exec(req.path)?.[1]);
  if (!locale) return next();
  const context = uiContext(locale);
  res.set('Cache-Control', 'no-store');
  res.set('Content-Security-Policy', "default-src 'self'; base-uri 'none'; frame-ancestors 'none'");
  res.status(404).send(templates.render('error.njk', { ...context, message: context.t.missingPage }));
};
