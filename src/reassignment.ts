import { createHmac } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { AdminError, loadPolicy } from './administration.js';
import { trustedOwners, type ImportedOwnership } from './legacy-owners.js';
import { lockAccount } from './local-accounts.js';
import { isUuid } from './collections.js';
import { digest, ConfirmationRequired, type Actor, type Authority, type SessionStore } from './session-store.js';
import { preflightCollection, writeCollection, type EntryTarget } from './write-auth.js';

type Entry = {
  id: string; owner_id: string | null; owner_revision: number; revision: number;
  entry_reference: string; sign: string | null; signtext: string | null; terms: string[];
};

type Contributor = { name: string; historical: boolean; key: string };
type ReviewedEntry = Entry & { historical: string[] };

async function reviewedEntries(db: PoolClient, target: EntryTarget, contributor?: Contributor): Promise<ReviewedEntry[]> {
  const match = target.eid ? 'id=$2' : contributor?.historical
    ? 'owner_id IS NULL AND EXISTS (SELECT FROM unassigned_entry_references WHERE id=e.id AND username=$2)'
    : 'owner_id=$2';
  const { rows } = await db.query<Entry>(`SELECT id,owner_id,owner_revision,entry_reference,revision,sign,signtext,
    ARRAY(SELECT term FROM terms WHERE entry_id=e.id ORDER BY ordinal) AS terms
    FROM entries e WHERE collection_id=$1 AND ${match} AND deleted_at IS NULL ORDER BY id FOR UPDATE`,
  [target.cid, target.eid ?? contributor?.name]);
  if (!rows.length) throw new AdminError(target.eid ? 404 : 409);

  // Check every alias against the import checkpoint, even when only one
  // historical name selected the Entry. Each Entry is locked and audited once.
  const unresolved = rows.filter(row => !row.owner_id).map(row => row.id);
  if (!unresolved.length) return rows.map(row => ({ ...row, historical: [] }));
  type Reference = ImportedOwnership['owners'][number] & {
    id: string; legacy_sgn: number; legacy_sid: number; owner_digest: Buffer | null;
  };
  const { rows: references } = await db.query<Reference>(
    'SELECT * FROM unassigned_entry_references WHERE id=ANY($1::uuid[]) ORDER BY id, username', [unresolved]);
  const grouped = new Map<string, Reference[]>();
  for (const ref of references) {
    const owners = grouped.get(ref.id) ?? [];
    owners.push(ref);
    grouped.set(ref.id, owners);
  }
  return rows.map(row => {
    const owners = grouped.get(row.id) ?? [];
    if (owners.length) {
      const { legacy_sgn, legacy_sid, owner_digest } = owners[0];
      if (!trustedOwners(legacy_sgn, legacy_sid, { ...row, owners }, owner_digest)) throw new AdminError(409);
    }
    const historical = owners.map(owner => owner.username);
    if (contributor?.historical && !historical.includes(contributor.name)) throw new AdminError(409);
    return { ...row, historical };
  });
}

async function contributors(db: PoolClient, cid: string) {
  const { rows } = await db.query<{ name: string; historical: boolean }>(`SELECT owner_id::text AS name, false AS historical
    FROM entries WHERE collection_id=$1 AND deleted_at IS NULL AND owner_id IS NOT NULL
    UNION
    SELECT r.username, true FROM unassigned_entry_references r JOIN entries e ON e.id=r.id
    WHERE e.collection_id=$1 ORDER BY historical, name`, [cid]);
  // Keep exact historical names (including whitespace) out of form values.
  return rows.map(row => ({ ...row, key: row.historical ? digest(row.name).toString('base64url') : row.name }));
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

async function transfer(db: PoolClient, target: EntryTarget, entries: ReviewedEntry[], account: string) {
  const changed = await db.query('UPDATE assignable_entries SET owner_id=$2 WHERE id=ANY($1::uuid[])',
    [entries.map(entry => entry.id), account]);
  if (changed.rowCount !== entries.length) throw new AdminError(409);
  const events = entries.map(({ id, owner_id, revision, historical }) => ({
    revision, old_policy: { entry_id: id, owner_id, historical: historical.length ? historical : undefined },
    new_policy: { entry_id: id, owner_id: account },
  }));
  const audit = await db.query(`INSERT INTO audit_events(actor_id,collection_id,action,revision,old_policy,new_policy)
    SELECT $1,$2,'entry-reassign',revision,old_policy,new_policy FROM jsonb_to_recordset($3)
      AS events(revision integer, old_policy jsonb, new_policy jsonb)`, [target.owner, target.cid, JSON.stringify(events)]);
  if (audit.rowCount !== entries.length) throw new AdminError(409);
}

export async function reassignment(pool: Pool, sessions: SessionStore, actor: Actor & { recent: boolean },
  target: EntryTarget, form?: Record<string, string>) {
  if (!actor.recent) {
    await preflightCollection(sessions, actor, target, 'manage', async () => {});
    if (form) throw new ConfirmationRequired();
    return { item: undefined };
  }
  const previous = await loadPolicy(pool, target.cid, actor.id);
  if (!previous) throw new AdminError(404);
  return writeCollection(sessions, actor, {
    target, previous, role: 'manage',
    async prepare({ db, item, authority }) {
      const choices = target.eid ? undefined : await contributors(db, target.cid);
      const choosing = !form || form.action === 'confirm';
      if (choices && choosing) return { contributors: choices };
      const contributor = choices?.find(person => person.key === form?.contributor);
      if (choices && !contributor) {
        return { contributors: choices, staleContributor: true, account: form?.account };
      }
      const entries = await reviewedEntries(db, target, contributor);
      const entry = target.eid ? entries[0] : undefined;
      if (choosing) return { entry };
      const account = await recipient(db, authority, form.account, actor.id);
      if (!account || account === entries[0].owner_id) {
        if (form.action === 'reassign') throw new AdminError(409);
        return { entry, contributors: choices, contributor: contributor?.key, invalid: true, account: form.account };
      }
      // The server rebuilds the entire ordered set on confirmation. No list
      // of Entry IDs or revisions travels through the form.
      const review = createHmac('sha256', actor.sessionId).update(JSON.stringify([
        'entry-reassign', actor.id, authority.authorizationRevision, item.id, item.policy_revision, contributor?.key, account,
        entries.map(e => [e.id, e.revision, e.owner_id, e.owner_revision, e.historical]),
      ])).digest('base64url');
      if (form.action === 'reassign' && review !== form.review) throw new AdminError(409);
      return { entry, entries, contributor, account, review };
    },
    async commit({ db, item, prepared }) {
      if (form?.action === 'reassign' && prepared.review) {
        await transfer(db, target, prepared.entries, prepared.account);
        return prepared.entries.length;
      }
      return { item, ...prepared };
    },
  });
}
