import type { PoolClient } from 'pg';
import { AdminError, type CollectionPolicySnapshot, loadPolicy, requireLevel } from './administration.js';
import type { Target } from './drafts.js';
import { covers, levels } from './policy.js';
import type { Actor, Authority, SessionStore } from './session-store.js';

type Context = { db: PoolClient; item: CollectionPolicySnapshot; authority: Authority };

type Access =
  | { target: Target; role: 'manage'; previous: CollectionPolicySnapshot; revision?: never }
  | { target: Target; role: 'add' | 'edit'; previous?: CollectionPolicySnapshot; revision?: never }
  | { target?: never; role: 'manage' | 'admin' | 'recover'; previous: CollectionPolicySnapshot | undefined; revision: string };

// Preparation may lock and verify rows. Leave mutations and withdrawal to commit.
type DirectWrite<T> = Access & { prepare?: never; commit(ctx: Context): Promise<T> };
type PreparedWrite<T, Prepared> = Access & {
  prepare(ctx: Context): Promise<Prepared>;
  commit(ctx: Context & { prepared: Prepared }): Promise<T>;
};

export function checkPolicyDrift(previous: CollectionPolicySnapshot, item: CollectionPolicySnapshot, revision?: string) {
  if ((revision !== undefined && String(item.policy_revision) !== revision) ||
      item.policy_revision !== previous.policy_revision || item.require_site_grant !== previous.require_site_grant ||
      item.country !== previous.country || item.region !== previous.region) throw new AdminError(409);
}

export async function lockCollection(db: PoolClient, actor: string, cid: string, role: Access['role'], eid?: string | null) {
  const locked = await db.query('SELECT id FROM collections WHERE id=$1 FOR UPDATE', [cid]);
  if (!locked.rowCount) throw new AdminError(404);
  // Reload grants in a new statement after waiting behind another administrator.
  const item = await loadPolicy(db, cid, actor);
  if (!item) throw new AdminError(404);
  if (role !== 'recover') {
    // A viewer can distinguish an absent Entry from a forbidden change.
    if (eid && item.level >= levels.view) {
      const found = await db.query('SELECT FROM active_entries WHERE collection_id=$1 AND id=$2', [cid, eid]);
      if (!found.rowCount) throw new AdminError(404);
    }
    requireLevel(item, levels[role]);
  }
  return item;
}

// An ordinary preflight supplies expectations only. Finish its transaction
// before contacting Login, and lock and authorize again on the final write.
export function preflightCollection<T>(sessions: SessionStore, actor: Actor, target: Target,
  role: 'add' | 'edit' | 'manage', prepare: (db: PoolClient, target: Target) => Promise<T>) {
  return sessions.write(actor, 'ordinary', async db => {
    if (target.owner !== actor.id) throw new AdminError(403);
    const item = await lockCollection(db, actor.id, target.cid, role, target.eid);
    return { item, prepared: await prepare(db, target) };
  });
}

export function writeCollection<T>(sessions: SessionStore, actor: Actor, write: DirectWrite<T>): Promise<T>;
export function writeCollection<T, P>(sessions: SessionStore, actor: Actor, write: PreparedWrite<T, P>): Promise<T>;
export function writeCollection<T, P>(sessions: SessionStore, actor: Actor, write: DirectWrite<T> | PreparedWrite<T, P>) {
  const { target, previous, revision, role } = write;
  const check = role === 'add' || role === 'edit'
    ? previous?.require_site_grant ? 'site' : 'ordinary'
    : 'privileged';
  return sessions.write(actor, check, async (db, authority, recheck) => {
    // Even an absent recovery target goes through the fresh session check.
    if (role === 'recover' && !authority.canCreateAndRecover) throw new AdminError(404);
    if (target && target.owner !== actor.id) throw new AdminError(403);
    const cid = target?.cid ?? previous?.id;
    if (!cid) throw new AdminError(404);
    const item = await lockCollection(db, actor.id, cid, role, target?.eid);
    if (previous) {
      if (previous.id !== item.id) throw new AdminError(409);
      checkPolicyDrift(previous, item, revision);
      if (role !== 'recover' && item.require_site_grant && !covers(authority.grants, role, item)) throw new AdminError(403);
    }
    const ctx = { db, item, authority };
    if (!write.prepare) {
      await recheck();
      return write.commit(ctx);
    }
    const prepared = await write.prepare(ctx);
    await recheck();
    return write.commit({ ...ctx, prepared });
  });
}
