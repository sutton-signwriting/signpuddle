import type { PoolClient } from 'pg';
import { AdminError, type CollectionPolicySnapshot, loadPolicy, requireLevel } from './administration.js';
import type { Target } from './drafts.js';
import { covers, levels } from './policy.js';
import type { Actor, Authority, Change, SessionStore } from './session-store.js';

export type EntryTarget = Target & { mid?: string };
type Context = { db: PoolClient; item: CollectionPolicySnapshot; authority: Authority };

type Access =
  | { target: EntryTarget & { eid: string }; role: 'view'; previous?: never; revision?: never }
  | { target: EntryTarget; role: 'manage'; previous: CollectionPolicySnapshot; revision?: never }
  | { target: EntryTarget; role: 'add' | 'edit' | 'writer-edit'; previous?: CollectionPolicySnapshot; revision?: never; privileged?: false; client?: PoolClient }
  | { target: EntryTarget; role: 'edit'; previous: CollectionPolicySnapshot; revision?: never; privileged: true }
  | { target?: never; role: 'admin'; upload: true; previous: CollectionPolicySnapshot; revision?: never; client?: PoolClient }
  | { target?: never; role: 'admin'; validationRetry: true; previous: CollectionPolicySnapshot; revision?: never }
  | { target?: never; role: 'admin'; previous: CollectionPolicySnapshot; revision: string; contentRevision: number }
  | { target?: never; role: 'manage' | 'admin' | 'recover'; previous: CollectionPolicySnapshot | undefined; revision: string };

// Preparation may lock and verify rows. Leave mutations and withdrawal to commit.
type DirectWrite<T> = Access & { prepare?: never; commit(ctx: Context): Promise<T> };
type PreparedWrite<T, Prepared> = Access & {
  prepare(ctx: Context): Promise<Prepared>;
  // A completed import advances its own revision. Only a read-only receipt
  // may satisfy a replay on drift, without entering prepare or commit.
  readReceipt?(ctx: Context): Promise<T>;
  // Acquire any additional resource lock before checking the session deadline.
  withLock?<R>(work: () => Promise<R>): Promise<R>;
  commit(ctx: Context & { prepared: Prepared }): Promise<T>;
};

function hasDrift(previous: CollectionPolicySnapshot, item: CollectionPolicySnapshot,
  revision?: string, contentRevision?: number) {
  return previous.id !== item.id || (revision !== undefined && String(item.policy_revision) !== revision) ||
    (contentRevision !== undefined && item.content_revision !== contentRevision) ||
    item.policy_revision !== previous.policy_revision || item.require_site_grant !== previous.require_site_grant ||
    item.country !== previous.country || item.region !== previous.region;
}

function requireSiteGrant(item: CollectionPolicySnapshot, authority: Authority, role: Exclude<Access['role'], 'recover'>) {
  if (item.require_site_grant && !covers(authority.grants, role === 'writer-edit' ? 'edit' : role, item)) throw new AdminError(403);
}

async function lockCollection(db: PoolClient, actor: string, cid: string, role: Access['role'], target?: EntryTarget) {
  // A personal save only needs to hold read access stable through commit.
  const lock = role === 'view' ? 'FOR SHARE' : 'FOR UPDATE';
  const locked = await db.query(`SELECT id FROM collections WHERE id=$1 ${lock}`, [cid]);
  if (!locked.rowCount) throw new AdminError(404);
  // Reload grants in a new statement after waiting behind another administrator.
  const item = await loadPolicy(db, cid, actor);
  if (!item) throw new AdminError(404);
  if (role === 'writer-edit') {
    requireLevel(item, levels.view);
    if (!target?.eid || target.mid) throw new AdminError(404);
    // A demoted editor who no longer owns this Entry is forbidden even if
    // the same change advanced the policy revision.
    await checkWriterEntry(db, item, target, 'read');
    return { item, lockEntry: () => checkWriterEntry(db, item, target, 'lock') };
  }
  if (role !== 'recover') {
    // A viewer can distinguish a missing Entry or attachment from a forbidden change.
    if (target?.eid && item.level >= levels.view) {
      // Entry changes also lock the Collection for update. Its shared lock keeps
      // this read stable without granting readers UPDATE on Entries or access to media.
      const params = [cid, target.eid];
      const attachment = target.mid ? `AND EXISTS (
        SELECT FROM media WHERE entry_id=e.id AND id=$${params.push(target.mid)} AND state='ready'
      )` : '';
      const found = await db.query(`SELECT FROM active_entries e WHERE collection_id=$1 AND e.id=$2 ${attachment}`, params);
      if (!found.rowCount) throw new AdminError(404);
    }
    requireLevel(item, levels[role]);
  }
  return { item };
}

