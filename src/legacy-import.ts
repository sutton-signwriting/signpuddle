import { planOwners, reportOwners } from './legacy-owners.js';
import { publishedContent, recordPublication } from './entry-history.js';
import { importCatalogs } from './legacy-catalogs.js';
import type { DatabaseSync } from 'node:sqlite';
import { checkStorage, publishMedia, withdrawal } from './media-publication.js';
import { Attachments, type Storage } from './legacy-media.js';
import type { PoolClient, Pool } from 'pg';
import { AdminError } from './administration.js';
import { collection, entry, group, positive, readCollection, readGrants, orphanOwners, type Row } from './legacy-snapshot.js';
import { Report, Replay, type Mode, type Run } from './legacy-report.js';

async function importGrants(replay: Replay, cid: string, grants: Row[]) {
  const { db, report, mode } = replay.run;
  const current = new Map();
  if (cid) {
    const { rows } = await db.query(`SELECT username,revision,disposition,level FROM pending_grants
      WHERE collection_id=$1 AND source='sp20' ${mode === 'apply' ? 'FOR UPDATE' : ''}`, [cid]);
    for (const row of rows) current.set(row.username, row);
  }
  let changed = false;
  const mappings = group(grants, 'user');
  for (const [user, grant] of current) {
    if (grant.disposition === 'pending' && !mappings.has(user)) replay.absent('grants', user);
  }
  for (const [user, rows] of mappings) {
    const { security } = rows[0];
    if (typeof user !== 'string' || !user.trim() || user.length > 256 || user.includes('\0') ||
        rows.length !== 1 || typeof security !== 'number' || security < 0 || security > 5) {
      report.invalid('grants', rows.length > 1 ? 'duplicate' : 'invalid', rows.length);
      replay.seen('grants', user);
      continue;
    }
    const prior = current.get(user);
    const { save } = replay.decide('grants', user, security,
      prior && { revision: prior.revision, current: prior.level, blocked: prior.disposition !== 'pending' &&
        !(prior.disposition === 'bound' && prior.level === security) });
    if (!save) continue;
    changed = true;
    if (security) {
      const { rows: [pending] } = await db.query(`INSERT INTO pending_grants(collection_id,source,username,level)
        VALUES ($1,'sp20',$2,$3) ON CONFLICT (collection_id,source,username)
        DO UPDATE SET level=excluded.level,revision=pending_grants.revision+1 RETURNING revision`, [cid, user, security]);
      await save(cid, pending.revision);
    } else {
      if (prior) await db.query("DELETE FROM pending_grants WHERE collection_id=$1 AND source='sp20' AND username=$2", [cid, user]);
      await save(cid, (prior?.revision ?? 0) + 1);
    }
  }
  return changed;
}

