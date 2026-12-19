import { createHmac, randomUUID } from 'node:crypto';
import { lockAccount } from './local-accounts.js';
import type { Pool } from 'pg';
import { accountSource, AdminError, changeGrant, loadPolicy, memberAccess, memberPolicy, requireLevel } from './administration.js';
import { ConfirmationRequired, type Actor, type SessionStore } from './session-store.js';
import { levels } from './policy.js';
import { writeCollection } from './write-auth.js';

type Proposal = { member: string; level: number; revision: string; page: number };

export async function proposeGrant(sessions: SessionStore, actor: Actor, cid: string, proposal: Proposal) {
  const { member, level, revision, page } = proposal;
  function stage(check: 'recent' | 'ordinary') {
    return sessions.write(actor, check, async (db, authority, recheck) => {
      const item = await memberPolicy(db, actor.id, cid);
      const person = await memberAccess(db, authority, cid, actor.id, member, level);
      const stale = String(item.policy_revision) !== revision;
      if (check === 'recent') {
        if (!person) throw new AdminError(422);
        if (person.self) throw new AdminError(409, 'selfGrant');
        if (stale || person.level === level) return { item, person, proposal, stale };
      }
      // Before step-up every selection gets an opaque return path. Neither
      // account existence nor the current level is disclosed by the challenge.
      const id = randomUUID();
      if (person && !person.self && (stale || person.level !== level)) {
        await recheck();
        const { session } = accountSource(authority);
        await db.query(`
          INSERT INTO grant_reviews (id, ${session}, collection_id, policy_revision, target, level, page)
          VALUES ($1,$2,$3,$4,$5,$6,$7)
        `, [id, actor.sessionId, cid, revision, person.id, level, page]);
      }
      return { id, stepUp: check === 'ordinary' };
    });
  }
  try {
    return await stage('recent');
  } catch (error) {
    if (!(error instanceof ConfirmationRequired)) throw error;
    return stage('ordinary');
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
  try {
    return await processReview(submission);
  } catch (error) {
    if (!(error instanceof AdminError) || error.status !== 409 || error.conflict) throw error;
    // Policy may have changed while waiting. Reauthorize the read from scratch
    // and never retry the submitted confirmation.
    return { ...await processReview(), stale: true };
  }
}
