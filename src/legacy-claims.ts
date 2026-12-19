import { ownerReferencesSql, trustedOwners, type ImportedOwnership } from './legacy-owners.js';
import { transaction } from './transaction.js';
import { createHash } from 'node:crypto';
import { errors, jwtVerify } from 'jose';
import type { Pool, PoolClient } from 'pg';
import { collectionPolicySql, digest, sourceKey } from './legacy-report.js';
import { isUuid } from './collections.js';
import { httpsOrigin } from './login.js';

type Registration = { issuer: string; audience: string; key: CryptoKey };
type Binding = { id: string; principal_id: string; username: string };
type Collection = { id: string; legacy_sgn: number; current: object };

// Discover candidates before taking Collection locks, then recheck under the Entry lock.
const unclaimedEntry = `e.owner_id IS NULL AND e.deleted_at IS NULL
  AND NOT EXISTS (SELECT FROM legacy_entry_transfers WHERE entry_id=e.id)`;

const pendingRights = `
  SELECT collection_id,source,username FROM pending_grants WHERE disposition='pending'
  UNION ALL
  SELECT e.collection_id,o.source,o.username FROM legacy_entry_owners o JOIN entries e ON e.id=o.entry_id
    WHERE ${unclaimedEntry}`;

async function resolve(db: PoolClient, binding: Binding) {
  // Lock policies in a stable order, then read pending rows from a fresh snapshot.
  const { rows } = await db.query<Collection>(`
    SELECT c.id,c.legacy_sgn,${collectionPolicySql} AS current FROM collections c
    WHERE c.published AND c.archived_at IS NULL AND c.id IN (
      SELECT collection_id FROM (${pendingRights}) rights WHERE source='sp20' AND username=$1
    ) ORDER BY c.id FOR UPDATE OF c`, [binding.username]);
  if (!rows.length) return;
  await restoreGrants(db, binding, rows);
  for (const collection of rows) await transferEntries(db, binding, collection);
}

async function transferEntries(db: PoolClient, binding: Binding, collection: Collection) {
  const { rows } = await db.query<ImportedOwnership & { legacy_sid: number; owner_digest: Buffer | null }>(`
    SELECT e.id,e.legacy_sid,e.owner_id,m.owner_digest,
      ${ownerReferencesSql} AS owners
    FROM entries e JOIN legacy_entry_owners o ON o.entry_id=e.id
    JOIN migration_items m ON m.collection_id=e.collection_id AND m.source=o.source
      AND m.entity='entries' AND m.source_key=o.source_key AND m.outcome='accepted'
    WHERE e.collection_id=$1 AND o.source='sp20' AND o.username=$2
      AND ${unclaimedEntry}
    ORDER BY e.id FOR UPDATE OF e`, [collection.id, binding.username]);
  const ids = rows.filter(entry => trustedOwners(collection.legacy_sgn, entry.legacy_sid, entry, entry.owner_digest))
    .map(entry => entry.id);
  if (!ids.length) return;
  await db.query(`WITH changed AS (
      UPDATE entries SET owner_id=$2 WHERE id=ANY($1::uuid[]) RETURNING id,revision
    ), transferred AS (
      INSERT INTO legacy_entry_transfers(entry_id,binding_id,revision)
      SELECT id,$3,revision FROM changed RETURNING *
    ) INSERT INTO audit_events(operator_name,collection_id,action,revision,binding_id,new_policy)
      SELECT session_user,$4,'legacy-claim',revision,binding_id,
        jsonb_build_object('entry_id',entry_id,'owner_id',$2::uuid) FROM transferred`,
  [ids, binding.principal_id, binding.id, collection.id]);
}

async function restoreGrants(db: PoolClient, binding: Binding, rows: Collection[]) {
  const { rows: names } = await db.query<Binding>(`SELECT id,principal_id,username FROM claim_bindings
    WHERE principal_id=$1 AND source='sp20' ORDER BY id`, [binding.principal_id]);
  const usernames = names.map(row => row.username);
  const keys = usernames.map(username => sourceKey('grants', username));
  for (const collection of rows) {
    const { rows: grants } = await db.query<{
      username: string; disposition: string; level: number; digest: Buffer | null;
    }>(`SELECT g.username,g.disposition,g.level,m.digest FROM pending_grants g
      JOIN unnest($2::text[], $3::bytea[]) AS claimed(username,source_key) ON claimed.username=g.username
      LEFT JOIN migration_items m ON m.collection_id=g.collection_id AND m.source=g.source
        AND m.entity='grants' AND m.source_key=claimed.source_key AND m.revision=g.revision AND m.outcome='accepted'
      WHERE g.collection_id=$1 AND g.source='sp20' AND g.disposition IN ('pending','bound') FOR UPDATE OF g`,
    [collection.id, usernames, keys]);
    const valid = grants.filter(grant => grant.digest?.equals(digest(grant.level)));
    const trigger = grants.find(grant => grant.username === binding.username && grant.disposition === 'pending');
    if (!trigger) continue;
    const { rows: [prior] } = await db.query<{ level: number }>(`SELECT level FROM collection_grants
      WHERE collection_id=$1 AND principal_id=$2`, [collection.id, binding.principal_id]);
    if (!valid.includes(trigger)) {
      await recordGrant(db, collection, binding, prior?.level, 'mismatch');
      continue;
    }
    const level = valid.reduce((highest, grant) => Math.max(highest, grant.level), prior?.level ?? 0);
    await recordGrant(db, collection, binding, prior?.level, level);

    // Proof may predate import. Consume every pending name ranked here before
    // a later administrator change can be reversed by ordinary backfill.
    const pending = new Set(valid.filter(g => g.disposition === 'pending').map(g => g.username));
    for (const name of names) {
      if (name.id !== binding.id && pending.has(name.username)) {
        await recordGrant(db, collection, name, level, level);
      }
    }
  }
}

