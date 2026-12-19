import type { Pool } from 'pg';
import { type CollectionPolicySnapshot, AdminError, memberAccess, memberRoster, withMemberPolicy } from './administration.js';
import type { Actor, Authority, SessionStore } from './session-store.js';
import { LookupFailure, type PartnerLookup } from './partner-lookup.js';
import { hasDrift } from './write-auth.js';

export async function inspectMembers(pool: Pool, sessions: SessionStore, actor: Actor, cid: string,
  page: number, { member, query, inspect }: { member?: string; query?: string; inspect: boolean }) {
  const before = await withMemberPolicy(pool, sessions, actor, cid, async (db, authority, item) => {
    if (!authority.lookup || (query === undefined && (!member || !inspect))) {
      return { roster: await memberRoster(db, authority, item, actor, page, member) };
    }
    if (member && !await memberAccess(db, authority, cid, actor.id, member)) {
      return { roster: await memberRoster(db, authority, item, actor, page) };
    }
    return { item, lookup: authority.lookup, revision: authority.authorizationRevision };
  });
  if (before.roster) return { ...before.roster, failure: undefined };
  // No session or Collection locks while waiting for Login.
  const result = await lookupMember(before.lookup, before.item, member, query);
  return withMemberPolicy(pool, sessions, actor, cid, async (db, authority, item) => {
    if (hasDrift(before.item, item) || before.revision !== authority.authorizationRevision) throw new AdminError(409);
    const roster = await memberRoster(db, authority, item, actor, page, member);
    if (result.failure) return { ...roster, failure: result.failure };
    const { search } = result;
    if (!search) return { ...roster, inspected: result.grants };
    const expires = new Date(Date.now() + 300_000);
    const { rows } = await db.query<{ subject: string; choice: string; level: number | null }>(`
      WITH choices AS (
        INSERT INTO partner_choices (partner_session, collection_id, issuer, authorization_revision,
          policy_revision, country, region, require_site_grant, subject, expires_at)
        SELECT $1,$2,$3,$4,$5,$6,$7,$8,unnest($9::text[]),$10 RETURNING id, issuer, subject
      )
      SELECT c.id AS choice, c.subject, g.level FROM choices c
      LEFT JOIN principals p USING (issuer, subject)
      LEFT JOIN collection_grants g ON g.collection_id=$2 AND g.principal_id=p.id
    `, [...binding(actor, authority, item), search.matches.map(match => match.sub), expires]);
    const matches = search.matches.map(match => ({ ...match, ...rows.find(row => row.subject === match.sub) }));
    return { ...roster, search: { ...search, matches } };
  });
}

async function lookupMember(lookup: PartnerLookup, item: CollectionPolicySnapshot, member?: string, query?: string) {
  try {
    if (member) return { grants: await lookup.inspect(member, item) };
    return { search: await lookup.search(query!) };
  } catch (error) {
    // Even delayed failures can disclose the existence of an account.
    return { failure: error instanceof LookupFailure ? error : new LookupFailure(503) };
  }
}

function binding(actor: Actor, authority: Authority, item: CollectionPolicySnapshot) {
  return [actor.sessionId, item.id, authority.issuer, authority.authorizationRevision,
    item.policy_revision, item.country, item.region, item.require_site_grant];
}

export function selectAccount(pool: Pool, sessions: SessionStore, actor: Actor, cid: string, choice: string, member: string) {
  return withMemberPolicy(pool, sessions, actor, cid, async (db, authority, item) => {
    if (!authority.lookup) throw new AdminError(403);
    const { rows: [selected] } = await db.query<{ subject: string; expires_at: Date }>(`
      DELETE FROM partner_choices WHERE partner_session=$1 AND collection_id=$2 AND issuer=$3
        AND authorization_revision=$4 AND policy_revision=$5 AND country=$6 AND region IS NOT DISTINCT FROM $7
        AND require_site_grant=$8 AND id=$9 AND subject=$10 AND expires_at > clock_timestamp()
      RETURNING subject, expires_at
    `, [...binding(actor, authority, item), choice, member]);
    if (!selected) throw new AdminError(403);
    await db.query(`INSERT INTO principals (issuer, subject) VALUES ($1,$2)
      ON CONFLICT (issuer, subject) DO NOTHING`, [authority.issuer, selected.subject]);
    if (Date.now() >= selected.expires_at.getTime()) throw new AdminError(403);
    return selected.subject;
  });
}
