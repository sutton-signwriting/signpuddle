import { createHmac } from 'node:crypto';
import { lockAccount } from './local-accounts.js';
import type { Pool } from 'pg';
import { AdminError, changeGrant, loadPolicy, memberAccess, memberPolicy } from './administration.js';
import type { Actor, SessionStore } from './session-store.js';
import { writeCollection } from './write-auth.js';

export function proposeGrant(sessions: SessionStore, actor: Actor, cid: string, member: string,
  level: number, revision: string, page: number) {
  return sessions.write(actor, 'recent', async (db, authority, recheck) => {
    const item = await memberPolicy(db, actor.id, cid);
    const person = await memberAccess(db, authority, cid, actor.id, member, level);
    if (!person) throw new AdminError(422);
    if (person.self) throw new AdminError(409, 'selfGrant');
    if (String(item.policy_revision) !== revision) return { item, person, proposal: { level, page } };
    if (person.level === level) throw new AdminError(422);
    await recheck();
    const session = authority.mode === 'local' ? 'local_session' : 'partner_session';
    const { rows: [proposal] } = await db.query<{ id: string }>(`
      INSERT INTO grant_reviews (${session}, collection_id, policy_revision, target, level, page)
      VALUES ($1,$2,$3,$4,$5,$6) RETURNING id
    `, [actor.sessionId, cid, revision, person.id, level, page]);
    return proposal.id;
  });
}

async function processReview(pool: Pool, sessions: SessionStore, actor: Actor, cid: string, id: string,
  form?: Record<string, string>) {
  const previous = await loadPolicy(pool, cid, actor.id);
  if (!previous) throw new AdminError(404);
  return writeCollection(sessions, actor, {
    role: 'admin', previous, revision: String(previous.policy_revision),
    async prepare({ db, item, authority }) {
      const local = authority.mode === 'local';
      const { rows: [proposal] } = await db.query<{
        account: string; level: number; page: number; policy_revision: number;
      }>(`
        SELECT ${local ? 'p.id::text' : 'p.subject'} AS account, r.level, r.page, r.policy_revision
        FROM grant_reviews r JOIN principals p ON p.id=r.target
        WHERE r.id=$1 AND r.collection_id=$2 AND r.${local ? 'local_session' : 'partner_session'}=$3 AND p.issuer=$4
      `, [id, cid, actor.sessionId, authority.issuer]);
      if (!proposal) throw new AdminError(404);
      if (local) {
        const { rows: [account] } = await db.query('SELECT login FROM local_accounts WHERE principal_id=$1', [proposal.account]);
        if (!account) throw new AdminError(404);
        await lockAccount(db, account.login);
      }
      const person = await memberAccess(db, authority, cid, actor.id, proposal.account, proposal.level);
      if (!person) throw new AdminError(404);
      if (person.self) throw new AdminError(409, 'selfGrant');
      // The session lock serializes consumption. The Collection lock protects
      // an absent grant as well as the currently assigned level.
      if (proposal.policy_revision !== item.policy_revision && form) throw new AdminError(409);
      const review = createHmac('sha256', actor.sessionId).update(JSON.stringify([
        'grant', id, actor.id, authority.authorizationRevision, cid, item.policy_revision, person, proposal.level,
      ])).digest('base64url');
      if (form && form.review !== review) throw new AdminError(409);
      return { person, proposal, review };
    },
    async commit({ db, item, prepared, authority }) {
      if (form?.action === 'confirm') {
        await changeGrant(db, item, actor.id, prepared.person.id, prepared.proposal.level, 'grant', authority);
      }
      if (form) await db.query('DELETE FROM grant_reviews WHERE id=$1', [id]);
      return { item, ...prepared, stale: item.policy_revision !== prepared.proposal.policy_revision };
    },
  });
}

export async function grantReview(pool: Pool, sessions: SessionStore, actor: Actor, cid: string, id: string,
  form?: Record<string, string>) {
  try {
    return await processReview(pool, sessions, actor, cid, id, form);
  } catch (error) {
    if (!(error instanceof AdminError) || error.status !== 409 || error.conflict) throw error;
    // Policy may have changed while waiting. Reauthorize the read from scratch
    // and never retry the submitted confirmation.
    return { ...await processReview(pool, sessions, actor, cid, id), stale: true };
  }
}
