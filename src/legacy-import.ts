import { importCatalogs } from './legacy-catalogs.js';
import type { DatabaseSync } from 'node:sqlite';
import { checkStorage, publishMedia, withdrawal } from './media-publication.js';
import { Attachments, type Storage } from './legacy-media.js';
import type { PoolClient, Pool } from 'pg';
import { AdminError } from './administration.js';
import { collection, entry, group, positive, readCollection, readGrants, type Row } from './legacy-snapshot.js';
import { Report, Replay, type Mode } from './legacy-report.js';

async function importGrants(replay: Replay, cid: string, grants: Row[]) {
  const { db, report } = replay;
  const current = new Map();
  if (cid) {
    const { rows } = await db.query(`SELECT username,revision,disposition,level FROM pending_grants
      WHERE collection_id=$1 AND source='sp20' ${replay.mode === 'apply' ? 'FOR UPDATE' : ''}`, [cid]);
    for (const row of rows) current.set(row.username, row);
  }
  let changed = false;
  for (const [user, rows] of group(grants, 'user')) {
    const { security, kind, bytes } = rows[0];
    if (typeof user !== 'string' || !user.trim() || user.length > 256 || user.includes('\0') ||
        Buffer.from(user).toString('hex').toUpperCase() !== bytes ||
        rows.length !== 1 || kind !== 'integer' || typeof security !== 'number' || security < 0 || security > 5) {
      for (const _ of rows) report.invalid('grants', rows.length > 1 ? 'duplicate' : 'invalid');
      replay.seen('grants', user);
      continue;
    }
    const prior = current.get(user);
    const { save } = replay.decide('grants', user, security,
      prior && prior.disposition !== 'pending' ? -1 : prior?.revision, prior?.level);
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

async function importCollection(db: PoolClient, source: DatabaseSync, sgn: number, mode: Mode, report: Report, grants: Row[], storage: Storage) {
  const apply = mode === 'apply';
  const rows = readCollection(source, sgn);
  if (apply && rows.attachments.size) {
    if (!storage.target) throw Error();
    await checkStorage(db, storage.target);
  }
  if (rows.collections.length !== 1) {
    for (const _ of rows.collections) report.invalid('collections', 'duplicate');
    if (!rows.collections.length) report.invalid('collections', 'absent');
    return;
  }
  let details;
  try { details = collection(rows.collections[0]); }
  catch (error) {
    if (!(error instanceof AdminError)) throw error;
    return report.invalid('collections');
  }
  if (details.review) report.policyReview++;
  const start = report.rejected;
  const replay = new Replay(db, mode, report);
  await db.query(apply ? 'BEGIN' : 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  if (apply) await db.query('SELECT pg_advisory_xact_lock(1720,$1)', [sgn]);
  const { rows: [prior] } = await db.query(`SELECT id,policy_revision,published,archived_at,public_level,
    json_build_object('name',name,'description',description,'kind',kind,'icon',icon,'language',language,
      'country',country,'region',region,'public_level',public_level,'registered_level',registered_level,
      'review',policy_review) AS current FROM collections
    WHERE legacy_sgn=$1 ${apply ? 'FOR UPDATE' : ''}`, [sgn]);
  let cid = prior?.id;
  if (cid) await replay.load(cid);
  const { save } = replay.decide('collections', sgn, details, prior?.archived_at ? -1 : prior?.policy_revision, prior?.current);
  if (report.rejected > start && mode !== 'reconcile') {
    await db.query('ROLLBACK');
    return;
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
  const existing = new Map();
  if (cid) {
    const { rows } = await db.query(`SELECT e.id,legacy_sid,revision,deleted_at,
      json_build_object('data',json_build_object('sign',sign,'signtext',signtext,'text',e.text,'source',source,
        'detail',detail,'attribution',attribution,
        'created_at',to_char(e.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
        'updated_at',to_char(e.updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
        'spellings',ARRAY(SELECT term FROM terms WHERE entry_id=e.id ORDER BY ordinal),
        'languages',ARRAY(SELECT language FROM terms WHERE entry_id=e.id ORDER BY ordinal)),
        'attachments',ARRAY(SELECT json_build_object('attachment',legacy_attachment,'size',size,'filename',filename,
          'mime',mime,'sha256',encode(sha256,'hex')) FROM media WHERE entry_id=e.id AND legacy_attachment IS NOT NULL
          ORDER BY legacy_attachment COLLATE "C")) AS current
      FROM entries e WHERE collection_id=$1 AND legacy_sid IS NOT NULL`, [cid]);
    for (const row of rows) existing.set(row.legacy_sid, row);
  }
  let changed = !!save;
  const bySid = group(rows.entries, 'sid');
  for (const [sid, terms] of rows.terms) {
    if (!bySid.has(sid)) for (const _ of terms) report.invalid('terms', 'orphan');
  }
  for (const [sid, files] of rows.attachments) {
    if (!bySid.has(sid)) for (const _ of files) report.invalid('attachments', 'orphan');
  }
  for (const row of rows.entries) {
    const files = rows.attachments.get(row.sid) ?? [];
    const media = new Attachments(storage, replay, cid);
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
        for (const _ of files) report.invalid('attachments');
        replay.seen('entries', row.sid);
        report.invalid('entries', duplicate ? 'duplicate' : 'invalid');
        continue;
      }
      report.terms.source += terms.length;
      report.attachments.source += files.length;
      const { save: store, result } = replay.decide('entries', row.sid, { data, attachments },
        before?.deleted_at ? -1 : before?.revision, before?.current);
      report.terms[result] += terms.length;
      report.attachments[result] += files.length;
      if (!store) continue;
      changed = true;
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
      await media.save(saved.id);
      await store(cid, saved.revision);
    } finally {
      await media.discard();
    }
  }
  if (await importGrants(replay, cid, grants)) changed = true;
  report.missing += replay.missing;
  const complete = report.rejected === start && !replay.missing;
  if (!complete && prior?.published) {
    if (changed) report.rolledBack++;
    await db.query('ROLLBACK');
    return;
  }
  if (mode === 'reconcile' && prior && !prior.published) report.missing++;
  if (apply && (changed || (complete && !prior?.published))) {
    const withdraw = prior?.published && prior.public_level && (!details.public_level || rows.attachments.size);
    if (withdraw) await withdrawal(storage.target, async () => {})(cid, db);
    await db.query(`UPDATE collections SET published=$2,content_revision=content_revision+1,
      media_generation=CASE WHEN $3 THEN gen_random_uuid() ELSE media_generation END WHERE id=$1`, [cid, complete, !!withdraw]);
    await db.query(`INSERT INTO audit_events(operator_name,collection_id,action,revision,new_policy)
      SELECT session_user,id,'legacy-import',content_revision,
        jsonb_build_object('public_level',public_level,'registered_level',registered_level) FROM collections WHERE id=$1`, [cid]);
  }
  await db.query('COMMIT');
  if (apply && complete && rows.attachments.size) return cid as string;
}

export async function migrate(pool: Pool, db: PoolClient, source: DatabaseSync, selection: number | undefined, mode: Mode, storage: Storage) {
  const report = new Report();
  const grants = readGrants(source, selection);
  const numbers = selection ? [selection] : source.prepare(`SELECT sgn FROM collections UNION SELECT sgn FROM entries
    UNION SELECT sgn FROM terms UNION SELECT sgn FROM attachments ORDER BY sgn`).all().map(r => r.sgn);
  for (const sgn of numbers) {
    if (!positive(sgn)) report.invalid('collections');
    else {
      const tag = 'sgn' + sgn;
      const cid = await importCollection(db, source, sgn, mode, report, grants.get(tag) ?? [], storage);
      if (cid) await publishMedia(pool, storage.target!, cid);
      grants.delete(tag);
      const { rows: [total] } = await db.query(`SELECT count(*)::integer AS n FROM pending_grants g
        JOIN collections c ON c.id=g.collection_id WHERE c.legacy_sgn=$1 AND g.source='sp20' AND disposition='pending'`, [sgn]);
      report.pending += total.n;
    }
  }
  for (const rows of grants.values()) for (const _ of rows) report.invalid('grants', 'orphan');
  if (!selection && mode === 'reconcile') {
    const { rows } = await db.query(`SELECT legacy_sgn FROM collections c WHERE EXISTS
      (SELECT FROM migration_items WHERE collection_id=c.id AND source='sp20' AND entity='collections')`);
    const present = new Set(numbers);
    for (const row of rows) if (!present.has(row.legacy_sgn)) report.missing++;
  }
  if (!selection) await importCatalogs(db, source, mode, report);
  return report;
}
