import { alphabetSigns, replaceMapping } from './alphabet.js';
import type { Actor, Authority, SessionStore } from './session-store.js';
import { uuidPattern } from './collections.js';
import type { Pool, PoolClient } from 'pg';
import { covers, levels, validPlace } from './policy.js';

export class AdminError extends Error {
  constructor(readonly status: number, readonly conflict?: 'lastAdmin' | 'selfGrant') { super(); }
}

type Form = Record<string, string>;

export const kinds = ['dictionary', 'literature', 'encyclopedia'];
export const icons = ['📘', '📚', '🌐'];

export function metadata(form: Form) {
  const name = form.name?.trim();
  const language = form.language?.trim();
  const { kind, icon, description = '' } = form;
  if (!name || name.length > 200 || /\p{Cc}/u.test(name) || !language || language.length > 100 || /\p{Cc}/u.test(language) ||
      description.length > 4000 || !kinds.includes(kind) ||
      !icons.includes(icon)) throw new AdminError(422);
  return { name, description, kind, icon, language };
}

export function policy(form: Form) {
  const { country, region, public_level, registered_level } = form;
  if (!validPlace(country, region || null) || !/^[01]$/.test(public_level) ||
      !/^[0-3]$/.test(registered_level) || (public_level === '0' && registered_level !== '0')) throw new AdminError(422);
  return { country, region: region || null, public_level: Number(public_level), registered_level: Number(registered_level) };
}

async function audit(db: PoolClient, actor: string, cid: string, action: string,
  revision: number, before: object | null, after: object) {
  await db.query(`INSERT INTO audit_events (actor_id, collection_id, action, revision, old_policy, new_policy)
    VALUES ($1,$2,$3,$4,$5,$6)`, [actor, cid, action, revision, before, after]);
}

export async function createCollection(db: PoolClient, actor: string, form: Form) {
  const details = metadata(form);
  const access = policy(form);
  const { rows: [created] } = await db.query<{ id: string }>(`
    INSERT INTO collections (name, description, kind, icon, language, country, region, public_level, registered_level, published)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,true) RETURNING id
  `, [details.name, details.description, details.kind, details.icon, details.language,
    access.country, access.region, access.public_level, access.registered_level]);
  await db.query(`INSERT INTO collection_grants (collection_id, principal_id, level, grantor_id, origin)
    VALUES ($1,$2,$3,$2,'creation')`, [created.id, actor, levels.admin]);
  await audit(db, actor, created.id, 'create', 1, null,
    { ...details, ...access, grant: { principal_id: actor, level: levels.admin } });
  return created.id;
}

export type CollectionPolicySnapshot = ReturnType<typeof metadata> & ReturnType<typeof policy> & {
  mappings: { key: string; variants: { id: string; sign: string }[] }[] | null;
  id: string; require_site_grant: boolean; content_revision: number; policy_revision: number; level: number;
};

export async function loadPolicy(db: Pool | PoolClient, cid: string, actor: string, includeMappings = false) {
  const { rows: [item] } = await db.query<CollectionPolicySnapshot>(`
    SELECT c.*, a.level,
    CASE WHEN $3 AND a.level=$4 THEN ARRAY(
      SELECT json_build_object('key', character_key, 'variants',
        json_agg(json_build_object('id', entry_id, 'sign', sign) ORDER BY ordinal))
      FROM (${alphabetSigns()}) m WHERE m.collection_id=c.id GROUP BY character_key ORDER BY character_key
    ) END AS mappings
    FROM collections c JOIN collection_access($2) a USING (id)
    WHERE c.id=$1`, [cid, actor, includeMappings, levels.admin]);
  return item as CollectionPolicySnapshot | undefined;
}

const memberPageSize = 12;
type Member = { account: string; level: number; self: boolean; disabled: boolean };

export function accountSource(authority: Pick<Authority, 'mode'>) {
  const local = authority.mode === 'local';
  return {
    session: local ? 'local_session' : 'partner_session',
    account: local ? 'p.id::text' : 'p.subject',
    accounts: local ? 'principals p JOIN local_accounts l ON l.principal_id=p.id' : 'principals p',
    disabled: local ? 'NOT l.enabled' : 'false',
  };
}

