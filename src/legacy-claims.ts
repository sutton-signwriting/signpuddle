import { transaction } from './transaction.js';
import { createHash } from 'node:crypto';
import { errors, jwtVerify } from 'jose';
import type { Pool, PoolClient } from 'pg';
import { collectionPolicySql, digest, sourceKey } from './legacy-report.js';
import { isUuid } from './collections.js';
import { httpsOrigin } from './login.js';

type Registration = { issuer: string; audience: string; key: CryptoKey };
type Binding = { id: string; principal_id: string; username: string; evidence: string };

async function resolve(db: PoolClient, binding: Binding) {
  // Lock policies in a stable order, then read pending rows from a fresh snapshot.
  const { rows } = await db.query<{ id: string; legacy_sgn: number; current: object }>(`
    SELECT c.id,c.legacy_sgn,${collectionPolicySql} AS current FROM collections c
    JOIN pending_grants g ON g.collection_id=c.id
    WHERE g.source='sp20' AND g.username=$1 AND g.disposition='pending'
      AND c.published AND c.archived_at IS NULL ORDER BY c.id FOR UPDATE OF c`, [binding.username]);
  if (!rows.length) return;
  const { rows: names } = await db.query<{ username: string }>(`SELECT username FROM claim_bindings
    WHERE principal_id=$1 AND source='sp20'`, [binding.principal_id]);
  const usernames = names.map(row => row.username);
  const keys = usernames.map(username => sourceKey('grants', username));
  for (const { id, legacy_sgn, current } of rows) {
    const { rows: grants } = await db.query<{
      username: string; disposition: string; level: number; digest: Buffer | null;
    }>(`SELECT g.username,g.disposition,g.level,m.digest FROM pending_grants g
      JOIN unnest($2::text[], $3::bytea[]) AS claimed(username,source_key) ON claimed.username=g.username
      LEFT JOIN migration_items m ON m.collection_id=g.collection_id AND m.source=g.source
        AND m.entity='grants' AND m.source_key=claimed.source_key AND m.revision=g.revision AND m.outcome='accepted'
      WHERE g.collection_id=$1 AND g.source='sp20' AND g.disposition IN ('pending','bound') FOR UPDATE OF g`,
    [id, usernames, keys]);
    const valid = grants.filter(grant => grant.digest?.equals(digest(grant.level)));
    const trigger = grants.find(grant => grant.username === binding.username && grant.disposition === 'pending');
    if (!trigger) continue;
    const { rows: [prior] } = await db.query(`SELECT level FROM collection_grants
      WHERE collection_id=$1 AND principal_id=$2`, [id, binding.principal_id]);
    const result = valid.includes(trigger) ? 'applied' : 'mismatch';
    const level = result === 'applied' ? Math.max(prior?.level ?? 0, ...valid.map(g => g.level)) : prior?.level ?? 0;
    const policy = (level: number) => ({ grant: { principal_id: binding.principal_id, level } });
    if (result === 'applied') {
      await db.query(`INSERT INTO collection_grants(collection_id,principal_id,level,origin)
        VALUES ($1,$2,$3,'legacy-claim') ON CONFLICT (collection_id,principal_id)
        DO UPDATE SET level=excluded.level, origin=excluded.origin, grantor_id=NULL, changed_at=clock_timestamp()
        WHERE collection_grants.level < excluded.level`, [id, binding.principal_id, level]);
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
    await db.query(`INSERT INTO audit_events(operator_name,collection_id,action,revision,binding_id,old_policy,new_policy,result)
      SELECT session_user,id,'legacy-claim',policy_revision,$2,$3,$4,$5 FROM collections WHERE id=$1`,
    [id, binding.id, prior ? policy(prior.level) : null, policy(level), result]);
  }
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
        SELECT FROM pending_grants g WHERE g.source=b.source AND g.username=b.username AND disposition='pending'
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
        const { rows: [binding] } = await db.query<Binding & { subject: string }>(`SELECT b.*, p.subject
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
