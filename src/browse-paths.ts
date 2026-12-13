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

export function destination(value: unknown) {
  if (typeof value !== 'string' || value.length > 2048 || /[\\#\s]/.test(value)) return;
  const [path, query] = value.split('?');
  const locale = locales.find(tag => path.startsWith('/' + tag + '/'));
  const route = locale ? path.slice(locale.length + 1) : path;
  if (locale && query === undefined) {
    const editor = /^\/collections\/([^/]+)\/entries\/(?:new|([^/]+)\/(?:edit|delete))$/.exec(route);
    if (route === '/drafts' || (editor && isUuid(editor[1]) && (!editor[2] || isUuid(editor[2])))) return { locale, path };
  }
  if (route !== '/') {
    const match = /^\/collections\/([^/]+)(?:\/entries\/([^/]+))?$/.exec(route);
    if (!match || !isUuid(match[1]) || (match[2] && !isUuid(match[2]))) return;
  }
  const params = new URLSearchParams(query);
  const allowed = new Set<string>([...fields, 'page']);
  for (const key of params.keys()) {
    if (!allowed.has(key) || params.getAll(key).length !== 1) return;
  }
  const { filters, page, invalid } = parseBrowseQuery(Object.fromEntries(params));
  if (invalid) return;
  return { locale, path: path + browseQuery(filters, page) };
}