export async function memberAccess(db: PoolClient, authority: Authority, cid: string, actor: string,
  member: string, proposal?: number) {
  const { account, accounts, disabled } = accountSource(authority);
  type Detail = Member & {
    id: string; access: number; ownerEdit: boolean; proposedAccess: number; proposedOwnerEdit: boolean;
  };
  const { rows: [selected] } = await db.query<Detail>(`
    WITH person AS (
      SELECT p.id, ${account} AS account, coalesce(g.level,0) AS level, p.id=$3 AS self, ${disabled} AS disabled,
        CASE WHEN ${disabled} THEN c.public_level ELSE a.level END AS access,
        CASE WHEN ${disabled} THEN c.public_level ELSE effective_access(c.public_level,c.registered_level,$5) END AS "proposedAccess"
      FROM ${accounts} JOIN collection_access(p.id) a ON a.id=$1 JOIN collections c ON c.id=a.id
      LEFT JOIN collection_grants g ON g.collection_id=a.id AND g.principal_id=p.id
      WHERE p.issuer=$2 AND ${account}=$4
    )
    SELECT person.*,
      owns AND access < $6 AND can_edit_entry(access,id,id) AS "ownerEdit",
      owns AND "proposedAccess" < $6 AND can_edit_entry("proposedAccess",id,id) AS "proposedOwnerEdit"
    FROM person CROSS JOIN LATERAL (
      SELECT NOT disabled AND EXISTS (SELECT FROM entries WHERE collection_id=$1 AND owner_id=person.id
        AND deleted_at IS NULL) AS owns
    ) ownership
  `, [cid, authority.issuer, actor, member, proposal, levels.edit]);
  return selected;
}

function permitsSiteAction(item: CollectionPolicySnapshot, authority: Authority, role: keyof typeof levels | 'writer-edit') {
  return !item.require_site_grant || covers(authority.grants, role === 'writer-edit' ? 'edit' : role, item);
}

export function requireSiteGrant(item: CollectionPolicySnapshot, authority: Authority, role: keyof typeof levels | 'writer-edit') {
  if (!permitsSiteAction(item, authority, role)) throw new AdminError(403);
}

async function withRecentPolicy<T>(sessions: SessionStore, actor: Actor, previous: CollectionPolicySnapshot,
  role: 'admin' | 'manage', read: (db: PoolClient, authority: Authority, item: CollectionPolicySnapshot) => Promise<T>) {
  requireLevel(previous, levels[role]);
  return sessions.write(actor, previous.require_site_grant ? 'privileged' : 'recent', async (db, authority, recheck) => {
    // Reauthorize the entire page after UserInfo, including any alphabet mappings.
    await db.query('SELECT id FROM collections WHERE id=$1 FOR SHARE', [previous.id]);
    const item = await loadPolicy(db, previous.id, actor.id, role === 'manage');
    if (!item) throw new AdminError(404);
    requireLevel(item, levels[role]);
    await recheck();
    return read(db, authority, item);
  });
}

export function inspectBuild(sessions: SessionStore, actor: Actor, previous: CollectionPolicySnapshot) {
  return withRecentPolicy(sessions, actor, previous, 'manage', async (db, authority, item) => {
    const build = item.public_level && permitsSiteAction(item, authority, 'manage') &&
      (await db.query(`SELECT status, failure, progress, revision FROM exports
        WHERE collection_id=$1 AND actor_id IS NULL`, [item.id])).rows[0];
    return { item, build };
  });
}

export async function withMemberPolicy<T>(pool: Pool, sessions: SessionStore, actor: Actor, cid: string,
  read: (db: PoolClient, authority: Authority, item: CollectionPolicySnapshot) => Promise<T>) {
  const previous = await loadPolicy(pool, cid, actor.id);
  if (!previous) throw new AdminError(404);
  return withRecentPolicy(sessions, actor, previous, 'admin', (db, authority, item) => {
    requireSiteGrant(item, authority, 'admin');
    return read(db, authority, item);
  });
}

export function inspectMembers(pool: Pool, sessions: SessionStore, actor: Actor, cid: string, page: number, member?: string) {
  return withMemberPolicy(pool, sessions, actor, cid, async (db, authority, item) => {
    const { account, accounts, disabled } = accountSource(authority);
    const { rows: [roster] } = await db.query<{ members: Member[]; total: number }>(`
      WITH roster AS (
        SELECT ${account} AS account, g.level, p.id=$3 AS self, ${disabled} AS disabled
        FROM ${accounts} JOIN collection_grants g ON p.id=g.principal_id
        WHERE g.collection_id=$1 AND p.issuer=$2 AND ${account} ~* $4
      )
      SELECT count(*)::integer AS total,
        ARRAY(SELECT row_to_json(r) FROM roster r ORDER BY account LIMIT $5 OFFSET $6) AS members
      FROM roster
    `, [cid, authority.issuer, actor.id, uuidPattern.source, memberPageSize, (page - 1) * memberPageSize]);
    const selected = member === undefined ? undefined : await memberAccess(db, authority, cid, actor.id, member);
    return { item, ...roster, hasNext: page * memberPageSize < roster.total, selected };
  });
}

