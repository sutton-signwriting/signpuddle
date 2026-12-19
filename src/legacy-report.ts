import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { PoolClient } from 'pg';

export function digest(data: unknown) {
  // PostgreSQL jsonb may return keys in a different order.
  return createHash('sha256').update(JSON.stringify(data, (_, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map(k => [k, value[k]])) : value)).digest();
}

function counts() {
  return { source: 0, accepted: 0, skipped: 0, rejected: 0 };
}

type Entity = 'collections' | 'entries' | 'grants' | 'terms' | 'attachments' | 'catalogs';
export type Mode = 'apply' | 'dry-run' | 'reconcile';

export type Run = { db: PoolClient; source: DatabaseSync; mode: Mode; report: Report };

export class Report {
  collections = counts();
  entries = counts();
  owners = { accepted: 0, skipped: 0, review: 0, transferred: 0 };
  grants = counts();
  terms = counts();
  attachments = counts();
  catalogs = counts();
  verified = 0;
  pending = 0;
  policyReview = 0;
  rolledBack = 0;
  missing = 0;
  conflicts = 0;
  rejected = 0;
  quarantine: { entity: string; row: number; reason: string }[] = [];

  invalid(entity: Entity, reason = 'invalid', count = 1) {
    for (let i = 0; i < count; i++) {
      this[entity].source++;
      this.reject(entity, reason);
    }
  }

  classify(entity: Entity, mode: Mode, conflict: boolean, same: boolean): 'accepted' | 'skipped' | 'rejected' {
    this[entity].source++;
    if (conflict || (!same && mode === 'reconcile')) {
      this.reject(entity, conflict ? 'conflict' : 'difference');
      return 'rejected';
    }
    const result = same ? 'skipped' : 'accepted';
    this[entity][result]++;
    return result;
  }

  private reject(entity: Entity, reason: string) {
    this[entity].rejected++;
    this.rejected++;
    if (reason === 'conflict') this.conflicts++;
    this.quarantine.push({ entity, row: this[entity].source, reason });
  }
}

type Checkpoint = { entity: string; outcome: string; owner_digest: Buffer | null; source_key: Buffer; digest: Buffer; revision: number };

export function sourceKey(entity: Entity, id: unknown) {
  return digest([entity, id]);
}

// The importer and claim consumer must hash the same policy fields.
export const collectionPolicySql = `json_build_object('name',name,'description',description,'kind',kind,'icon',icon,'language',language,
      'country',country,'region',region,'public_level',public_level,'registered_level',registered_level,
      'review',policy_review)`;

export class Replay {
  private previous = new Map<string, Checkpoint>();
  constructor(readonly run: Run) {}

  async load(cid: string) {
    const { rows } = await this.run.db.query<Checkpoint>(`
      SELECT entity,outcome,source_key,digest,revision,owner_digest FROM migration_items WHERE collection_id=$1 AND source='sp20'`, [cid]);
    for (const item of rows) this.previous.set(item.source_key.toString('hex'), item);
  }

  ownerDigest(entryKey: Buffer) {
    return this.previous.get(entryKey.toString('hex'))?.owner_digest;
  }

  private untracked = 0;
  get missing() { return this.previous.size + this.untracked; }

  absent(entity: 'entries' | 'grants', id: unknown) {
    // An omitted identity with a checkpoint already contributes to missing.
    if (!this.previous.has(sourceKey(entity, id).toString('hex'))) this.untracked++;
  }

  seen(entity: Entity, id: unknown) {
    this.previous.delete(sourceKey(entity, id).toString('hex'));
  }

  decide(entity: 'collections' | 'entries' | 'grants', id: unknown, data: unknown,
    target?: { revision: number; current: unknown; blocked: boolean; published?: boolean }) {
    const key = sourceKey(entity, id);
    const hash = digest(data);
    const previous = this.previous.get(key.toString('hex'));
    this.previous.delete(key.toString('hex'));
    const { db, report, mode } = this.run;
    // Level zero is checkpointed without creating a pending grant.
    const zero = entity === 'grants' && previous?.outcome === 'zero' && !target;
    const invalidCheckpoint = previous && (previous.entity !== entity ||
      (entity === 'entries' && previous.outcome !== 'accepted'));
    const conflict = invalidCheckpoint || !zero && (!!target?.blocked || previous?.revision !== target?.revision ||
      (target?.published !== undefined && target.published !== (previous?.outcome !== 'partial')) ||
      (!!previous && !previous.digest.equals(digest(target?.current))));
    const result = report.classify(entity, mode, conflict, !!previous?.digest.equals(hash));
    if (result !== 'accepted' || mode !== 'apply') return { result };
    const save = async (cid: string, version: number) => {
      await db.query(`INSERT INTO migration_items(collection_id,entity,source_key,digest,revision,outcome)
        VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (source,collection_id,entity,source_key)
        DO UPDATE SET digest=excluded.digest,revision=excluded.revision,outcome=excluded.outcome`,
      [cid, entity, key, hash, version, entity === 'grants' && data === 0 ? 'zero' : 'accepted']);
    };
    return { result, save };
  }
}
