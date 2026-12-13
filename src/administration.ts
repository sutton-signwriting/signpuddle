import { replaceMapping } from './alphabet.js';
import type { Authority } from './session-store.js';
import { isUuid } from './collections.js';
import type { Pool, PoolClient } from 'pg';
import { levels, validPlace } from './policy.js';

export class AdminError extends Error {
  constructor(readonly status: number, readonly lastAdmin = false) { super(); }
}

type Form = Record<string, string>;

export const kinds = ['dictionary', 'literature', 'encyclopedia'];
export const icons = ['📘', '📚', '🌐'];

export function metadata(form: Form) {
  const name = form.name?.trim();
  const language = form.language?.trim();
  const { kind, icon, description = '' } = form;
  if (!name || name.length > 200 || !language || language.length > 100 || /\p{Cc}/u.test(language) ||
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
  id: string; require_site_grant: boolean; content_revision: number; policy_revision: number; level: number; grants: { principal_id: string; level: number }[] | null;
};

export async function loadPolicy(db: Pool | PoolClient, cid: string, actor: string, includeGrants = false) {
  // A demotion must not expose grants from a newer snapshot.
  const { rows: [item] } = await db.query<CollectionPolicySnapshot>(`
    SELECT c.*, a.level, CASE WHEN $3 AND a.level=$4 THEN ARRAY(
      SELECT json_build_object('principal_id', principal_id, 'level', level)
      FROM collection_grants WHERE collection_id=c.id ORDER BY principal_id
    ) END AS grants,
    CASE WHEN $3 AND a.level=$4 THEN ARRAY(
      SELECT json_build_object('key', character_key, 'ids', array_agg(entry_id ORDER BY ordinal))
      FROM alphabet_mappings m JOIN active_entries e ON m.entry_id=e.id
      WHERE m.collection_id=c.id AND e.sign IS NOT NULL GROUP BY character_key ORDER BY character_key
    ) END AS mappings
    FROM collections c JOIN collection_access($2) a USING (id)
    WHERE c.id=$1`, [cid, actor, includeGrants, levels.admin]);
  return item as CollectionPolicySnapshot | undefined;
}

export async function lockPolicy(db: PoolClient, previous: CollectionPolicySnapshot, actor: string, revision: string) {
  await db.query('SELECT id FROM collections WHERE id=$1 FOR UPDATE', [previous.id]);
  // Use a new snapshot for grants after waiting behind another administrator.
  const item = await loadPolicy(db, previous.id, actor);
  if (!item) throw new AdminError(404);
  if (String(item.policy_revision) !== revision || item.policy_revision !== previous.policy_revision ||
      item.country !== previous.country || item.region !== previous.region) throw new AdminError(409);
  return item;
}

export async function changeGrant(db: PoolClient, item: CollectionPolicySnapshot, actor: string,
  target: string, level: number, action: string, authority: Authority) {
  const { rows: [prior] } = await db.query(`
    SELECT principal_id, level FROM collection_grants WHERE collection_id=$1 AND principal_id=$2
  `, [item.id, target]);
  if (prior?.level === levels.admin && level < levels.admin) {
    const admins = await db.query(`
      SELECT 1 FROM collection_grants g JOIN principals p ON p.id=g.principal_id
      ${authority.mode === 'local' ? 'JOIN local_accounts a ON a.principal_id=p.id AND a.enabled' : ''}
      WHERE g.collection_id=$1 AND g.level=$3 AND g.principal_id<>$2 AND p.issuer=$4
    `, [item.id, target, levels.admin, authority.issuer]);
    if (!admins.rowCount) throw new AdminError(409, true);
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

export async function administer(db: PoolClient, item: CollectionPolicySnapshot, actor: string, authority: Authority, form: Form, withdraw: Withdraw) {
  requireLevel(item, ['metadata', 'refresh'].includes(form.action) ? levels.manage : levels.admin);
  if (form.action === 'refresh') {
    if (!item.public_level) throw new AdminError(422);
    await db.query(`UPDATE exports SET status='queued', attempts=0, progress=0, failure=NULL, available_at=now()
      WHERE collection_id=$1 AND actor_id IS NULL AND status <> 'running'`, [item.id]);
    return audit(db, actor, item.id, 'export-refresh', item.content_revision, null, {});
  }
  if (form.action === 'alphabet') {
    const change = await replaceMapping(db, item.id, form.character, form.entries);
    if (!change) throw new AdminError(422);
    return audit(db, actor, item.id, 'alphabet', item.policy_revision + 1, change.before, change.after);
  }
  if (form.action === 'grant') {
    if (!form.account || !isUuid(form.account) || !/^[0-5]$/.test(form.level)) throw new AdminError(422);
    const target = await db.query('SELECT id FROM principals WHERE id=$1 AND issuer=$2', [form.account, authority.issuer]);
    if (!target.rowCount) throw new AdminError(422);
    return changeGrant(db, item, actor, target.rows[0].id, Number(form.level), 'grant', authority);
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
