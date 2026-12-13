import type { PoolClient } from 'pg';
import { AdminError, type CollectionPolicySnapshot, loadPolicy, requireLevel } from './administration.js';
import { covers, levels } from './policy.js';
import type { Actor, Authority, SessionStore } from './session-store.js';

type Context = { db: PoolClient; item: CollectionPolicySnapshot; authority: Authority };

type CollectionWrite<T, Prepared> = {
  previous: CollectionPolicySnapshot | undefined;
  revision: string;
  role: 'manage' | 'admin' | 'recover';
  // Preparation may lock and verify rows. Leave mutations and withdrawal to commit.
  prepare?(ctx: Context): Promise<Prepared>;
  commit(ctx: Context & { prepared: Prepared | undefined }): Promise<T>;
};

export function checkPolicyDrift(previous: CollectionPolicySnapshot, item: CollectionPolicySnapshot, revision?: string) {
  if ((revision !== undefined && String(item.policy_revision) !== revision) ||
      item.policy_revision !== previous.policy_revision || item.require_site_grant !== previous.require_site_grant ||
      item.country !== previous.country || item.region !== previous.region) throw new AdminError(409);
}

export function writeCollection<T, Prepared = undefined>(sessions: SessionStore, actor: Actor, write: CollectionWrite<T, Prepared>) {
  return sessions.write(actor, 'privileged', async (db, authority, recheck) => {
    const { previous, revision, role } = write;
    // Even an absent recovery target goes through the fresh session check.
    if (!previous || (role === 'recover' && !authority.canCreateAndRecover)) throw new AdminError(404);
    const locked = await db.query('SELECT id FROM collections WHERE id=$1 FOR UPDATE', [previous.id]);
    if (!locked.rowCount) throw new AdminError(404);
    // Reload grants in a new statement after waiting behind another administrator.
    const item = await loadPolicy(db, previous.id, actor.id);
    if (!item) throw new AdminError(404);
    if (role !== 'recover') requireLevel(item, levels[role]);
    checkPolicyDrift(previous, item, revision);
    if (role !== 'recover' && item.require_site_grant && !covers(authority.grants, role, item)) throw new AdminError(403);
    const ctx = { db, item, authority };
    const prepared = await write.prepare?.(ctx);
    await recheck();
    return write.commit({ ...ctx, prepared });
  });
}
