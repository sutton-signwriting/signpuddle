import { transaction } from './transaction.js';
import { createHash } from 'node:crypto';
import { parseCookie } from 'cookie';
import type { Request } from 'express';
import type { Pool, PoolClient } from 'pg';
import type { siteGrants } from './policy.js';
import type { Locale } from './catalogs/v1/index.js';
import { defaultLimits, rememberedLimits, recentAge } from './login.js';

export const sessionName = '__Host-signpuddle';
export const digest = (value: string) => createHash('sha256').update(value).digest();

export function handle(req: Request) {
  const value = parseCookie(req.headers.cookie ?? '')[sessionName];
  return value && /^[\w-]{43}$/.test(value) ? value : undefined;
}

export function interactive(req: Request) {
  const destination = req.get('sec-fetch-dest');
  if (req.method === 'HEAD' || (destination && destination !== 'document')) return false;
  return !['purpose', 'sec-purpose', 'x-moz'].some(header => req.get(header)?.includes('prefetch'));
}

export const seconds = (date: Date) => Math.floor(date.getTime() / 1000);

export function deadline(row: { signed_in_at: Date; last_activity: Date; remembered?: boolean }) {
  const limits = row.remembered ? rememberedLimits : defaultLimits;
  return Math.min(seconds(row.signed_in_at) + limits.absolute, seconds(row.last_activity) + limits.idle);
}

export function recent(time: Date | null, at: number) {
  return time !== null && seconds(time) <= at && at - seconds(time) <= recentAge;
}

export class SessionEnded extends Error {}
export class ConfirmationRequired extends Error {}
export class AuthorizationRequired extends Error {}
export type Activity = 'user' | 'background' | 'poll';
export const saveWindow = '5 minutes';
export type PendingSave = { entry: string; path: string; expires: Date };
export type SaveConfirmation = Pick<PendingSave, 'entry' | 'path'> & { confirmation: string; expired: boolean };
export type Actor = { sessionId: string; id: string; pendingSave?: SaveConfirmation };

type Session = { sessionId: string; subject?: string; localLogin?: string; locale: Locale; recent: boolean } &
  ((Actor & { authorizationRevision: number }) | { id: undefined });
export type WriteCheck = 'ordinary' | 'recent' | 'site' | 'privileged';

export function needsRecent(check: WriteCheck) {
  return check === 'recent' || check === 'privileged';
}

export type Authority = {
  lookup?: import('./partner-lookup.js').PartnerLookup;
  authorizationRevision: number;
  mode: 'oidc' | 'local';
  issuer: string;
  canCreateAndRecover: boolean;
  grants: ReturnType<typeof siteGrants>;
};
export type Change<T> = (
  db: PoolClient, authority: Authority, recheck: () => Promise<void>,
) => Promise<T>;

export abstract class SessionStore {
  constructor(protected db: Pool) {}

  abstract use(req: Request, activity?: Activity): Promise<Session | undefined>;
  abstract close(req: Request): Promise<void>;
  abstract canCreateAndRecover(actor: Actor): Promise<boolean>;
  // An upload may already have uncommitted private chunks. Lock only after
  // streaming, and bind their enqueue to the same ordinary write transaction.
  abstract write<T>(actor: Actor, check: 'ordinary', change: Change<T>, client: PoolClient): Promise<T>;
  abstract write<T>(actor: Actor, check: WriteCheck, change: Change<T>): Promise<T>;

  privileged<T>(actor: Actor, change: Change<T>) {
    return this.write(actor, 'privileged', change);
  }

  csrfToken(req: Request) {
    const value = handle(req);
    return value && digest('session:' + value).toString('base64url');
  }

  protected transaction<T>(operation: (db: PoolClient) => Promise<T>, client?: PoolClient) {
    if (client) return operation(client);
    return transaction(this.db, operation);
  }
}
