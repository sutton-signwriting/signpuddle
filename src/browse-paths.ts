import type { Intent } from './login.js';
import { frequencyParams, frequencyQuery } from './frequency.js';
import { signParams, signQuery } from './sign-search.js';
import { matchAnchor } from './signwriting.js';
import { wordQuery } from './word-search.js';
import { fields, isUuid, entryTopic, termLanguage, sorts, type Filters, type Sort } from './collections.js';
import { locales, uiContext, type Locale } from './catalogs/v1/index.js';

type Destination = { locale: Locale | undefined; path: string; entry?: { cid: string; eid: string; hit?: string } };

export function supportedLocale(value: unknown) {
  if (typeof value === 'string') return locales.find(tag => tag.toLowerCase() === value.toLowerCase());
}

export function localized(locale: Locale, route: string) {
  return '/' + locale + route;
}

export function switchLocale(target: Destination, locale: Locale) {
  if (target.path === sessionPath(target.locale)) return sessionPath(locale);
  const route = target.locale ? target.path.slice(target.locale.length + 1) : target.path;
  return localized(locale, route);
}

function destinationPath(target: Destination, fallback: Locale) {
  return target.locale ? target.path : switchLocale(target, fallback);
}

function anchored(path: string, hit?: string) {
  return hit ? path + '#' + hit : path;
}

export function resolveDestination(target: Destination, fallback: Locale) {
  return anchored(destinationPath(target, fallback), target.entry?.hit);
}

// A visit selection can still be read after sign-in, even with no account saves.
// Keep the visit's result options on Split without importing its list.
export function signedInDestination(target: Destination, fallback: Locale) {
  const path = destinationPath(target, fallback);
  const [base, query] = path.split('?');
  const options = new URLSearchParams(query);
  if (options.get('list') === 'saved') options.set('list', 'visit');
  if (options.get('list') !== 'visit') return anchored(path, target.entry?.hit);
  const results = base + '?' + options;
  const selected = options.get('selected');
  if (!selected) return anchored(results, target.entry?.hit);
  const cid = base.split('/')[3];
  const entry = protectedPages(target.locale ?? fallback).entry(cid, selected);
  const hit = options.get('hit') ?? undefined;
  return anchored(splitPath(entry, results, hit), hit);
}

function unsafeReturnValue(key: string, data: string) {
  // A tab can separate words in search text. Other controls never belong in returns.
  return /\p{Cc}/u.test(key === 'q' ? data.replaceAll('\t', '') : data);
}

export function signInLink(path: string): string;
export function signInLink(path: string, task: 'save'): string | undefined;
export function signInLink(path: string, task?: 'save') {
  const query = new URLSearchParams(path.split('?')[1]);
  for (const [key, data] of query) if (unsafeReturnValue(key, data)) return task ? undefined : '/auth/sign-in';
  return '/auth/sign-in?returnTo=' + encodeURIComponent(path) + (task ? '&task=' + task : '');
}

export const layouts = ['cards', 'reader', 'columns'] as const;
const readingKeys = ['spoken', 'selected', 'page', 'layout'];
const collectionKeys = [...readingKeys, 'topic', 'sort', 'list'];
const searchKeys = [...signParams, ...frequencyParams, ...collectionKeys, 'hit'];

function readingOptions(params: Record<string, unknown>) {
  const layout = layouts.find(name => name === params.layout) ?? 'cards';
  const spoken = termLanguage(params.spoken);
  const selection = typeof params.selected === 'string' && isUuid(params.selected)
    ? params.selected.toLowerCase() : undefined;
  const invalid = (params.layout !== undefined && params.layout !== layout)
    || (params.spoken !== undefined && !spoken) || (params.selected !== undefined && !selection);
  return { layout, spoken, selection, invalid };
}

function browseKeys(cid?: string, eid?: string) {
  return eid ? [] : cid ? collectionKeys : [...fields, 'page'];
}

function collectionFilters(params: Record<string, unknown>) {
  const topic = entryTopic(params.topic);
  const sort = sorts.find(option => option === params.sort) ?? 'featured';
  const list: ReadingOptions['list'] = params.list === 'saved' || params.list === 'visit' || params.list === 'mine' ? params.list : undefined;
  const invalid = (params.list !== undefined && !list) || (params.topic !== undefined && topic === undefined) ||
    (params.sort !== undefined && sort !== params.sort);
  return { topic: topic || undefined, sort, list, invalid };
}

type BrowseRequest = { cid?: string; eid?: string; params?: Record<string, unknown> };

