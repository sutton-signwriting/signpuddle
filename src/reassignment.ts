import { createHmac } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { AdminError, loadPolicy } from './administration.js';
import { trustedOwners, type ImportedOwnership } from './legacy-owners.js';
import { lockAccount } from './local-accounts.js';
import { isUuid } from './collections.js';
import { ConfirmationRequired, type Actor, type Authority, type SessionStore } from './session-store.js';
import { preflightCollection, writeCollection, type EntryTarget } from './write-auth.js';

type Entry = {
  id: string; owner_id: string | null; owner_revision: number; revision: number;
  entry_reference: string; sign: string | null; signtext: string | null; terms: string[];
};

async function historicalOwners(db: PoolClient, entry: Entry) {
  if (entry.owner_id) return [];
  const { rows: owners } = await db.query<ImportedOwnership['owners'][number] & {
    legacy_sgn: number; legacy_sid: number; owner_digest: Buffer | null;
  }>('SELECT * FROM unassigned_entry_references WHERE id=$1 ORDER BY username', [entry.id]);
  if (!owners.length) return [];
  const { legacy_sgn, legacy_sid, owner_digest } = owners[0];
  if (!trustedOwners(legacy_sgn, legacy_sid, { ...entry, owners }, owner_digest)) throw new AdminError(409);
  return owners.map(owner => owner.username);
}

async function recipient(db: PoolClient, authority: Authority, account: string, actor: string) {
  if (!isUuid(account)) return;
  // Account disable holds this lock until session deletion commits. For the
  // manager's own account we already hold the session lock it needs.
  if (authority.mode === 'local' && account.toLowerCase() !== actor) {
    const { rows: [local] } = await db.query('SELECT login FROM local_accounts WHERE principal_id=$1', [account]);
    if (!local) return;
    await lockAccount(db, local.login);
  }
  const { rows: [person] } = await db.query<{ id: string }>(`SELECT p.id FROM principals p
    ${authority.mode === 'local' ? 'JOIN local_accounts a ON a.principal_id=p.id AND a.enabled' : ''}
    WHERE p.id=$1 AND p.issuer=$2`, [account, authority.issuer]);
  return person?.id;
}

async function transfer(db: PoolClient, target: EntryTarget, entry: Entry & { historical: string[] }, account: string) {
  const changed = await db.query('UPDATE assignable_entries SET owner_id=$2 WHERE id=$1', [entry.id, account]);
  if (changed.rowCount !== 1) throw new AdminError(409);
  const historical = entry.historical.length ? entry.historical : undefined;
  await db.query(`INSERT INTO audit_events(actor_id,collection_id,action,revision,old_policy,new_policy)
    VALUES ($1,$2,'entry-reassign',$3,$4,$5)`, [target.owner, target.cid, entry.revision,
    { entry_id: entry.id, owner_id: entry.owner_id, historical }, { entry_id: entry.id, owner_id: account }]);
}

export async function reassignment(pool: Pool, sessions: SessionStore, actor: Actor & { recent: boolean },
  target: EntryTarget, form?: Record<string, string>) {
  if (!actor.recent) {
    await preflightCollection(sessions, actor, target, 'manage', async () => {});
    if (form) throw new ConfirmationRequired();
    return {};
  }
  const previous = await loadPolicy(pool, target.cid, actor.id);
  if (!previous) throw new AdminError(404);
  return writeCollection(sessions, actor, {
    target, previous, role: 'manage',
    async prepare({ db, item, authority }) {
      const { rows: [row] } = await db.query<Entry>(`SELECT id,owner_id,owner_revision,entry_reference,revision,sign,signtext,
        ARRAY(SELECT term FROM terms WHERE entry_id=e.id ORDER BY ordinal) AS terms
        FROM entries e WHERE collection_id=$1 AND id=$2 AND deleted_at IS NULL FOR UPDATE`,
      [target.cid, target.eid]);
      if (!row) throw new AdminError(404);
      const entry = { ...row, historical: await historicalOwners(db, row) };
      if (!form || form.action === 'confirm') return { entry };
      const account = await recipient(db, authority, form.account, actor.id);
      if (!account || account === entry.owner_id) {
        if (form.action === 'reassign') throw new AdminError(409);
        return { entry, invalid: true, account: form.account };
      }
      // Bind confirmation to exactly what this session reviewed, including an
      // intervening change back to the same owner and a change of recipient.
      const review = createHmac('sha256', actor.sessionId).update(JSON.stringify([
        'entry-reassign', actor.id, item.id, item.policy_revision, entry.id, entry.revision,
        entry.owner_id, entry.owner_revision, entry.historical, account,
      ])).digest('base64url');
      if (form.action === 'reassign' && review !== form.review) throw new AdminError(409);
      return { entry, account, review };
    },
    async commit({ db, item, prepared }) {
      if (form?.action === 'reassign' && prepared.review) {
        await transfer(db, target, prepared.entry, prepared.account);
        return { changed: true };
      }
      return { item, ...prepared };
    },
  });
}
