import { createHmac, randomUUID } from 'node:crypto';
import { lockAccount } from './local-accounts.js';
import type { Pool } from 'pg';
import { accountSource, AdminError, changeGrant, loadPolicy, memberAccess, withMemberPolicy, requireLevel } from './administration.js';
import { AuthorizationRequired, ConfirmationRequired, SessionEnded, type Actor, type SessionStore } from './session-store.js';
import { levels } from './policy.js';
import { writeCollection } from './write-auth.js';

type Proposal = { member: string; level: number; revision: string; page: number };

export async function proposeGrant(pool: Pool, sessions: SessionStore, actor: Actor | { id: undefined; sessionId: string },
  cid: string, proposal: Proposal, mode: 'local' | 'oidc') {
  const { member, level, revision, page } = proposal;
  try {
    if (!actor.id) throw new AuthorizationRequired();
    const admin = actor;
    return await withMemberPolicy(pool, sessions, admin, cid, async (db, authority, item) => {
      const person = await memberAccess(db, authority, cid, admin.id, member, level);
      if (!person) throw new AdminError(422);
      if (person.self) throw new AdminError(409, 'selfGrant');
      const stale = String(item.policy_revision) !== revision;
      if (stale || person.level === level) return { item, person, proposal, stale };
      const { session } = accountSource(authority);
      const { rows: [review] } = await db.query<{ id: string }>(`
        INSERT INTO grant_reviews (${session}, collection_id, policy_revision, target, level, page)
        VALUES ($1,$2,$3,$4,$5,$6) RETURNING id
      `, [admin.sessionId, cid, revision, person.id, level, page]);
      return { id: review.id };
    });
  } catch (error) {
    if (error instanceof AdminError || error instanceof SessionEnded) throw error;
    // Keep the form private while authority is unknown. A challenge or
    // retry always gets an opaque path, even if nothing matched.
    const id = randomUUID();
    const { session, account } = accountSource({ mode });
    await pool.query(`
      INSERT INTO grant_reviews (id, ${session}, collection_id, policy_revision, target, level, page)
      SELECT $1,s.id,g.collection_id,$4,p.id,$5,$6
      FROM ${session}s s JOIN principals a ON a.id=s.principal_id
      JOIN collection_grants g ON g.principal_id=a.id AND g.collection_id=$3 AND g.level=$8
      JOIN principals p ON p.issuer=a.issuer AND p.id<>a.id AND ${account}=$7
      WHERE s.id=$2
    `, [id, actor.sessionId, cid, revision, level, page, member, levels.admin]);
    const challenge = error instanceof ConfirmationRequired ? 'step-up' as const
      : error instanceof AuthorizationRequired ? 'continue' as const : undefined;
    return { id, challenge };
  }
}

export async function grantReview(pool: Pool, sessions: SessionStore, actor: Actor, cid: string, id: string,
  submission?: Record<string, string>) {
  async function processReview(form?: Record<string, string>) {
    const previous = await loadPolicy(pool, cid, actor.id);
    if (!previous) throw new AdminError(404);
    requireLevel(previous, levels.admin);
    return writeCollection(sessions, actor, {
      role: 'admin', previous, revision: String(previous.policy_revision),
      async prepare({ db, item, authority }) {
        const { session, account } = accountSource(authority);
        const { rows: [proposal] } = await db.query<{
          target: string; account: string; level: number; page: number; policy_revision: number;
        }>(`
          SELECT ${account} AS account, r.target, r.level, r.page, r.policy_revision
          FROM grant_reviews r JOIN principals p ON p.id=r.target
          WHERE r.id=$1 AND r.collection_id=$2 AND r.${session}=$3 AND p.issuer=$4
        `, [id, cid, actor.sessionId, authority.issuer]);
        if (!proposal) throw new AdminError(404);
        if (authority.mode === 'local') {
          const { rows: [account] } = await db.query('SELECT login FROM local_accounts WHERE principal_id=$1', [proposal.account]);
          if (!account) throw new AdminError(404);
          await lockAccount(db, account.login);
        }
        // Lock an existing grant before computing the comparison. The Collection
        // lock serializes inserts when the person has no grant yet.
        await db.query('SELECT FROM collection_grants WHERE collection_id=$1 AND principal_id=$2 FOR UPDATE',
          [cid, proposal.target]);
        const person = await memberAccess(db, authority, cid, actor.id, proposal.account, proposal.level);
        if (person?.id !== proposal.target) throw new AdminError(404);
        if (person.self) throw new AdminError(409, 'selfGrant');
        const stale = proposal.policy_revision !== item.policy_revision || person.level === proposal.level;
        if (stale && form) throw new AdminError(409);
        const review = createHmac('sha256', actor.sessionId).update(JSON.stringify([
          'grant', id, actor.id, authority.authorizationRevision, cid, item.policy_revision, person, proposal.level,
        ])).digest('base64url');
        if (form && form.review !== review) throw new AdminError(409);
        return { person, proposal, review, stale };
      },
      async commit({ db, item, prepared, authority }) {
        if (form?.action === 'confirm') {
          await changeGrant(db, item, actor.id, prepared.person.id, prepared.proposal.level, 'grant', authority);
        }
        if (form) await db.query('DELETE FROM grant_reviews WHERE id=$1', [id]);
        return { item, ...prepared };
      },
    });
  }
  try {
    return await processReview(submission);
  } catch (error) {
    if (!(error instanceof AdminError) || error.status !== 409 || error.conflict) throw error;
    // Policy may have changed while waiting. Reauthorize the read from scratch
    // and never retry the submitted confirmation.
    return { ...await processReview(), stale: true };
  }
}