export function browsePage({ cid, eid, params = {} }: BrowseRequest) {
  const selected = Object.fromEntries(browseKeys(cid, eid).map(key => [key, params[key]]));
  const state = parseBrowseQuery(selected);
  const { spoken, selection, layout, invalid } = readingOptions(selected);
  const { topic, sort, list, invalid: invalidFilters } = collectionFilters(selected);
  if (invalid || invalidFilters) state.invalid = true;
  const resource = (id: string) => isUuid(id) ? id : 'missing';
  const root = cid ? '/collections/' + resource(cid) : '/';
  function path(page = state.page, entry = page === state.page ? selection : undefined, view = layout) {
    if (eid) return root + '/entries/' + resource(eid);
    const values = readingParams(state.filters, { page, spoken, topic, sort, list, entry, layout: view });
    return values.size ? root + '?' + values : root;
  }
  return { ...state, spoken, topic, sort, list, selection, layout, root, path };
}

export const browseLanguage = /^[^\\\p{Cc}]{1,100}$/u;

function parseBrowseQuery(params: Record<string, unknown>) {
  const filters: Filters = {};
  const rules = {
    country: /^[A-Z]{2}$/,
    region: /^[A-Z]{2}-[A-Z0-9]{1,3}$/,
    language: browseLanguage,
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

type ReadingOptions = {
  page: number;
  spoken?: string;
  topic?: string;
  sort?: Sort;
  list?: 'saved' | 'visit' | 'mine';
  entry?: string;
  layout: typeof layouts[number];
  hit?: string;
};

function readingParams(criteria: Filters | URLSearchParams, { page, spoken, topic, sort, list, entry, layout, hit }: ReadingOptions) {
  const params = new URLSearchParams(criteria);
  if (spoken) params.set('spoken', spoken);
  if (topic) params.set('topic', topic);
  if (sort && sort !== 'featured') params.set('sort', sort);
  if (list) params.set('list', list);
  if (entry) params.set('selected', entry);
  if (page > 1) params.set('page', String(page));
  if (layout !== 'cards') params.set('layout', layout);
  if (hit) params.set('hit', hit);
  return params;
}

export function newEntryForm(root: string) {
  return root + '/entries/new';
}

export function memberPage(query: Record<string, unknown>) {
  const { page = '1', member } = query;
  const validPage = typeof page === 'string' && /^[1-9]\d{0,7}$/.test(page);
  const invalid = !validPage || Object.keys(query).some(key => key !== 'page' && key !== 'member') ||
    (member !== undefined && (typeof member !== 'string' || !isUuid(member)));
  const correction = typeof member === 'string' && /^[a-z0-9-]{1,36}$/i.test(member) ? member : '';
  return { page: validPage ? Number(page) : 1, member: !invalid && typeof member === 'string' ? member : undefined,
    invalid, correction };
}

export function protectedPages(locale: Locale) {
  const collection = (cid: string) => localized(locale, browsePage({ cid }).root);
  const entry = (cid: string, eid: string) => localized(locale, browsePage({ cid, eid }).path());
  return {
    collection, entry,
    session: sessionPath(locale),
    drafts: localized(locale, '/drafts'),
    newCollection: localized(locale, '/collections/new'),
    admin: (cid: string) => collection(cid) + '/admin',
    grantReview: (cid: string, review: string) => collection(cid) + '/admin/reviews/' + review,
    settingsReview: (cid: string, review: string) => collection(cid) + '/admin/settings/' + review,
    members(cid: string, page = 1, member?: string) {
      const params = new URLSearchParams();
      if (page > 1) params.set('page', String(page));
      if (member) params.set('member', member);
      return collection(cid) + '/admin/members' + (params.size ? '?' + params : '');
    },
    recover: (cid: string) => collection(cid) + '/recover',
    imports: (cid: string, job?: string) => collection(cid) + '/imports' + (job ? '/' + job : ''),
    newEntry: (cid: string) => newEntryForm(collection(cid)),
    edit: (cid: string, eid: string) => entry(cid, eid) + '/edit',
    reassign: (cid: string, eid?: string) => (eid ? entry(cid, eid) : collection(cid)) + '/reassign',
    delete: (cid: string, eid: string) => entry(cid, eid) + '/delete',
    media(cid: string, eid: string) {
      const upload = entry(cid, eid) + '/media';
      function file(mid: string) {
        const url = upload + '/' + mid;
        return { url, replace: url + '/replace', remove: url + '/delete' };
      }
      return { upload, file };
    },
  };
}

export function pageContext(locale: Locale, signedIn: boolean) {
  return { ...uiContext(locale), signedIn, links: protectedPages(locale), home: localized(locale, '/') };
}

function protectedReturn(locale: Locale, path: string, intent: Intent) {
  const pages = protectedPages(locale);
  if (path === pages.drafts) return intent !== 'step-up';
  if (path === pages.newCollection) return intent !== 'sign-in';
  // Compare the entire path to the generated page, including its prefix and IDs.
  const [, , , cid, , id, review] = path.split('/');
  if (!isUuid(cid)) return false;
  if (isUuid(review) && (path === pages.grantReview(cid, review) || path === pages.settingsReview(cid, review))) return intent !== 'sign-in';
  if (path === pages.admin(cid) || path === pages.recover(cid)) return intent !== 'sign-in';
  if (path === pages.reassign(cid)) return true;
  if (path === pages.newEntry(cid) || path === pages.imports(cid)) return intent !== 'step-up';
  if (!isUuid(id)) return false;
  if (path === pages.reassign(cid, id)) return true;
  if (path === pages.edit(cid, id)) return intent !== 'step-up';
  return (intent !== 'sign-in' && path === pages.entry(cid, id)) || path === pages.delete(cid, id) || path === pages.imports(cid, id);
}

export function searchForm(root: string, type: 'word' | 'sign' | 'symbol' | 'query' = 'word') {
  return root + '/search' + (type === 'word' ? '' : '?type=' + type);
}

export function searchPage(cid: string, params: Record<string, unknown>, locale?: Locale) {
  const { root } = browsePage({ cid });
  const base = searchForm(locale ? localized(locale, root) : root);
  const search = searchQuery(params, base);
  return { ...search, path: search.query };
}

export function searchQuery(params: Record<string, unknown>, base = '') {
  const search = params.type === undefined ? wordQuery(params) : signQuery(params);
  const allowed = search.type === 'word' ? ['q', 'mode'] : search.allowed;
  const unexpected = signParams.some(key => params[key] !== undefined && !allowed.includes(key));
  const paging = parseBrowseQuery({ page: params.page });
  const state = frequencyQuery(params, search.submitted);
  const reading = readingOptions(params);
  const { topic, sort, list, invalid: invalidFilters } = collectionFilters(params);
  const unsupportedFilters = search.type === 'word' && !search.submitted && !list &&
    (!!reading.spoken || params.topic !== undefined || params.sort !== undefined);
  const hit = matchAnchor(params.hit);
  const origin = readingOptions({ selected: params.returnSelected });
  const originHit = matchAnchor(params.returnHit);
  if (origin.invalid || (params.returnHit !== undefined && (!originHit || !origin.selection || search.type === 'word'))) {
    state.invalid = true;
  }
  const invalidHit = params.hit !== undefined && (!hit || !reading.selection || (search.type === 'word' && !state.focus));
  const invalidSelection = !!reading.selection && (!search.submitted || (!!state.level && !state.focus));
  const invalid = invalidFilters || unsupportedFilters || reading.invalid || invalidSelection || invalidHit
    || unexpected || paging.invalid || search.invalid || state.invalid;
  const { level, focus, returnPage } = state;
  const returnSelected = level ? origin.selection : reading.selection;
  const returnHit = level ? originHit : hit;
  // Switching the form back to exact can still submit checked structural options.
  const ignored = search.type === 'sign' && search.mode === 'exact' ? search.flags : [];
  const criteria = new URLSearchParams();
  if (!invalid) {
    for (const key of allowed) {
      if (!ignored.includes(key) && typeof params[key] === 'string') criteria.set(key, params[key]);
    }
    if (search.type === 'word' && search.submitted) criteria.set('mode', search.mode);
  }
  type LinkOptions = Partial<Pick<ReadingOptions, 'layout' | 'entry' | 'hit'>> & { view?: typeof level; selection?: string };
  function link(page: number, options: LinkOptions) {
    if (invalid) return base;
    const { view, selection, layout = reading.layout, entry, hit } = options;
    const values = readingParams(criteria, { page, layout, entry, topic, sort, list, spoken: reading.spoken, hit });
    if (view) {
      values.set('frequency', view);
      values.set('returnPage', String(level ? returnPage : paging.page));
      if (returnSelected) values.set('returnSelected', returnSelected);
      if (returnHit) values.set('returnHit', returnHit);
      if (selection) values.set('focus', selection);
    }
    return values.size ? base + '?' + values : base;
  }
  const selection = (part: string, key: string) => part + '.' + key;
  const select = (part: string, key: string) => link(1, { view: level, selection: selection(part, key) });
  const clear = level && link(1, { view: level });
  const crumbs = focus?.path.map((step, index) => ({
    ...step, href: select(focus.part, step.key),
    remove: index ? select(focus.part, focus.path[index - 1].key) : clear,
  })) ?? [];
  const frequency = {
    ...state, select, crumbs, returnSelected: origin.selection, returnHit: originHit,
    back: link(returnPage, { entry: returnSelected, hit: returnHit })
      + (!invalid && returnSelected ? '#' + (returnHit ?? 'card') + '-' + returnSelected : ''),
    group: link(1, { view: 'group' }), base: link(1, { view: 'base' }), symbol: link(1, { view: 'symbol' }),
    clear,
  };
  const query = (page = paging.page, entry = page === paging.page ? reading.selection : undefined, layout = reading.layout) =>
    link(page, {
      view: level, selection: focus && selection(focus.part, focus.key), layout, entry,
      hit: entry === reading.selection ? hit : undefined,
    });
  return { ...search, ...reading, criteria: Object.fromEntries(criteria), topic, sort, list, frequency, query, hit, invalid, ignored };
}

export const signText = { name: 'signtext', title: 'SignText', kind: 'editor', field: 'signtext' } as const;

export const tools = [
  { name: 'signmaker', title: 'SignMaker', kind: 'editor', field: 'sign' },
  signText,
  { name: 'translate', kind: 'translation' },
  { name: 'fingerspell', kind: 'translation' },
  { name: 'columnmaker', kind: 'display', field: 'signtext' },
  { name: 'customize', kind: 'display', field: 'sign' },
] as const;

export function toolFor(name: unknown) {
  return tools.find(tool => tool.name === name);
}

export function toolPage(root: string, name: unknown, entry?: unknown) {
  const tool = toolFor(name);
  return tool && toolLink(root, tool, entry);
}

export function toolLink(root: string, tool: typeof tools[number], entry?: unknown) {
  const entryParam = tool.kind === 'translation' ? undefined : entry;
  const base = root + '/tools/' + tool.name;
  const entryQuery = typeof entryParam === 'string' && isUuid(entryParam) ? '?entry=' + entryParam : '';
  const missingEntryQuery = entryParam === undefined ? '' : '?entry=missing';
  return {
    tool, entryParam, path: base + entryQuery, switchPath: base + (entryQuery || missingEntryQuery),
    missingEntryQuery,
  };
}

export function missingPageQuery(path: string, tool?: ReturnType<typeof toolPage>) {
  const query = new URLSearchParams(tool?.missingEntryQuery || destination(path)?.path.split('?')[1]);
  query.delete('selected');
  query.delete('returnSelected');
  query.delete('returnHit');
  if (!query.has('from')) query.delete('hit');
  return /[<>]/.test(query.get('q') ?? '') ? new URLSearchParams() : query;
}

// A Split Entry carries flat result options. Its own path supplies both IDs.
export function splitContext(cid: string, eid: string, params: Record<string, unknown>) {
  const { from, ...options } = params;
  if (from !== 'search' && from !== 'browse') return;
  const keys = from === 'search' ? searchKeys : collectionKeys;
  if (Object.keys(options).some(key => key === 'selected' || !keys.includes(key))) return;
  const selected = { ...options, selected: eid };
  const results = from === 'search' ? searchPage(cid, selected) : browsePage({ cid, params: selected });
  if (results.invalid || ('ignored' in results && results.ignored.some(key => key in options))) return;
  const hit = 'hit' in results ? results.hit : undefined;
  const back = results.path();
  return { back, hit, results, path: splitPath(browsePage({ cid, eid }).path(), back, hit) };
}

export function withoutFrequencyOrigin(path: string) {
  const [base, query] = path.split('?');
  const params = new URLSearchParams(query);
  params.delete('returnSelected');
  params.delete('returnHit');
  return base + '?' + params;
}

// Removing a Saved Entry also invalidates its selection and any matching position.
function afterRemoval(path: string, eid: string, scope: 'visit' | 'account') {
  const [base, query] = path.split('?');
  const params = new URLSearchParams(query);
  const list = params.get('list');
  if (list !== 'saved' && !(scope === 'visit' && list === 'visit')) return;
  const from = params.get('from');
  params.delete('from');
  if (from) params.delete('hit');
  for (const [selection, hit] of [['selected', 'hit'], ['returnSelected', 'returnHit']]) {
    if (params.get(selection) === eid) {
      params.delete(selection);
      params.delete(hit);
    }
  }
  const results = from ? base.split('/entries/')[0] + (from === 'search' ? '/search' : '') : base;
  return results + '?' + params;
}

export function bookmarkDestination(path: string, eid: string, remove: boolean, preview: boolean, scope: 'visit' | 'account') {
  const removed = remove && afterRemoval(path, eid, scope);
  if (removed) return removed + '#' + scope + '-removed';
  return path + (preview ? '#preview' : '#bookmark-' + eid);
}

export function splitPath(entry: string, results: string, hit?: string) {
  const [path, query] = results.split('?');
  const values = new URLSearchParams({ from: path.endsWith('/search') ? 'search' : 'browse' });
  for (const [key, value] of new URLSearchParams(query)) {
    if (key !== 'selected' && key !== 'hit') values.set(key, value);
  }
  if (hit) values.set('hit', hit);
  return entry + '?' + values;
}

export function sessionPath(locale?: Locale) {
  return locale ? '/auth/session?locale=' + locale : '/auth/session';
}

export function destination(value: unknown, intent: Intent | 'bookmark' = 'sign-in'): Destination | undefined {
  if (value === undefined) value = intent === 'sign-in' ? '/' : '/auth/session';
  if (intent === 'continue' || intent === 'step-up') {
    const locale = locales.find(tag => value === sessionPath(tag));
    if (value === sessionPath(locale)) return { locale, path: value };
  }
  if (typeof value !== 'string' || value.length > 4608 || /[\\#\s\p{Cc}]/u.test(value)) return;
  const [rawPath, query, extra] = value.split('?');
  if (extra !== undefined || (query !== undefined && query.split('&').some(pair => !/^[^=]+=[^=]*$/.test(pair)))) return;
  const locale = supportedLocale(/^\/([^/]+)\//.exec(rawPath)?.[1]);
  const route = locale ? rawPath.slice(locale.length + 1) : rawPath;
  const path = locale ? localized(locale, route) : route;
  if (intent !== 'bookmark' && locale && query === undefined && protectedReturn(locale, path, intent)) return { locale, path };
  if (intent === 'step-up' || (intent === 'continue' && (!locale || route !== '/'))) return;
  if (intent !== 'bookmark' && locale) {
    const tool = /^\/collections\/([^/]+)\/tools\/([^/]+)$/.exec(route);
    if (tool && isUuid(tool[1])) {
      const root = localized(locale, browsePage({ cid: tool[1] }).root);
      const page = toolPage(root, tool[2], new URLSearchParams(query).get('entry'));
      if (!page || page.path !== path + (query === undefined ? '' : '?' + query)) return;
      return { locale, path: page.path };
    }
  }
  const search = /^\/collections\/([^/]+)\/search$/.exec(route);
  // Percent encoding can expand a 256-unit search term to 2304 bytes.
  if (search && !isUuid(search[1])) return;
  const detail = /^\/collections\/([^/]+)(?:\/entries\/([^/]+))?$/.exec(route);
  const cid = detail?.[1];
  const eid = detail?.[2];
  if (!search && route !== '/' && (!cid || !isUuid(cid) || (eid && !isUuid(eid)))) return;

  if (!search && !eid && value.length > 2048) return;
  const allowed = new Set<string>(search ? searchKeys : eid ? ['from', ...searchKeys, ...collectionKeys]
    : browseKeys(cid, eid));
  // Only unprefixed apex bookmarks can select a legacy UI. Validate the raw
  // query here before the bookmark resolver maps that number to a locale.
  if (intent === 'bookmark' && !locale) allowed.add('ui');
  // URLSearchParams silently replaces malformed UTF-8 and accepts stray percent signs.
  if (query) {
    try { decodeURIComponent(query); } catch { return; }
  }
  const params = new URLSearchParams(query);
  for (const [key, data] of params) {
    if (!allowed.delete(key) || unsafeReturnValue(key, data)) return;
  }
  params.delete('ui');
  const values = Object.fromEntries(params);
  if (cid && eid) {
    const entry = { cid, eid };
    if (!params.size) return { locale, path, entry };
    const split = splitContext(cid, eid, values);
    if (!split) return;
    return { locale, entry: { ...entry, hit: split.hit }, path: locale ? localized(locale, split.path) : split.path };
  }
  if (search) {
    const parsed = searchPage(search[1], values, locale);
    if (parsed.invalid || parsed.ignored.some(key => params.has(key))) return;
    return { locale, path: parsed.path() };
  }
  const browse = browsePage({ cid, eid, params: values });
  if (browse.invalid) return;
  const target = { locale: undefined, path: browse.path() };
  return locale ? { locale, path: switchLocale(target, locale) } : target;
}