async function importEntries(replay: Replay, cid: string, sgn: number, rows: ReturnType<typeof readCollection>, storage: Storage) {
  const { db, report, mode } = replay.run;
  const existing = new Map();
  if (cid) {
    const { rows } = await db.query(`SELECT e.id,legacy_sid,revision,deleted_at,owner_id,
      ARRAY(SELECT json_build_object('username',username,'provenance',provenance,
        'sgn',sgn,'sid',sid,'key',encode(source_key,'hex')) FROM legacy_entry_owners WHERE entry_id=e.id) AS owners,
      json_build_object('data',json_build_object('sign',sign,'signtext',signtext,'text',e.text,'source',source,
        'detail',detail,'attribution',attribution,
        'created_at',to_char(e.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
        'updated_at',to_char(e.updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
        'spellings',ARRAY(SELECT term FROM terms WHERE entry_id=e.id ORDER BY ordinal),
        'languages',ARRAY(SELECT language FROM terms WHERE entry_id=e.id ORDER BY ordinal)),
        'attachments',ARRAY(SELECT json_build_object('attachment',legacy_attachment,'size',size,'filename',filename,
          'mime',mime,'sha256',encode(sha256,'hex')) FROM media WHERE entry_id=e.id AND legacy_attachment IS NOT NULL
          ORDER BY legacy_attachment COLLATE "C")) AS current
      FROM entries e WHERE collection_id=$1 AND legacy_sid IS NOT NULL ${mode === 'apply' ? 'FOR UPDATE OF e' : ''}`, [cid]);
    for (const row of rows) existing.set(row.legacy_sid, row);
  }
  let changed = false;
  let backfilled = false;
  const { owners } = rows;
  const bySid = group(rows.entries, 'sid');
  for (const sid of owners.keys()) if (bySid.get(sid)?.length !== 1) report.owners.review++;
  for (const sid of existing.keys()) if (!bySid.has(sid)) replay.absent('entries', sid);
  for (const entity of ['terms', 'attachments'] as const) {
    for (const [sid, children] of rows[entity]) {
      if (bySid.get(sid)?.length !== 1) report.invalid(entity, 'ambiguous-parent', children.length);
    }
  }
  for (const row of rows.entries) {
    const files = rows.attachments.get(row.sid) ?? [];
    const media = new Attachments(storage, replay.run, cid);
    try {
      const terms = rows.terms.get(row.sid) ?? [];
      const duplicate = bySid.get(row.sid)!.length > 1;
      const before = existing.get(row.sid);
      let data, attachments;
      try {
        if (duplicate) throw new AdminError(422);
        data = entry(row, terms);
        attachments = await media.validate(sgn, Number(row.sid), files, before?.id);
      } catch (error) {
        if (!(error instanceof AdminError)) throw error;
        if (!duplicate) {
          report.invalid('attachments', 'invalid', files.length);
          report.invalid('terms', 'invalid', terms.length);
        }
        if (!duplicate && owners.has(row.sid)) report.owners.review++;
        replay.seen('entries', row.sid);
        report.invalid('entries', duplicate ? 'duplicate' : 'invalid');
        continue;
      }
      report.terms.source += terms.length;
      report.attachments.source += files.length;
      const plan = planOwners(replay, sgn, Number(row.sid), owners.get(row.sid) ?? [], before);
      const { save: store, result } = replay.decide('entries', row.sid, { data, attachments },
        before && { revision: before.revision, current: before.current,
          blocked: !!before.deleted_at || plan === 'conflict' });
      report.terms[result] += terms.length;
      report.attachments[result] += files.length;
      const saveOwners = reportOwners(replay, plan, result === 'rejected');
      if (!store) {
        if (saveOwners) {
          await saveOwners(cid, before.id);
          backfilled = true;
        }
        continue;
      }
      changed = true;
      const previous = before && await publishedContent(db, before.id);
      const args = [cid, row.sid, data.sign, data.signtext, data.text, data.source, data.detail, data.attribution,
        data.created_at, data.updated_at];
      const { rows: [saved] } = await db.query(before
        ? `UPDATE entries SET sign=$3,signtext=$4,text=$5,source=$6,detail=$7,attribution=$8,created_at=$9,
            updated_at=$10,revision=revision+1 WHERE collection_id=$1 AND legacy_sid=$2 RETURNING id,revision`
        : `INSERT INTO entries (collection_id,legacy_sid,sign,signtext,text,source,detail,attribution,created_at,updated_at)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id,revision`, args);
      if (before) await db.query('DELETE FROM terms WHERE entry_id=$1', [saved.id]);
      await db.query(`INSERT INTO terms (entry_id,ordinal,term,language)
        SELECT $1,ordinal,term,language FROM unnest($2::text[],$3::text[]) WITH ORDINALITY AS t(term,language,ordinal)`,
      [saved.id, data.spellings, data.languages]);
      const mediaChanged = await media.save(saved.id);
      await recordPublication(db, saved, previous, { imported: true, mediaChanged });
      await store(cid, saved.revision);
      await saveOwners?.(cid, saved.id);
    } finally {
      await media.discard();
    }
  }
  return { changed, backfilled };
}

