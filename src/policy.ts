import { readFileSync } from 'node:fs';

const countries = new Set<string>(JSON.parse(readFileSync('vendor/iso-codes/iso_3166-1.json', 'utf8'))
  ['3166-1'].map((row: { alpha_2: string }) => row.alpha_2));
const regions = new Set<string>(JSON.parse(readFileSync('vendor/iso-codes/iso_3166-2.json', 'utf8'))
  ['3166-2'].map((row: { code: string }) => row.code));

export function validPlace(country: string, region: string | null) {
  return countries.has(country) && (region === null || (region.startsWith(country + '-') && regions.has(region)));
}

export const levels = { view: 1, add: 2, edit: 3, manage: 4, admin: 5 } as const;
type Role = keyof typeof levels;
export const roles = Object.keys(levels) as Role[];
type Geography = { country: string; region: string | null };
type Grant = { site: string; role: Role } & (
  { scope: 'global' } | { scope: 'country'; country: string } | { scope: 'region'; country: string; region: string }
);

function validGrant(value: unknown): value is Grant {
  if (!value || typeof value !== 'object') return false;
  const { site, role, scope, country, region } = value as Record<string, unknown>;
  if (typeof site !== 'string' || !site || site.trim() !== site || !roles.some(name => name === role)) return false;
  if (scope === 'global') return country === undefined && region === undefined;
  if (typeof country !== 'string') return false;
  if (scope === 'country') return region === undefined && validPlace(country, null);
  return scope === 'region' && typeof region === 'string' && validPlace(country, region);
}

export function siteGrants(value: unknown, site: string): Grant[] {
  if (!Array.isArray(value) || !value.every(validGrant)) throw Error('Invalid Site Grants');
  return value.filter(grant => grant.site === '*' || grant.site === site);
}

// Omit the resource only for global actions. Site roles are never cumulative.
export function covers(grants: Grant[], role: Role, stored?: Geography) {
  return grants.some(grant => grant.role === role && (grant.scope === 'global' ||
    (grant.country === stored?.country && (grant.scope === 'country' || grant.region === stored.region))));
}
