import { createHmac } from 'node:crypto';
import type { Pool } from 'pg';
import { type CollectionPolicySnapshot, accountSource, AdminError, createCollection, changeGrant, loadPolicy, lockGrant } from './administration.js';
import { levels } from './policy.js';
import { AuthorizationRequired, SessionEnded, type Actor, type Authority, type SessionStore } from './session-store.js';
import { writeCollection } from './write-auth.js';

function confirmationFor(actor: Actor, authority: Authority,
  task: 'create' | { item: CollectionPolicySnapshot; prior: number | undefined }) {
  const confirmation = createHmac('sha256', actor.sessionId)
    .update(JSON.stringify([actor.id, authority.authorizationRevision]));
  if (task === 'create') return confirmation.update('create').digest('base64url');
  const { id, policy_revision, country, region, require_site_grant, public_level, registered_level } = task.item;
  return confirmation.update(JSON.stringify([
    'recover', id, policy_revision, country, region, require_site_grant, public_level, registered_level, task.prior,
  ])).digest('base64url');
}

const creationFields = ['name', 'language', 'description', 'kind', 'icon', 'country', 'region', 'public_level', 'registered_level'];

export async function collectionCreation(pool: Pool, sessions: SessionStore, actor: Actor | { id: undefined; sessionId: string },
  mode: Authority['mode'], form?: Record<string, string>) {
  const { session } = accountSource({ mode });
  const item = form && Object.fromEntries(creationFields.filter(key => form[key] !== undefined).map(key => [key, form[key]]));
  try {
    if (!actor.id) throw new AuthorizationRequired();
    const admin = actor;
    return await sessions.privileged(admin, async (db, authority, recheck) => {
      if (!authority.canCreateAndRecover) throw new AdminError(403);
      const review = confirmationFor(admin, authority, 'create');
      if (!form || !item) {
        const { rows: [pending] } = await db.query(
          `SELECT fields FROM collection_creation_forms WHERE ${session}=$1`, [admin.sessionId]);
        return { review, item: pending?.fields ?? {}, status: 200 };
      }
      if (Object.keys(form).some(key => !creationFields.includes(key) && key !== 'csrf' && key !== 'review')) {
        return { review, item, status: 422 };
      }
      if (form.review !== review) return { review, item, status: 409 };
      await recheck();
      let id;
      try {
        id = await createCollection(db, admin.id, item);
      } catch (error) {
        if (error instanceof AdminError && error.status === 422) return { review, item, status: 422 };
        throw error;
      }
      await db.query(`DELETE FROM collection_creation_forms WHERE ${session}=$1`, [admin.sessionId]);
      return { id };
    });
  } catch (error) {
    // Hold only entered fields during a challenge or service outage. A retry
    // must pass fresh authorization before reading them back.
    if (error instanceof AdminError || error instanceof SessionEnded) throw error;
    if (form?.review && item) {
      await pool.query(`INSERT INTO collection_creation_forms (${session}, fields)
        SELECT id,$2 FROM ${session}s WHERE id=$1
        ON CONFLICT (${session}) DO UPDATE SET fields=excluded.fields`, [actor.sessionId, item]);
    }
    throw error;
  }
}

export async function recoverAdministration(pool: Pool, sessions: SessionStore, actor: Actor, cid: string,
  confirmation?: string) {
  const previous = await loadPolicy(pool, cid, actor.id);
  // Even an absent target goes through the same fresh authority check.
  return writeCollection(sessions, actor, {
    role: 'recover', previous, revision: String(previous?.policy_revision),
    async prepare({ db, item, authority }) {
      const prior = await lockGrant(db, item.id, actor.id);
      const review = confirmationFor(actor, authority, { item, prior });
      if (confirmation !== undefined && confirmation !== review) throw new AdminError(409);
      return review;
    },
    async commit({ db, item, authority, prepared }) {
      if (confirmation !== undefined) {
        await changeGrant(db, item, actor.id, actor.id, levels.admin, 'recover', authority);
      }
      return prepared;
    },
  });
}