async function importCollection(run: Run, sgn: number, grants: Row[], storage: Storage) {
  const { db, source, mode, report } = run;
  const apply = mode === 'apply';
  const rows = readCollection(source, sgn);
  // Reserve source keys independently of publication. Even rejected rows
  // must prevent a bare bookmark from selecting another Collection.
  if (apply) {
    const ids = rows.entries.map(row => row.sid).filter(positive);
    await db.query(`INSERT INTO legacy_entry_keys(sgn, sid, ambiguous)
      SELECT $1, sid, count(*) > 1 FROM unnest($2::integer[]) AS keys(sid) GROUP BY sid
      ON CONFLICT (sid, sgn) DO UPDATE SET ambiguous=excluded.ambiguous
      WHERE legacy_entry_keys.ambiguous<>excluded.ambiguous`, [sgn, ids]);
  }
  if (apply && rows.attachments.size) {
    if (!storage.target) throw Error();
    await checkStorage(db, storage.target);
  }
  function rejectChildren() {
    report.owners.review += rows.owners.size;
    report.invalid('entries', 'parent', rows.entries.length);
    report.invalid('grants', 'parent', grants.length);
    for (const terms of rows.terms.values()) report.invalid('terms', 'parent', terms.length);
    for (const files of rows.attachments.values()) report.invalid('attachments', 'parent', files.length);
  }
  if (rows.collections.length !== 1) {
    report.invalid('collections', 'duplicate', rows.collections.length);
    if (!rows.collections.length) report.missing++;
    return rejectChildren();
  }
  let details;
  try { details = collection(rows.collections[0]); }
  catch (error) {
    if (!(error instanceof AdminError)) throw error;
    report.invalid('collections');
    return rejectChildren();
  }
  if (details.review) report.policyReview++;
  const start = report.rejected;
  const replay = new Replay(run);
  await db.query(apply ? 'BEGIN' : 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  if (apply) await db.query('SELECT pg_advisory_xact_lock(1720,$1)', [sgn]);
  const { rows: [prior] } = await db.query(`SELECT id,policy_revision,published,archived_at,public_level,
    json_build_object('name',name,'description',description,'kind',kind,'icon',icon,'language',language,
      'country',country,'region',region,'public_level',public_level,'registered_level',registered_level,
      'review',policy_review) AS current FROM collections
    WHERE legacy_sgn=$1 ${apply ? 'FOR UPDATE' : ''}`, [sgn]);
  let cid = prior?.id;
  if (cid) await replay.load(cid);
  const { save } = replay.decide('collections', sgn, details, prior && {
    revision: prior.policy_revision, current: prior.current, blocked: !!prior.archived_at, published: prior.published,
  });
  if (report.rejected > start && mode !== 'reconcile') {
    await db.query('ROLLBACK');
    return rejectChildren();
  }
  if (save) {
    const args = [sgn, details.name, details.description, details.kind, details.icon,
      details.language, details.country, details.region, details.public_level, details.registered_level, details.review];
    const { rows: [item] } = await db.query(prior
      ? `UPDATE collections SET name=$2,description=$3,kind=$4,icon=$5,language=$6,country=$7,region=$8,
          public_level=$9,registered_level=$10,policy_review=$11,policy_revision=policy_revision+1
          WHERE legacy_sgn=$1 RETURNING id,policy_revision`
      : `INSERT INTO collections (legacy_sgn,name,description,kind,icon,language,country,region,public_level,registered_level,policy_review)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id,policy_revision`, args);
    cid = item.id;
    await save(cid, item.policy_revision);
  }
  const entries = await importEntries(replay, cid, sgn, rows, storage);
  const changed = await importGrants(replay, cid, grants) || entries.changed || !!save;
  report.missing += replay.missing;
  const complete = report.rejected === start && !replay.missing;
  if (!complete && prior?.published) {
    if (changed || entries.backfilled) report.rolledBack++;
    await db.query('ROLLBACK');
    return;
  }
  if (mode === 'reconcile' && prior && !prior.published) report.missing++;
  const publish = apply && (changed || (complete && !prior?.published));
  if (publish) {
    const withdraw = prior?.published && prior.public_level && (!details.public_level || rows.attachments.size);
    if (withdraw) await withdrawal(storage.target, async () => {})(cid, db);
    await db.query(`UPDATE collections SET published=$2,content_revision=content_revision+1,
      media_generation=CASE WHEN $3 THEN gen_random_uuid() ELSE media_generation END WHERE id=$1`, [cid, complete, !!withdraw]);
    await db.query(`UPDATE migration_items SET outcome=$2
      WHERE collection_id=$1 AND entity='collections' AND source='sp20'`, [cid, complete ? 'accepted' : 'partial']);
  }
  if (publish || entries.backfilled) {
    const policy = ({ country, region, public_level, registered_level }: typeof details, published: boolean) =>
      ({ country, region, public_level, registered_level, published });
    await db.query(`INSERT INTO audit_events(operator_name,collection_id,action,revision,old_policy,new_policy)
      SELECT session_user,id,'legacy-import',content_revision,$2,$3 FROM collections WHERE id=$1`,
    [cid, prior ? policy(prior.current, prior.published) : null, policy(details, complete)]);
  }
  await db.query('COMMIT');
  if (apply && complete && rows.attachments.size) return cid as string;
}

export async function migrate(pool: Pool, db: PoolClient, source: DatabaseSync, selection: number | undefined, mode: Mode, storage: Storage) {
  const report = new Report();
  const run = { db, report, mode, source };
  const grants = readGrants(source, selection);
  const numbers = new Set<number>();
  if (selection) numbers.add(selection);
  else {
    for (const table of ['collections', 'entries', 'terms', 'attachments'] as const) {
      const valid = "typeof(sgn)='integer' AND sgn BETWEEN 1 AND 2147483647";
      const invalid = source.prepare(`SELECT count(*) AS n FROM ${table} WHERE NOT (${valid})`).get();
      report.invalid(table, 'invalid-sgn', Number(invalid!.n));
      for (const row of source.prepare(`SELECT DISTINCT sgn FROM ${table} WHERE ${valid} ORDER BY sgn`).all()) {
        numbers.add(Number(row.sgn));
      }
    }
  }
  for (const sgn of numbers) {
    const tag = 'sgn' + sgn;
    const cid = await importCollection(run, sgn, grants.get(tag) ?? [], storage);
    if (cid) await publishMedia(pool, storage.target!, cid);
    grants.delete(tag);
    const { rows: [total] } = await db.query(`SELECT count(*)::integer AS n FROM pending_grants g
      JOIN collections c ON c.id=g.collection_id WHERE c.legacy_sgn=$1 AND g.source='sp20' AND disposition='pending'`, [sgn]);
    report.pending += total.n;
  }
  if (!selection) report.owners.review += orphanOwners(source, numbers);
  for (const rows of grants.values()) report.invalid('grants', 'orphan', rows.length);
  if (!selection && mode === 'reconcile') {
    const { rows } = await db.query(`SELECT legacy_sgn FROM collections c WHERE EXISTS
      (SELECT FROM migration_items WHERE collection_id=c.id AND source='sp20' AND entity='collections')`);
    for (const row of rows) if (!numbers.has(row.legacy_sgn)) report.missing++;
  }
  if (!selection) await importCatalogs(run);
  return report;
}
