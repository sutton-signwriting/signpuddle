import { createHash } from 'node:crypto';
import { errors, jwtVerify } from 'jose';
import type { Pool, PoolClient } from 'pg';
import { digest } from './legacy-report.js';
import { isUuid } from './collections.js';

type Registration = { issuer: string; audience: string; key: CryptoKey };
type Binding = { id: string; principal_id: string; username: string; evidence: string };

async function resolve(db: PoolClient, binding: Binding) {
  // Lock policies in a stable order, then read pending rows from a fresh snapshot.
  const { rows } = await db.query<{ id: string }>(`SELECT c.id FROM collections c
    JOIN pending_grants g ON g.collection_id=c.id
    WHERE g.source='sp20' AND g.username=$1 AND g.disposition='pending'
      AND c.published AND c.archived_at IS NULL ORDER BY c.id FOR UPDATE OF c`, [binding.username]);
  for (const { id } of rows) {
    const { rows: [grant] } = await db.query(`SELECT g.level, m.digest FROM pending_grants g
      LEFT JOIN migration_items m ON m.collection_id=g.collection_id AND m.source=g.source
        AND m.entity='grants' AND m.source_key=$3 AND m.revision=g.revision AND m.outcome='accepted'
      WHERE g.collection_id=$1 AND g.source='sp20' AND g.username=$2 AND g.disposition='pending' FOR UPDATE OF g`,
    [id, binding.username, digest(['grants', binding.username])]);
    if (!grant) continue;
    const { rows: [prior] } = await db.query(`SELECT level,origin FROM collection_grants
      WHERE collection_id=$1 AND principal_id=$2`, [id, binding.principal_id]);
    const override = prior ? prior.origin !== 'legacy-claim' : !!(await db.query(
      'SELECT 1 FROM prior_grants WHERE collection_id=$1 AND principal_id=$2 LIMIT 1', [id, binding.principal_id])).rowCount;
    const result = !grant.digest?.equals(digest(grant.level)) ? 'mismatch' : override ? 'local-override' : 'applied';
    const level = result === 'applied' ? Math.max(grant.level, prior?.level ?? 0) : prior?.level ?? 0;
    const policy = (level: number) => ({ grant: { principal_id: binding.principal_id, level } });
    if (result === 'applied') {
      await db.query(`INSERT INTO collection_grants(collection_id,principal_id,level,origin)
        VALUES ($1,$2,$3,'legacy-claim') ON CONFLICT (collection_id,principal_id)
        DO UPDATE SET level=excluded.level, changed_at=clock_timestamp()`, [id, binding.principal_id, level]);
      // Advance only a matching import checkpoint. A local policy edit must still conflict.
      await db.query(`WITH changed AS (
        UPDATE collections SET policy_revision=policy_revision+1 WHERE id=$1 RETURNING policy_revision
      ) UPDATE migration_items SET revision=changed.policy_revision FROM changed
        WHERE collection_id=$1 AND source='sp20' AND entity='collections'
          AND revision=changed.policy_revision-1`, [id]);
    }
    await db.query(`UPDATE pending_grants SET disposition=$3
      WHERE collection_id=$1 AND source='sp20' AND username=$2`, [id, binding.username, result === 'applied' ? 'bound' : 'review']);
    await db.query(`INSERT INTO audit_events(operator_name,collection_id,action,revision,binding_id,old_policy,new_policy,result)
      SELECT session_user,id,'legacy-claim',policy_revision,$2,$3,$4,$5 FROM collections WHERE id=$1`,
    [id, binding.id, prior ? policy(prior.level) : null, policy(level), result]);
  }
}

async function verify(token: string, { key, issuer, audience }: Registration) {
  if (typeof token !== 'string' || token.length > 8192) return;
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

async function review(db: Pool | PoolClient, token: string, reason: string, binding?: string) {
  const digest = createHash('sha256').update(token).digest();
  await db.query(`INSERT INTO claim_reviews(delivery_digest,reason,binding_id)
    VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [digest, reason, binding]);
  return 'review';
}

async function transaction<T>(pool: Pool, run: (db: PoolClient) => Promise<T>) {
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    const result = await run(db);
    await db.query('COMMIT');
    return result;
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  } finally {
    db.release();
  }
}

// Called only by the synthetic provider. No HTTP route, CLI or runtime registration.
export function legacyClaims(pool: Pool, registration: Registration) {
  const { issuer } = registration;
  return {
    async backfill() {
      const { rows } = await pool.query<Binding>(`SELECT b.* FROM claim_bindings b WHERE issuer=$1 AND EXISTS (
        SELECT FROM pending_grants g WHERE g.source=b.source AND g.username=b.username AND disposition='pending'
      ) ORDER BY b.id`, [issuer]);
      for (const binding of rows) await transaction(pool, db => resolve(db, binding));
    },
    async deliver(token: string) {
      const claim = await verify(token, registration);
      if (!claim) return review(pool, token, 'invalid');
      const { sub, username, evidence } = claim;
      return transaction(pool, async db => {
        await db.query(`INSERT INTO principals(issuer,subject) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [issuer, sub]);
        await db.query(`INSERT INTO claim_bindings(issuer,source,username,principal_id,evidence)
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
        await resolve(db, binding);
        return 'accepted';
      });
    },
  };
}
