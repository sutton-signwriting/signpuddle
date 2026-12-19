import * as oidc from 'openid-client';
import { covers, siteGrants } from './policy.js';
import { isUuid } from './collections.js';

const errors = {
  401: 'invalid_credentials', 403: 'forbidden', 404: 'account_not_found',
  422: 'invalid_request', 429: 'rate_limited', 503: 'unavailable',
};

export class LookupFailure extends Error {
  constructor(readonly status: keyof typeof errors, readonly retry?: string) { super(); }
}

function validHandle(value: string) {
  return /^[a-z0-9][a-z0-9_-]{2,31}$/i.test(value) &&
    !/^(admin|login|logout|api|oauth|oidc|account|directory|map|support|healthz)$/i.test(value);
}

function fields(value: unknown, keys: string[]): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && Object.keys(value).length === keys.length &&
    keys.every(key => Object.hasOwn(value, key));
}

export function eligibleName(value: unknown): value is string {
  // Login allows standalone @mentions but excludes embedded addresses.
  const address = /(?:[^\s()<>[\]:;@\\,"]|"[^"]*")@(?:[a-zA-Z0-9]|\[|[^\p{ASCII}\s])/u;
  return typeof value === 'string' && !!value && [...value].length <= 80 &&
    !/[\0\uD800-\uDFFF]/u.test(value) && !address.test(value);
}

function matchesFor(data: unknown, issuer: string, query: string) {
  if (!fields(data, ['matches', 'refine']) || typeof data.refine !== 'boolean' ||
      !Array.isArray(data.matches) || data.matches.length > 10 || (data.refine && data.matches.length !== 10)) {
    throw Error('Invalid search results');
  }
  const subjects = new Set<string>();
  const handles = new Set<string>();
  const handle = query.replace(/^@/, '').toLowerCase();
  const matches = data.matches.map((match: unknown) => {
    if (!fields(match, ['iss', 'sub', 'display_name', 'username'])) throw Error('Invalid account');
    const { sub, display_name, username } = match;
    if (match.iss !== issuer || typeof sub !== 'string' || !isUuid(sub) || sub !== sub.toLowerCase() || subjects.has(sub) ||
        (username !== null && (typeof username !== 'string' || !validHandle(username) || username !== username.toLowerCase() || handles.has(username))) ||
        (display_name !== null && !eligibleName(display_name)) ||
        (username !== handle && (query.startsWith('@') || display_name?.toLowerCase().toUpperCase() !== handle.toUpperCase()))) {
      throw Error('Invalid account');
    }
    subjects.add(sub);
    if (username) handles.add(username);
    return { sub, display_name, username };
  });
  return { matches, refine: data.refine };
}

export function partnerLookup(issuer: string, site: string, clientId: string, secret: string, transport?: oidc.CustomFetch) {
  const headers = new Headers({ 'Content-Type': 'application/json' });
  oidc.ClientSecretBasic(secret)({ issuer }, { client_id: clientId }, new URLSearchParams(), headers);
  return (token: string) => {
    async function request(operation: 'search' | 'site-grants', body: object): Promise<unknown> {
      const url = issuer + '/api/v1/partner/accounts/' + operation;
      const options = {
        method: 'POST', redirect: 'manual' as const, signal: AbortSignal.timeout(5000),
        headers: Object.fromEntries(headers), body: JSON.stringify({ actor_access_token: token, ...body }),
      };
      const response = await (transport ?? fetch)(url, options);
      if (response.headers.get('cache-control') !== 'no-store' ||
          response.headers.get('content-type')?.split(';')[0] !== 'application/json') throw Error('Lookup unavailable');
      const data: unknown = await response.json();
      if (response.status === 200) return data;
      const status = response.status as keyof typeof errors;
      if (!errors[status] || !fields(data, ['error']) || data.error !== errors[status]) throw new LookupFailure(503);
      if (status === 429) {
        const retry = response.headers.get('retry-after');
        if (!retry || !/^[1-9]\d*$/.test(retry) || !Number.isSafeInteger(Number(retry))) throw new LookupFailure(503);
        throw new LookupFailure(status, retry);
      }
      throw new LookupFailure(status);
    }
    return {
      async search(query: string) {
        if (!eligibleName(query) || (query.startsWith('@') && !validHandle(query.slice(1)))) throw new LookupFailure(422);
        return matchesFor(await request('search', { query }), issuer, query);
      },
      async inspect(sub: string, place: { country: string; region: string | null }) {
        const { country, region } = place;
        const data = await request('site-grants', { iss: issuer, sub, country, region: region ?? undefined });
        if (!fields(data, ['iss', 'sub', 'site_grants']) || data.iss !== issuer || data.sub !== sub ||
            !Array.isArray(data.site_grants)) throw Error('Invalid target');
        const grants = siteGrants(data.site_grants, site);
        if (grants.length !== data.site_grants.length || grants.some(grant => !covers([grant], grant.role, place) ||
            Object.keys(grant).some(key => !['site', 'scope', 'country', 'region', 'role'].includes(key)))) {
          throw Error('Invalid Site Grants');
        }
        return grants;
      },
    };
  };
}

export type PartnerLookup = ReturnType<ReturnType<typeof partnerLookup>>;
