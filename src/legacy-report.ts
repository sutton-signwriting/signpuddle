import { createHash } from 'node:crypto';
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

export class Report {
  collections = counts();
  entries = counts();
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

  invalid(entity: Entity, reason = 'invalid') {
    this[entity].source++;
    this.reject(entity, reason);
  }

  reject(entity: Entity, reason: string) {
    this[entity].rejected++;
    this.rejected++;
    if (reason === 'conflict') this.conflicts++;
    if (this.quarantine.length < 100) this.quarantine.push({ entity, row: this[entity].source, reason });
  }
}

type Checkpoint = { outcome: string; source_key: Buffer; digest: Buffer; revision: number };

export class Replay {
  private previous = new Map<string, Checkpoint>();
  constructor(readonly db: PoolClient, readonly mode: Mode, readonly report: Report) {}

  async load(cid: string) {
    const { rows } = await this.db.query<Checkpoint>(`
      SELECT outcome,source_key,digest,revision FROM migration_items WHERE collection_id=$1 AND source='sp20'`, [cid]);
    for (const item of rows) this.previous.set(item.source_key.toString('hex'), item);
  }

  get missing() { return this.previous.size; }

  seen(entity: Entity, id: unknown) {
    this.previous.delete(digest([entity, id]).toString('hex'));
  }

  decide(entity: 'collections' | 'entries' | 'grants', id: unknown, data: unknown,
    revision: number | undefined, current: unknown) {
    const key = digest([entity, id]);
    const hash = digest(data);
    const previous = this.previous.get(key.toString('hex'));
    this.previous.delete(key.toString('hex'));
    const totals = this.report[entity];
    totals.source++;
    if (previous?.outcome === 'zero' && revision === undefined) {
      revision = previous.revision;
      current = 0;
    }
    if (previous?.revision !== revision || (previous && !previous.digest.equals(digest(current)))) {
      this.report.reject(entity, 'conflict');
    } else if (previous?.digest.equals(hash)) {
      totals.skipped++;
      return { result: 'skipped' } as const;
    } else if (this.mode === 'reconcile') {
      this.report.reject(entity, 'difference');
    } else {
      totals.accepted++;
      if (this.mode !== 'apply') return { result: 'accepted' } as const;
      const save = async (cid: string, version: number) => {
        await this.db.query(`INSERT INTO migration_items(collection_id,entity,source_key,digest,revision,outcome)
          VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (source,collection_id,entity,source_key)
          DO UPDATE SET digest=excluded.digest,revision=excluded.revision,outcome=excluded.outcome`,
        [cid, entity, key, hash, version, entity === 'grants' && data === 0 ? 'zero' : 'accepted']);
      };
      return { result: 'accepted', save } as const;
    }
    return { result: 'rejected' } as const;
  }
}
