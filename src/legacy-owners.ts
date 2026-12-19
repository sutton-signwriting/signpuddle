import type { Row } from './legacy-snapshot.js';
import { digest, type Run } from './legacy-report.js';

export function historicalName(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim() && value.length <= 256 && !/[\0\ud800-\udfff]/u.test(value);
}

export function ownerCheckpoint(sgn: number, sid: number, provenance: string, username: string) {
  return digest(['sp20', sgn, sid, provenance, username]).toString('hex');
}

type Reference = { username: string; provenance: string };
type Prior = { id: string; owner_id: string | null; owners: (Reference & { sgn: number; sid: number; key: string })[] };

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
  return [...names.keys()].sort().map(username => ({ username, provenance: names.get(username)! }));
}

export function planOwners(run: Run, sgn: number, sid: number, rows: Row[], prior: Prior | undefined,
  checkpoint: Buffer | null | undefined, rejected: boolean) {
  const { report, db, mode } = run;
  const refs = references(sgn, sid, rows);
  const fingerprint = (id: string, owners: Reference[]) => digest(['sp20', sgn, sid, id, owners]);
  const key = digest(['entries', sid]);
  if (rejected) {
    report.owners.review++;
    return;
  }
  if (prior && (checkpoint || prior.owners.length)) {
    const misplaced = prior.owners.some(o => o.sgn !== sgn || o.sid !== sid || o.key !== key.toString('hex'));
    const stored = prior.owners.map(({ username, provenance }) => ({ username, provenance }))
      .sort((a, b) => a.username < b.username ? -1 : 1);
    if (misplaced || !checkpoint?.equals(fingerprint(prior.id, stored)) ||
        !refs || !checkpoint.equals(fingerprint(prior.id, refs))) {
      report.owners.review++;
      report.conflicts++;
      report.rejected++;
    } else if (prior.owner_id) report.owners.transferred++;
    else report.owners.skipped++;
    return;
  }
  if (prior?.owner_id) {
    report.owners.transferred++;
    return;
  }
  if (!refs?.length) {
    report.owners.review++;
    return;
  }
  if (mode === 'reconcile') {
    report.missing++;
    report.owners.review++;
    return;
  }
  report.owners.accepted++;
  if (mode !== 'apply') return;
  return async (cid: string, id: string) => {
    await db.query(`INSERT INTO legacy_entry_owners(entry_id,source,sgn,sid,source_key,username,provenance)
      SELECT $1,'sp20',$2,$3,$4,username,provenance FROM jsonb_to_recordset($5) AS r(username text,provenance text)`,
    [id, sgn, sid, key, JSON.stringify(refs)]);
    const result = await db.query(`UPDATE migration_items SET owner_digest=$3 WHERE source='sp20'
      AND collection_id=$1 AND entity='entries' AND source_key=$2 AND outcome='accepted' AND owner_digest IS NULL`,
    [cid, key, fingerprint(id, refs)]);
    if (result.rowCount !== 1) throw Error('Missing Entry checkpoint');
  };
}