// The Collection lock serializes inserts when the person has no grant yet.
export async function lockGrant(db: PoolClient, cid: string, target: string) {
  const { rows: [grant] } = await db.query<{ level: number }>(`
    SELECT level FROM collection_grants WHERE collection_id=$1 AND principal_id=$2 FOR UPDATE
  `, [cid, target]);
  return grant?.level;
}

export async function changeGrant(db: PoolClient, item: CollectionPolicySnapshot, actor: string,
  target: string, level: number, action: 'grant' | 'recover', authority: Authority) {
  if (action !== 'recover' && target === actor) throw new AdminError(409, 'selfGrant');
  const { rows: [prior] } = await db.query(`
    SELECT principal_id, level FROM collection_grants WHERE collection_id=$1 AND principal_id=$2
  `, [item.id, target]);
  if (prior?.level === levels.admin && level < levels.admin) {
    const admins = await db.query(`
      SELECT 1 FROM collection_grants g JOIN principals p ON p.id=g.principal_id
      ${authority.mode === 'local' ? 'JOIN local_accounts a ON a.principal_id=p.id AND a.enabled' : ''}
      WHERE g.collection_id=$1 AND g.level=$3 AND g.principal_id<>$2 AND p.issuer=$4
    `, [item.id, target, levels.admin, authority.issuer]);
    if (!admins.rowCount) throw new AdminError(409, 'lastAdmin');
  }
  if (level === 0) {
    if (!prior) throw new AdminError(422);
    await db.query('DELETE FROM collection_grants WHERE collection_id=$1 AND principal_id=$2', [item.id, target]);
  } else await db.query(`INSERT INTO collection_grants (collection_id, principal_id, level, grantor_id, origin)
    VALUES ($1,$2,$3,$4,$5) ON CONFLICT (collection_id, principal_id)
    DO UPDATE SET level=excluded.level, grantor_id=excluded.grantor_id, origin=excluded.origin, changed_at=clock_timestamp()
  `, [item.id, target, level, actor, action]);
  await db.query('UPDATE collections SET policy_revision=policy_revision+1 WHERE id=$1', [item.id]);
  await audit(db, actor, item.id, action, item.policy_revision + 1, { grant: prior ?? null },
    { grant: { principal_id: target, level } });
}

export function requireLevel(item: CollectionPolicySnapshot, minimum: number) {
  if (item.level < minimum) throw new AdminError(item.level ? 403 : 404);
}

export type Withdraw = (collectionId: string, db: PoolClient, entryId?: string) => Promise<void>;

export async function administer(db: PoolClient, item: CollectionPolicySnapshot, actor: string, form: Form, withdraw: Withdraw) {
  if (form.action === 'refresh') {
    await db.query(`UPDATE exports SET status='queued', attempts=0, progress=0, failure=NULL, available_at=now()
      WHERE collection_id=$1 AND actor_id IS NULL`, [item.id]);
    return audit(db, actor, item.id, 'export-refresh', item.content_revision, null, {});
  }
  if (form.action === 'alphabet') {
    const change = await replaceMapping(db, item.id, form.character, form.entries, form.key);
    if (!change) throw new AdminError(422);
    return audit(db, actor, item.id, 'alphabet', item.policy_revision + 1, change.before, change.after);
  }
  if (form.action === 'policy' || form.action === 'archive') {
    const { country, region, public_level, registered_level } = item;
    const previous = { country, region, public_level, registered_level };
    const archive = form.action === 'archive';
    const next = archive ? previous : policy(form);
    // The locked Collection serializes public file switches and withdrawal.
    // A failed withdrawal aborts the transaction before visibility changes.
    if (public_level && (archive || !next.public_level)) await withdraw(item.id, db);
    await db.query(`UPDATE collections SET country=$2, region=$3, public_level=$4, registered_level=$5,
      media_generation=CASE WHEN public_level=1 AND ($6 OR $4::smallint=0) THEN gen_random_uuid() ELSE media_generation END,
      policy_revision=policy_revision+1, archived_at=CASE WHEN $6 THEN clock_timestamp() END WHERE id=$1`,
      [item.id, next.country, next.region, next.public_level, next.registered_level, archive]);
    return audit(db, actor, item.id, form.action, item.policy_revision + 1, previous, { ...next, archived: archive });
  }
  if (form.action !== 'metadata') throw new AdminError(422);
  const details = metadata(form);
  await db.query(`UPDATE collections SET name=$2, description=$3, kind=$4, icon=$5, language=$6,
    content_revision=content_revision+1, policy_revision=policy_revision+1 WHERE id=$1`,
    [item.id, details.name, details.description, details.kind, details.icon, details.language]);
  const { name, description, kind, icon, language } = item;
  await audit(db, actor, item.id, 'metadata', item.policy_revision + 1, { name, description, kind, icon, language }, details);
}
