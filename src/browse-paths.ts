import { frequencyParams, frequencyQuery } from './frequency.js';
import { signParams, signQuery } from './sign-search.js';
import { caseFold } from 'unicode-case-folding';
import { fields, isUuid, type Filters } from './collections.js';
import { locales } from './catalogs/v1/index.js';

export function parseBrowseQuery(params: Record<string, unknown>) {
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

export function browseQuery(filters: Filters, page: number) {
  const params = new URLSearchParams(filters);
  if (page > 1) params.set('page', String(page));
  return params.size ? '?' + params : '';
}

const modes = ['exact', 'prefix', 'contains'] as const;
export type WordSearch = { key: string; mode: typeof modes[number] };

export function searchQuery(params: Record<string, unknown>) {
  const search = originalSearch(params);
  const frequency = frequencyQuery(params, search.query, search.submitted);
  return { ...search, frequency, query: frequency.query, invalid: search.invalid || frequency.invalid };
}

function originalSearch(params: Record<string, unknown>) {
  if (params.type !== undefined) return signQuery(params);
  const q = typeof params.q === 'string' && params.q.length <= 256 ? params.q : '';
  const key = caseFold(q.normalize('NFC').replace(/^[\s\u0085]+|[\s\u0085]+$/gu, ''));
  const mode = modes.find(value => value === params.mode) ?? 'exact';
  const invalid = (params.mode !== undefined && params.mode !== mode)
    || (params.q !== undefined ? !key || q.includes('\0') : params.page !== undefined || params.mode !== undefined);
  function query(page: number) {
    if (!q) return '';
    const values = new URLSearchParams({ q, mode });
    if (page > 1) values.set('page', String(page));
    return '?' + values;
  }
  return { type: 'word' as const, submitted: !!key, q, key, mode, modes, invalid, query };
}

export function isTranslationTool(tool: unknown): tool is 'translate' | 'fingerspell' {
  return tool === 'translate' || tool === 'fingerspell';
}

export const displayTools = { sign: 'customize', signtext: 'columnmaker' } as const;

export function isDisplayTool(tool: unknown) {
  return tool === displayTools.sign || tool === displayTools.signtext;
}

export function isEntryTool(tool: unknown) {
  return isDisplayTool(tool) || tool === 'signmaker' || tool === 'signtext';
}

export function isTool(tool: unknown) {
  return isEntryTool(tool) || isTranslationTool(tool);
}

export function destination(value: unknown) {
  if (typeof value !== 'string' || value.length > 2560 || /[\\#\s]/.test(value)) return;
  const [path, query] = value.split('?');
  const locale = locales.find(tag => path.startsWith('/' + tag + '/'));
  const route = locale ? path.slice(locale.length + 1) : path;
  if (locale) {
    const tool = /^\/collections\/([^/]+)\/tools\/([^/]+)$/.exec(route);
    if (tool && isUuid(tool[1]) && isTool(tool[2])) {
      if (query === undefined) return { locale, path };
      const entry = /^\?entry=([^?]+)$/.exec(value.slice(path.length));
      if (isEntryTool(tool[2]) && entry && isUuid(entry[1])) return { locale, path: value };
      return;
    }
    if (query === undefined) {
      const imports = /^\/collections\/([^/]+)\/imports(?:\/([^/]+))?$/.exec(route);
      if (imports && isUuid(imports[1]) && (!imports[2] || isUuid(imports[2]))) return { locale, path };
      const editor = /^\/collections\/([^/]+)\/entries\/(?:new|([^/]+)\/(?:edit|delete))$/.exec(route);
      if (route === '/drafts' || (editor && isUuid(editor[1]) && (!editor[2] || isUuid(editor[2])))) return { locale, path };
    }
  }
  const search = /^\/collections\/([^/]+)\/search$/.exec(route);
  // Percent encoding can expand a 256-unit search term to 2304 bytes.
  if (search ? !isUuid(search[1]) : value.length > 2048) return;
  if (!search && route !== '/') {
    const match = /^\/collections\/([^/]+)(?:\/entries\/([^/]+))?$/.exec(route);
    if (!match || !isUuid(match[1]) || (match[2] && !isUuid(match[2]))) return;
  }
  const params = new URLSearchParams(query);
  const allowed = new Set<string>(search ? [...signParams, ...frequencyParams, 'page'] : [...fields, 'page']);
  for (const key of params.keys()) {
    if (!allowed.has(key) || params.getAll(key).length !== 1) return;
  }
  const { filters, page, invalid } = parseBrowseQuery(Object.fromEntries(params));
  if (invalid) return;
  if (search) {
    const parsed = searchQuery(Object.fromEntries(params));
    if (parsed.invalid) return;
    return { locale, path: path + parsed.query(page) };
  }
  return { locale, path: path + browseQuery(filters, page) };
}