// Only the writer can use ownership in place of Collection Edit. After policy
// and Site Grant checks, repeat the decision on the locked row before drafts.
async function checkWriterEntry(db: PoolClient, item: CollectionPolicySnapshot, target: EntryTarget, mode: 'read' | 'lock') {
  const { rows: [entry] } = await db.query(`
    SELECT can_edit_entry($3, owner_id, $4) AS allowed, owner_revision FROM entries
    WHERE collection_id=$1 AND id=$2 AND deleted_at IS NULL ${mode === 'lock' ? 'FOR UPDATE' : ''}
  `, [item.id, target.eid, item.level, target.owner]);
  if (!entry) throw new AdminError(404);
  if (!entry.allowed) throw new AdminError(403);
  // A former owner may own the Entry again without an intervening publication.
  // Editors have independent authority and do not rely on this ownership.
  if (mode === 'lock' && item.level < levels.edit && target.ownerRevision !== undefined &&
      target.ownerRevision !== entry.owner_revision) throw new AdminError(409);
}

// Finish the ordinary preflight before contacting Login for a required Site
// Grant. Neither snapshot replaces authorization on the final write.
export function preflightCollection<T>(sessions: SessionStore, actor: Actor, target: EntryTarget,
  role: 'add' | 'edit' | 'writer-edit' | 'manage', prepare: (db: PoolClient, target: EntryTarget) => Promise<T>,
  previous?: CollectionPolicySnapshot) {
  return sessions.write(actor, previous?.require_site_grant ? 'site' : 'ordinary', async (db, authority) => {
    if (target.owner !== actor.id) throw new AdminError(403);
    const { item, lockEntry } = await lockCollection(db, actor.id, target.cid, role, target);
    if (previous) {
      if (hasDrift(previous, item)) throw new AdminError(409);
      requireSiteGrant(item, authority, role);
    }
    await lockEntry?.();
    return { item, authorizationRevision: authority.authorizationRevision, prepared: await prepare(db, target) };
  });
}

function writeCheck(write: Access) {
  if (write.role === 'view') return 'ordinary';
  // Staging an import needs local admin. Approval and application check fresh Site Grants.
  if (write.role === 'admin' && 'upload' in write && write.upload) return 'ordinary';
  if ((write.role === 'add' || write.role === 'edit' || write.role === 'writer-edit') && !write.privileged) {
    return write.previous?.require_site_grant ? 'site' : 'ordinary';
  }
  return 'privileged';
}

export function writeCollection<T>(sessions: SessionStore, actor: Actor, write: DirectWrite<T>): Promise<T>;
export function writeCollection<T, P>(sessions: SessionStore, actor: Actor, write: PreparedWrite<T, P>): Promise<T>;
export async function writeCollection<T, P>(sessions: SessionStore, actor: Actor, write: DirectWrite<T> | PreparedWrite<T, P>) {
  const { target, previous, revision, role } = write;
  const check = writeCheck(write);
  const change: Change<T> = async (db, authority, recheck) => {
    // Even an absent recovery target goes through the fresh session check.
    if (role === 'recover' && !authority.canCreateAndRecover) throw new AdminError(404);
    if (target && target.owner !== actor.id) throw new AdminError(403);
    const cid = target?.cid ?? previous?.id;
    if (!cid) throw new AdminError(404);
    const { item, lockEntry } = await lockCollection(db, actor.id, cid, role, target);
    const ctx = { db, item, authority };
    const contentRevision = 'contentRevision' in write ? write.contentRevision : undefined;
    if (previous && hasDrift(previous, item, revision, contentRevision)) {
      if (contentRevision !== undefined && write.prepare && write.readReceipt) return write.readReceipt(ctx);
      throw new AdminError(409);
    }
    if (check !== 'ordinary' && role !== 'recover' && !('validationRetry' in write)) {
      requireSiteGrant(item, authority, role);
    }
    await lockEntry?.();
    if (!write.prepare) {
      await recheck();
      return write.commit(ctx);
    }
    const prepared = await write.prepare(ctx);
    const commit = async () => {
      await recheck();
      return write.commit({ ...ctx, prepared });
    };
    return write.withLock ? write.withLock(commit) : commit();
  };
  if ('client' in write && write.client) {
    if (check !== 'ordinary') throw new Error('Only ordinary writes accept a caller transaction');
    return sessions.write(actor, check, change, write.client);
  }
  return sessions.write(actor, check, change);
}