async function recordGrant(db: PoolClient, { id, legacy_sgn, current }: Collection, binding: Binding,
  prior: number | undefined, restored: number | 'mismatch') {
  const result = restored === 'mismatch' ? 'mismatch' : 'applied';
  const level = restored === 'mismatch' ? prior ?? 0 : restored;
  if (result === 'applied') {
    if (level > (prior ?? 0)) {
      await db.query(`INSERT INTO collection_grants(collection_id,principal_id,level,origin)
        VALUES ($1,$2,$3,'legacy-claim') ON CONFLICT (collection_id,principal_id)
        DO UPDATE SET level=excluded.level, origin=excluded.origin, grantor_id=NULL, changed_at=clock_timestamp()`,
      [id, binding.principal_id, level]);
    }
    // Advance only a matching import checkpoint. A local policy edit must still conflict.
    await db.query(`WITH changed AS (
      UPDATE collections SET policy_revision=policy_revision+1 WHERE id=$1 RETURNING policy_revision
    ) UPDATE migration_items SET revision=changed.policy_revision FROM changed
      WHERE collection_id=$1 AND source='sp20' AND entity='collections'
        AND outcome='accepted' AND source_key=$2 AND digest=$3 AND revision=changed.policy_revision-1`,
    [id, sourceKey('collections', legacy_sgn), digest(current)]);
  }
  await db.query(`UPDATE pending_grants SET disposition=$3
    WHERE collection_id=$1 AND source='sp20' AND username=$2`, [id, binding.username, result === 'applied' ? 'bound' : 'review']);
  const policy = (level: number) => ({ grant: { principal_id: binding.principal_id, level } });
  await db.query(`INSERT INTO audit_events(operator_name,collection_id,action,revision,binding_id,old_policy,new_policy,result)
    SELECT session_user,id,'legacy-claim',policy_revision,$2,$3,$4,$5 FROM collections WHERE id=$1`,
  [id, binding.id, prior ? policy(prior) : null, policy(level), result]);
}

async function verify(token: string, { key, issuer, audience }: Registration) {
  if (token.length > 8192) return;
  try {
    const { payload } = await jwtVerify(token, key, {
      algorithms: ['RS256'], typ: 'sp20-claim+jwt', issuer, audience,
      requiredClaims: ['iat', 'exp'], maxTokenAge: '2 minutes',
    });
    const { sub, username, evidence } = payload;
    if (payload.aud !== audience || payload.source !== 'sp20' || payload.verified !== true ||
        typeof sub !== 'string' || !isUuid(sub) || typeof username !== 'string' || !username.trim() ||
        username.length > 256 || /[\0\ud800-\udfff]/u.test(username) ||
        typeof evidence !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(evidence)) return;
    return { sub, username, evidence };
  } catch (error) {
    if (!(error instanceof errors.JOSEError)) throw error;
  }
}

async function review(db: Pool | PoolClient, token: unknown, reason: 'invalid' | 'conflict', binding?: string) {
  const fingerprint = typeof token === 'string'
    ? createHash('sha256').update(token).digest()
    : digest([typeof token, token]);
  await db.query(`INSERT INTO claim_reviews(delivery_digest,reason,binding_id)
    VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [fingerprint, reason, binding]);
  return 'review';
}

// Called only by the synthetic provider. No HTTP route, CLI or runtime registration.
export function legacyClaims(pool: Pool, { issuer, audience, key }: Registration) {
  if (!httpsOrigin(issuer) || !audience.trim()) throw Error('Invalid claim registration');
  return {
    async backfill() {
      const { rows } = await pool.query<Binding>(`SELECT b.* FROM claim_bindings b WHERE issuer=$1 AND EXISTS (
        SELECT FROM (${pendingRights}) r WHERE r.source=b.source AND r.username=b.username
      ) ORDER BY b.id`, [issuer]);
      for (const binding of rows) await transaction(pool, db => resolve(db, binding));
    },
    async deliver(token: unknown) {
      if (typeof token !== 'string') return review(pool, token, 'invalid');
      const claim = await verify(token, { issuer, audience, key });
      if (!claim) return review(pool, token, 'invalid');
      const { sub, username, evidence } = claim;
      return transaction(pool, async db => {
        await db.query(`INSERT INTO principals(issuer,subject) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [issuer, sub]);
        const inserted = await db.query(`INSERT INTO claim_bindings(issuer,source,username,principal_id,evidence)
          SELECT issuer,'sp20',$3,id,$4 FROM principals WHERE issuer=$1 AND subject=$2 ON CONFLICT DO NOTHING`,
        [issuer, sub, username, evidence]);
        // Read again after waiting on either unique constraint, including concurrent delivery.
        const { rows: [binding] } = await db.query<Binding & { subject: string; evidence: string }>(`SELECT b.*, p.subject
          FROM claim_bindings b JOIN principals p ON p.id=b.principal_id
          WHERE b.issuer=$1 AND b.source='sp20' AND (b.username=$2 OR b.evidence=$3)
          ORDER BY (b.username=$2) DESC LIMIT 1`, [issuer, username, evidence]);
        if (binding.username !== username || binding.subject !== sub || binding.evidence !== evidence) {
          return review(db, token, 'conflict', binding.id);
        }
        if (inserted.rowCount) await resolve(db, binding);
        return 'accepted';
      });
    },
  };
}
