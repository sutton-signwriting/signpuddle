import type { Row } from './legacy-snapshot.js';
import { digest, sourceKey, type Replay } from './legacy-report.js';

export function historicalName(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim() && value.length <= 256 && !/[\0\ud800-\udfff]/u.test(value);
}

export function ownerCheckpoint(sgn: number, sid: number, provenance: string, username: string) {
  return digest(['sp20', sgn, sid, provenance, username]).toString('hex');
}

type Reference = { username: string; provenance: string };
export type ImportedOwnership = { id: string; owner_id: string | null; owners: (Reference & { sgn: number; sid: number; key: string })[] };

export const ownerReferencesSql = `ARRAY(SELECT json_build_object('username',username,'provenance',provenance,
        'sgn',sgn,'sid',sid,'key',encode(source_key,'hex')) FROM legacy_entry_owners WHERE entry_id=e.id)`;

// Each reviewed alias is explicit. Two different originals, or one malformed
// reference among good ones, make the entire set unsafe.
function references(sgn: number, sid: number, rows: Row[]) {
  const names = new Map<string, string>();
  let original;
  for (const { source, username, provenance, checkpoint } of rows) {
    if (source !== 'sp20' || !historicalName(username) ||
        (provenance !== 'spml-usr' && provenance !== 'reviewed') ||
        checkpoint !== ownerCheckpoint(sgn, sid, provenance, username)) return;
    if (provenance === 'spml-usr') {
      if (original && original !== username) return;
      original = username;
    }
    if (!names.has(username) || provenance === 'spml-usr') names.set(username, provenance);
  }
  return Array.from(names, ([username, provenance]) => ({ username, provenance }));
}

function ownerDigest(sgn: number, sid: number, id: string, owners: Reference[]) {
  return digest(['sp20', sgn, sid, id,
    owners.map(({ username, provenance }) => [username, provenance]).sort(([a], [b]) => a < b ? -1 : 1)]);
}

export function trustedOwners(sgn: number, sid: number, { id, owners }: ImportedOwnership, checkpoint: Buffer | null) {
  const key = sourceKey('entries', sid).toString('hex');
  return checkpoint !== null && owners.every(o => o.sgn === sgn && o.sid === sid && o.key === key) &&
    checkpoint.equals(ownerDigest(sgn, sid, id, owners));
}

type Plan = 'review' | 'skipped' | 'transferred' | 'conflict' | ((cid: string, id: string) => Promise<void>);

export function planOwners(replay: Replay, sgn: number, sid: number, rows: Row[], prior?: ImportedOwnership): Plan {
  const refs = references(sgn, sid, rows);
  const key = sourceKey('entries', sid);
  const checkpoint = replay.ownerDigest(key);
  if (prior && (checkpoint || prior.owners.length)) {
    if (!checkpoint || !trustedOwners(sgn, sid, prior, checkpoint) ||
        !refs || !checkpoint.equals(ownerDigest(sgn, sid, prior.id, refs))) return 'conflict';
    return prior.owner_id ? 'transferred' : 'skipped';
  }
  if (prior?.owner_id) return 'transferred';
  if (!refs?.length) return 'review';
  const { db } = replay.run;
  return async (cid: string, id: string) => {
    await db.query(`INSERT INTO legacy_entry_owners(entry_id,source,sgn,sid,source_key,username,provenance)
      SELECT $1,'sp20',$2,$3,$4,username,provenance FROM jsonb_to_recordset($5) AS r(username text,provenance text)`,
    [id, sgn, sid, key, JSON.stringify(refs)]);
    const result = await db.query(`UPDATE migration_items SET owner_digest=$3 WHERE source='sp20'
      AND collection_id=$1 AND entity='entries' AND source_key=$2 AND outcome='accepted' AND owner_digest IS NULL`,
    [cid, key, ownerDigest(sgn, sid, id, refs)]);
    if (result.rowCount !== 1) throw Error('Missing Entry checkpoint');
  };
}

export function reportOwners({ run: { report, mode } }: Replay, plan: Plan, rejected: boolean) {
  if (rejected || plan === 'conflict') report.owners.review++;
  else if (typeof plan !== 'function') report.owners[plan]++;
  else if (mode === 'reconcile') {
    report.missing++;
    report.owners.review++;
  } else {
    report.owners.accepted++;
    if (mode === 'apply') return plan;
  }
}
