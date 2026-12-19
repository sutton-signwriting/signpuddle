import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, readlink, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { before, beforeEach, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { Pool } from 'pg';
import { reconcileExports, verifyPublication } from '../dist/static-exports.js';
import { exportWorker } from '../dist/export-worker.js';
import express from 'express';
import { transaction } from '../dist/transaction.js';
import { administration } from '../dist/admin.js';
import { writing } from '../dist/writer.js';
import { mediaRoutes } from '../dist/media.js';
import { checkStorage, DiskMedia, publicPath } from '../dist/media-storage.js';
import { SessionEnded } from '../dist/session-store.js';
import { confirmSettings, grantWebAccess, httpsFixture } from '../support/login.js';
import { revisionForm } from '../support/media.js';
import { startDatabase } from '../support/service.js';

const cid = '00000000-0000-4000-8000-000000000001';
let owner, db, root, live, work;

before(async t => {
  root = await mkdtemp(join(tmpdir(), 'static-exports-'));
  live = join(root, 'exports/live', cid);
  t.after(() => rm(root, { recursive: true, force: true }));
  const { ownerUrl, webUrl } = await startDatabase(t);
  execFileSync(process.execPath, ['dist/migrate.js'], { env: { DATABASE_URL: ownerUrl } });
  owner = new Pool({ connectionString: ownerUrl });
  db = new Pool({ connectionString: webUrl });
  db.on('error', () => {});
  owner.on('error', () => {});
  t.after(() => Promise.all([owner.end(), db.end()]));
  await grantWebAccess(owner);
  work = exportWorker(db, root);
});

beforeEach(async () => {
  await rm(join(root, 'exports'), { recursive: true, force: true });
  await owner.query('TRUNCATE collections CASCADE');
  await owner.query(await readFile('db/demo.sql', 'utf8'));
  await owner.query('UPDATE collections SET published=false WHERE legacy_sgn=43');
});

async function publication(client = owner) {
  return (await client.query('SELECT * FROM exports WHERE collection_id=$1 AND actor_id IS NULL', [cid])).rows[0];
}

async function assertLive(previous) {
  assert.equal(await readlink(live), '../generations/' + cid + '/' + previous.generation);
  assert.deepEqual(JSON.parse(await readFile(join(live, 'manifest.json'))), previous.manifest);
}

async function assertWithdrawn() {
  await assert.rejects(lstat(live), { code: 'ENOENT' });
  await assert.rejects(lstat(join(root, 'exports/generations', cid)), { code: 'ENOENT' });
}

async function interruptRefresh(intervene) {
  await owner.query('UPDATE collections SET content_revision=2');
  const lock = await owner.connect();
  let refresh;
  try {
    await lock.query('BEGIN');
    await lock.query('SELECT FROM collections WHERE id=$1 FOR UPDATE', [cid]);
    refresh = work();
    for (let i = 0; i < 200; i++) {
      const blocked = await lock.query('SELECT FROM pg_stat_activity WHERE pg_backend_pid()=ANY(pg_blocking_pids(pid))');
      if (blocked.rowCount) return await intervene(await publication());
      await delay(10);
    }
    assert.fail('refresh never reached the Collection lock');
  } finally {
    await lock.query('ROLLBACK');
    lock.release();
    await refresh;
  }
}

test('verification leaves an uninitialized installation untouched', async () => {
  const empty = await mkdtemp(join(root, 'empty-'));
  assert.deepEqual(await verifyPublication(db, empty), { expected: 1, verified: 0, unexpected: 0 });
  assert.deepEqual(await readdir(empty), []);
});

test('same-size damage to a staged file while waiting to switch preserves the committed download', async () => {
  await work();
  const previous = await publication();
  await interruptRefresh(async ({ lease }) => {
    const path = join(root, 'export-stage', lease, 'entries.csv');
    const bytes = await readFile(path);
    bytes[0] ^= 1;
    await writeFile(path, bytes);
  });
  const result = await publication();
  assert.equal(result.status, 'queued');
  assert.equal(result.generation, previous.generation);
  assert.deepEqual(result.manifest, previous.manifest);
  await assertLive(previous);
});

for (const [kind, alphabet, feeds] of [
  ['dictionary', false, ['dictionary.json']],
  ['dictionary', true, ['dictionary.json', 'alphabet.json']],
  ['literature', false, []],
  ['literature', true, ['alphabet.json']],
]) {
  test(kind + (alphabet ? ' with' : ' without') + ' an alphabet publishes exactly the applicable files', async () => {
    await owner.query('UPDATE collections SET kind=$1, content_revision=7 WHERE id=$2', [kind, cid]);
    if (alphabet) await owner.query("INSERT INTO alphabet_mappings VALUES($1,'é',1,$2)",
      [cid, '10000000-0000-4000-8000-000000000001']);
    const start = Date.now();
    assert.equal(await work(), true);
    const { generation, status, manifest, progress } = await publication();
    assert.equal(status, 'succeeded');
    assert.equal(await readlink(live), '../generations/' + cid + '/' + generation);
    const names = ['entries.csv', 'entries.json', ...feeds];
    assert.equal(progress, names.length);
    assert.deepEqual((await readdir(live)).sort(), [...names, 'manifest.json'].sort());
    const files = {};
    for (const name of names) {
      const bytes = await readFile(join(live, name));
      files[name] = { size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
    }
    const timestamp = Date.parse(manifest.timestamp);
    assert.ok(timestamp >= start && timestamp <= Date.now());
    assert.deepEqual(manifest, { version: 1, collection: cid, revision: 7, timestamp: new Date(timestamp).toISOString(), files });
    assert.deepEqual(JSON.parse(await readFile(join(live, 'manifest.json'))), manifest);
  });
}

test('a replaced lease cannot overwrite the successor or the previous publication', async () => {
  await work();
  const previous = await publication();
  const successor = await interruptRefresh(async () => {
    const result = await owner.query(`UPDATE exports SET lease=gen_random_uuid(), attempts=2, progress=1,
      lease_until=clock_timestamp()+interval '30 seconds' WHERE collection_id=$1 RETURNING *`, [cid]);
    return result.rows[0];
  });
  assert.deepEqual(await publication(), successor);
  await assertLive(previous);
});

test('every live lookup during refresh resolves to a complete old or new publication', async () => {
  await work();
  const previous = await publication();
  await owner.query('UPDATE collections SET content_revision=2');
  let finished = false;
  const refresh = work().finally(() => { finished = true; });
  const targets = new Set();
  const manifests = new Set();
  try {
    do {
      targets.add(await readlink(live));
      assert.deepEqual((await readdir(live)).sort(), ['dictionary.json', 'entries.csv', 'entries.json', 'manifest.json']);
      manifests.add(await readFile(join(live, 'manifest.json'), 'utf8'));
    } while (!finished);
  } finally {
    await refresh;
  }
  targets.add(await readlink(live));
  manifests.add(await readFile(join(live, 'manifest.json'), 'utf8'));
  const current = await publication();
  assert.equal(current.status, 'succeeded');
  assert.equal(current.manifest.revision, 2);
  assert.notEqual(current.generation, previous.generation);
  assert.deepEqual([...targets], [previous, current].map(row => '../generations/' + cid + '/' + row.generation));
  assert.deepEqual([...manifests].map(value => JSON.parse(value)), [previous.manifest, current.manifest]);
  assert.deepEqual(await readdir(join(root, 'exports/generations', cid)), [current.generation]);
});

test('a feed build failure leaves the saved publication readable and queues a retry', async () => {
  await work();
  const previous = await publication();
  await owner.query('UPDATE collections SET content_revision=2');
  await owner.query('REVOKE SELECT ON active_terms FROM health_probe');
  try { await work(); } finally { await owner.query('GRANT SELECT ON active_terms TO health_probe'); }
  const result = await publication();
  assert.equal(result.failure, 'build');
  assert.equal(result.status, 'queued');
  assert.equal(result.generation, previous.generation);
  assert.deepEqual(result.manifest, previous.manifest);
  await assertLive(previous);
});

async function changeManifest(change) {
  const { manifest } = await publication();
  await change(manifest);
  await writeFile(join(live, 'manifest.json'), JSON.stringify(manifest));
  await owner.query('UPDATE exports SET manifest=$2 WHERE collection_id=$1', [cid, manifest]);
}

async function omitFile(manifest, name) {
  delete manifest.files[name];
  await rm(join(live, name));
}

for (const [fault, change] of [
  ['missing dictionary', manifest => omitFile(manifest, 'dictionary.json')],
  ['missing Entry file', manifest => omitFile(manifest, 'entries.csv')],
  ['wrong version', manifest => { manifest.version = 2; }],
  ['wrong Collection', manifest => { manifest.collection = cid.slice(0, -1) + '2'; }],
  ['invalid revision', manifest => { manifest.revision = 0; }],
  ['future revision', manifest => { manifest.revision = 2; }],
  ['invalid timestamp', manifest => { manifest.timestamp = 'invalid'; }],
]) {
  test('recovery rejects matching manifests with ' + fault, async () => {
    await work();
    await changeManifest(change);
    await assertVerification({ expected: 1, verified: 0, unexpected: 0 });
    await reconcileExports(db, root);
    await assert.rejects(readlink(live), { code: 'ENOENT' });
    const result = await publication();
    assert.equal(result.status, 'queued');
    assert.equal(result.manifest, null);
    assert.equal(result.generation, null);
  });
}

test('a queued change of kind preserves the older generation with its original feeds', async () => {
  await work();
  const previous = await publication();
  await owner.query("UPDATE collections SET kind='literature', content_revision=2 WHERE id=$1", [cid]);
  await rm(live);
  await reconcileExports(db, root);
  await assertLive(previous);
  assert.ok((await readdir(live)).includes('dictionary.json'));
  const result = await publication();
  assert.equal(result.status, 'queued');
  assert.equal(result.revision, 2);
  assert.equal(result.generation, previous.generation);
});

async function inventory(path) {
  const info = await lstat(path);
  if (info.isSymbolicLink()) return { target: await readlink(path) };
  if (info.isFile()) return await readFile(path);
  const contents = {};
  for (const name of await readdir(path)) contents[name] = await inventory(join(path, name));
  return contents;
}

async function evidence() {
  const { rows } = await owner.query('SELECT * FROM exports ORDER BY id');
  return { rows, storage: await inventory(root) };
}

async function assertVerification(report) {
  const before = await evidence();
  const client = await db.connect();
  try {
    await client.query('BEGIN READ ONLY');
    assert.deepEqual(await verifyPublication(client, root), report);
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
  assert.deepEqual(await evidence(), before);
}

for (const fault of ['missing', 'absolute']) {
  test('cutover reports ' + fault + ' links and reconciliation restores the exact relative target', async () => {
    await work();
    const saved = await publication();
    await rm(live);
    if (fault === 'absolute') await symlink(join(root, 'exports/generations', cid, saved.generation), live);
    await assertVerification({ expected: 1, verified: 0, unexpected: 0 });
    await reconcileExports(db, root);
    await assertLive(saved);
    assert.deepEqual(await publication(), saved);
    await assertVerification({ expected: 1, verified: 1, unexpected: 0 });
  });
}

for (const [fault, damage] of [
  ['missing file', () => rm(join(live, 'entries.csv'))],
  ['extra file', () => writeFile(join(live, 'extra'), 'unexpected')],
  ['manifest mismatch', () => writeFile(join(live, 'manifest.json'), '{}')],
  ['missing saved manifest', () => owner.query('UPDATE exports SET manifest=NULL WHERE collection_id=$1', [cid])],
  ['missing publication metadata', () => owner.query('UPDATE exports SET generation=NULL, manifest=NULL WHERE collection_id=$1', [cid])],
  ['missing public job', () => owner.query('DELETE FROM exports WHERE collection_id=$1', [cid])],
  ['same-size corruption', async () => {
    const path = join(live, 'entries.json');
    const bytes = await readFile(path);
    bytes[0] ^= 1;
    await writeFile(path, bytes);
  }],
  ['stale job with damaged files', async () => {
    await owner.query('UPDATE collections SET content_revision=2 WHERE id=$1', [cid]);
    await owner.query("UPDATE exports SET revision=1, status='succeeded' WHERE collection_id=$1", [cid]);
    await rm(join(live, 'dictionary.json'));
  }],
]) {
  test(fault + ' blocks cutover until reconciliation and rebuild', async () => {
    await work();
    await damage();
    await assertVerification({ expected: 1, verified: 0, unexpected: 0 });
    await reconcileExports(db, root);
    await assertWithdrawn();
    const job = await publication();
    assert.ok(job);
    assert.equal(job.status, 'queued');
    assert.equal(job.generation, null);
    assert.equal(job.manifest, null);
    assert.equal(job.attempts, 0);
    assert.equal(job.progress, 0);
    await work();
    await assertVerification({ expected: 1, verified: 1, unexpected: 0 });
  });
}

for (const [state, hide] of [
  ['private', 'UPDATE collections SET public_level=0'],
  ['unpublished', 'UPDATE collections SET published=false'],
  ['archived', 'UPDATE collections SET archived_at=now()'],
  ['missing', 'TRUNCATE collections CASCADE'],
]) {
  test(state + ' Collection is unexpected at cutover and withdrawn without a rebuild', async () => {
    await work();
    await owner.query(hide);
    await assertVerification({ expected: 0, verified: 0, unexpected: 1 });
    await reconcileExports(db, root);
    await assertWithdrawn();
    assert.equal(await publication(), undefined);
    await assertVerification({ expected: 0, verified: 0, unexpected: 0 });
  });
}

test('a failed switch commit leaves evidence for cutover and a recoverable pending refresh', async () => {
  await work();
  const saved = await publication();
  const generations = join(root, 'exports/generations', cid);
  const original = await inventory(join(generations, saved.generation));
  await owner.query(`UPDATE collections SET content_revision=2;
    CREATE FUNCTION reject_switch() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'simulated commit failure'; END $$;
    CREATE CONSTRAINT TRIGGER reject_switch AFTER UPDATE ON exports DEFERRABLE INITIALLY DEFERRED
      FOR EACH ROW WHEN (NEW.status='succeeded') EXECUTE FUNCTION reject_switch()`);
  try { await work(); } finally { await owner.query('DROP FUNCTION reject_switch() CASCADE'); }
  const pending = await publication();
  assert.equal(pending.status, 'queued');
  assert.equal(pending.failure, 'switch');
  assert.equal(pending.revision, 2);
  assert.equal(pending.generation, saved.generation);
  assert.deepEqual(pending.manifest, saved.manifest);
  await assertLive(saved);
  // Recreate the crash window in which the worker never got to restore the pointer.
  const orphan = (await readdir(generations)).find(name => name !== saved.generation);
  assert.ok(orphan);
  await rm(live);
  await symlink('../generations/' + cid + '/' + orphan, live);
  assert.equal(JSON.parse(await readFile(join(live, 'manifest.json'))).revision, 2);
  assert.deepEqual(await inventory(join(generations, saved.generation)), original);
  await assertVerification({ expected: 1, verified: 0, unexpected: 0 });
  await reconcileExports(db, root);
  await assertLive(saved);
  assert.deepEqual(await readdir(generations), [saved.generation]);
  assert.deepEqual(await publication(), pending);
  await assertVerification({ expected: 1, verified: 0, unexpected: 0 });
});

test('unreadable bytes stop verification and reconciliation without withdrawal', {
  skip: process.getuid() === 0,
}, async () => {
  await work();
  const before = await evidence();
  const path = join(live, 'entries.csv');
  await chmod(path, 0);
  try {
    await assert.rejects(verifyPublication(db, root), { code: 'EACCES' });
    await assert.rejects(reconcileExports(db, root), { code: 'EACCES' });
  } finally {
    await chmod(path, 0o644);
  }
  assert.deepEqual(await evidence(), before);
});

test('a storage path fault above a generation stops recovery without deleting evidence', async () => {
  await work();
  const directory = join(root, 'exports/generations', cid);
  await rm(directory, { recursive: true });
  await writeFile(directory, 'storage fault');
  const before = await evidence();
  await assert.rejects(verifyPublication(db, root), { code: 'ENOTDIR' });
  await assert.rejects(reconcileExports(db, root), { code: 'ENOTDIR' });
  assert.deepEqual(await evidence(), before);
});

test('reconciliation expires private downloads and cleans only abandoned temporary files', async () => {
  await work();
  const { rows: [expired] } = await owner.query(`WITH actor AS (
      INSERT INTO principals(issuer,subject) VALUES ('fixture','reader') RETURNING id)
    INSERT INTO exports(collection_id,revision,actor_id,format,policy_revision,expires_at,private_file)
      SELECT c.id,1,actor.id,'csv',1,now()-interval '1 minute',gen_random_uuid()
      FROM collections c, actor WHERE legacy_sgn=44 RETURNING private_file`);
  const dir = join(root, 'export-private');
  await mkdir(dir, { recursive: true });
  const download = join(dir, expired.private_file);
  const old = join(root, 'export-stage', cid);
  const fresh = join(dir, cid);
  for (const path of [download, old, fresh]) await writeFile(path, 'fixture');
  await utimes(old, 1, 1);
  await writeFile(join(root, 'exports/live', 'unknown'), 'unexpected');
  await assertVerification({ expected: 1, verified: 1, unexpected: 1 });
  await reconcileExports(db, root);
  for (const path of [download, old]) await assert.rejects(lstat(path), { code: 'ENOENT' });
  assert.equal(await readFile(fresh, 'utf8'), 'fixture');
  assert.equal((await owner.query('SELECT FROM exports WHERE actor_id IS NOT NULL')).rowCount, 0);
});

test('an uppercase alias cannot invalidate the committed lowercase publication', async () => {
  const id = 'aaaaaaaa-0000-4000-8000-000000000001';
  await owner.query('UPDATE collections SET published=false WHERE id=$1', [cid]);
  await owner.query(`UPDATE collections SET id=$1, published=true WHERE legacy_sgn=43`, [id]);
  await work();
  const pointer = join(root, 'exports/live', id);
  const alias = join(root, 'exports/live', id.toUpperCase());
  const target = await readlink(pointer);
  await symlink(target, alias);
  await assertVerification({ expected: 1, verified: 1, unexpected: 1 });
  await reconcileExports(db, root);
  assert.equal(await readlink(pointer), target);
  await assert.rejects(lstat(alias), { code: 'ENOENT' });
  await assertVerification({ expected: 1, verified: 1, unexpected: 0 });
});

async function attachment(t) {
  await checkStorage(db, new DiskMedia(root));
  const eid = '10000000-0000-4000-8000-000000000001';
  const { rows: [actor] } = await owner.query(`INSERT INTO principals(issuer,subject)
    VALUES ('https://synthetic.test',gen_random_uuid()) RETURNING id`);
  await owner.query(`INSERT INTO collection_grants(collection_id,principal_id,level,grantor_id,origin)
    VALUES ($1,$2,5,$2,'fixture')`, [cid, actor.id]);
  const { rows: [file] } = await owner.query(`INSERT INTO media(entry_id,object_key,mime,size,sha256,filename,position,uploader)
    VALUES ($1,gen_random_uuid(),'image/png',3,sha256('png'),'flower.png',1,$2) RETURNING id,object_key`, [eid, actor.id]);
  await mkdir(join(root, 'objects', cid), { recursive: true });
  await writeFile(join(root, 'objects', cid, file.object_key), 'png');
  await work();
  const saved = await publication();
  const dir = join(root, 'exports/generations', cid, saved.generation);
  const app = express();
  const origin = await (await httpsFixture(t))('127.0.0.1', app);
  const { rows: [session] } = await owner.query(`INSERT INTO partner_sessions
    (handle_digest, principal_id, client_id, sid, signed_in_at, last_activity, access_token, access_expires_at)
    VALUES (sha256(gen_random_uuid()::text::bytea), $1, 'test', 'test', now(), now(), 'test', now()+interval '1 hour') RETURNING id`, [actor.id]);
  const sessions = {
    use: async () => ({ ...actor, sessionId: session.id, recent: true }),
    csrfToken: () => 'csrf',
    async write(who, check, change) {
      try {
        return await transaction(db, async client => {
          const result = await change(client, { mode: 'oidc', grants: [], authorizationRevision: 1 }, async () => sessions.recheck?.());
          if (check === 'privileged') await sessions.afterChange?.(client);
          return result;
        });
      } catch (error) {
        if (error instanceof SessionEnded) await sessions.afterRollback?.();
        throw error;
      }
    },
  };
  const store = new DiskMedia(root);
  const storage = { pool: db, store, additional: async () => {} };
  app.use(mediaRoutes(db, store, { origin }, sessions));
  app.use(administration(db, { origin, issuer: 'https://synthetic.test' }, sessions, undefined, storage));
  app.use(writing(db, { origin }, sessions, undefined, storage));
  const post = (path, fields) => fetch(origin + '/en/collections/' + cid + path, {
    method: 'POST', headers: { origin }, redirect: 'manual',
    body: new URLSearchParams({ csrf: 'csrf', revision: '1', confirm: 'yes', ...fields }),
  });
  const settings = async fields => {
    const send = (url, data) => fetch(origin + url, {
      method: 'POST', headers: { origin }, redirect: 'manual', body: new URLSearchParams({ csrf: 'csrf', ...data }),
    });
    const afterChange = sessions.afterChange;
    sessions.afterChange = undefined;
    return confirmSettings(await post('/admin', fields), url => fetch(origin + url), (url, data) => {
      sessions.afterChange = afterChange;
      return send(url, data);
    });
  };
  const entry = '/entries/' + eid;
  const remove = () => post(entry + '/media/' + file.id + '/delete');
  return {
    sessions, store, saved, dir, remove,
    async rollbackRemoval(intervene) {
      sessions.afterChange = () => { throw new SessionEnded(); };
      sessions.afterRollback = intervene;
      assert.equal((await remove()).status, 401);
    },
    async deleteEntry() {
      const review = await fetch(origin + '/en/collections/' + cid + entry + '/delete');
      assert.equal(review.status, 200);
      return post(entry + '/delete', { ...revisionForm(await review.text()), action: 'delete' });
    },
    archive: () => settings({ action: 'archive' }),
    restrict: () => settings({ action: 'policy', country: 'BR', public_level: '0', registered_level: '0' }),
  };
}

for (const action of ['restrict', 'archive', 'deleteEntry']) test(action + ' rechecks the session after waiting for storage and before withdrawing anything', async t => {
  const { store, sessions, saved, [action]: change } = await attachment(t);
  const events = [];
  t.mock.method(store, 'exclusive', (id, work) => DiskMedia.prototype.exclusive.call(store, id, async () => {
    events.push('locked');
    sessions.recheck = () => { throw new SessionEnded(); };
    return work();
  }));
  for (const name of ['unlinkExportPointer', 'withdraw']) {
    t.mock.method(store, name, async () => { events.push(name); });
  }
  assert.equal((await change()).status, 401);
  assert.deepEqual(events, ['locked']);
  await assertLive(saved);
  assert.deepEqual(await publication(), saved);
  assert.equal((await owner.query('SELECT FROM active_entries')).rowCount, 1);
  assert.equal((await owner.query('SELECT FROM audit_events')).rowCount, 0);
});

test('Entry deletion waits for the public export row before checking session expiry', async t => {
  const { store, sessions, saved, deleteEntry } = await attachment(t);
  const blocker = await owner.connect();
  const unlinked = t.mock.method(store, 'unlinkExportPointer');
  const withdrawn = t.mock.method(store, 'withdraw');
  let pending;
  try {
    await blocker.query('BEGIN');
    await blocker.query('SELECT FROM exports WHERE collection_id=$1 FOR UPDATE', [cid]);
    pending = deleteEntry();
    for (let i = 0; ; i++) {
      const waiting = await blocker.query('SELECT FROM pg_stat_activity WHERE pg_backend_pid()=ANY(pg_blocking_pids(pid))');
      if (waiting.rowCount) break;
      assert.ok(i < 200, 'Expected the export lock to block deletion');
      await delay(10);
    }
    sessions.recheck = () => { throw new SessionEnded(); };
    sessions.afterChange = sessions.recheck;
  } finally {
    await blocker.query('ROLLBACK');
    blocker.release();
  }
  assert.equal((await pending).status, 401);
  assert.equal(unlinked.mock.callCount(), 0);
  assert.equal(withdrawn.mock.callCount(), 0);
  await assertLive(saved);
  assert.deepEqual(await publication(), saved);
  assert.equal((await owner.query('SELECT FROM active_entries')).rowCount, 1);
});

test('a failed attachment restore does not discard the committed download', async t => {
  const { store, sessions, saved, deleteEntry } = await attachment(t);
  sessions.afterChange = () => { throw new SessionEnded(); };
  await owner.query(`INSERT INTO media(entry_id,object_key,mime,size,sha256,filename,position,uploader)
    SELECT entry_id,gen_random_uuid(),mime,size,sha256,'second.png',2,uploader FROM media`);
  const { rows: [extra] } = await owner.query('SELECT object_key FROM media WHERE position=2');
  await writeFile(join(root, 'objects', cid, extra.object_key), 'png');
  let restored;
  const publish = t.mock.method(store, 'publish', async (id, file) => {
    if (publish.mock.callCount() === 0) throw Error('media unavailable');
    await DiskMedia.prototype.publish.call(store, id, file);
    restored = publicPath(id, file);
  });
  assert.equal((await deleteEntry()).status, 401);
  assert.equal(publish.mock.callCount(), 2);
  assert.equal(await readFile(join(root, 'public', restored), 'utf8'), 'png');
  await assertLive(saved);
  assert.deepEqual(await publication(), saved);
});

test('reconciliation can restore the selected export after rollback loses the storage lock', async t => {
  const { store, sessions, saved, deleteEntry } = await attachment(t);
  sessions.afterChange = () => { throw new SessionEnded(); };
  sessions.afterRollback = () => t.mock.method(store, 'exclusive', async () => { throw Error('busy'); });
  assert.equal((await deleteEntry()).status, 401);
  await assertWithdrawn();
  await reconcileExports(db, root);
  await assertLive(saved);
  assert.deepEqual(await publication(), saved);
});

for (const state of ['missing', 'superseded']) {
  test('deletion rollback keeps the committed generation when the pointer is ' + state, async t => {
    const { sessions, saved, deleteEntry } = await attachment(t);
    await rm(live);
    if (state === 'superseded') await symlink('../generations/' + cid + '/' + randomUUID(), live);
    sessions.afterChange = () => { throw new SessionEnded(); };
    assert.equal((await deleteEntry()).status, 401);
    await assertLive(saved);
    assert.deepEqual(await publication(), saved);
    assert.equal((await owner.query('SELECT FROM active_entries')).rowCount, 1);
  });
}

test('an expired deletion restores a download without attachments and never replaces a successor', async t => {
  const { sessions, saved, deleteEntry } = await attachment(t);
  await owner.query('DELETE FROM media');
  sessions.afterChange = async () => {
    await assertWithdrawn();
    throw new SessionEnded();
  };
  assert.equal((await deleteEntry()).status, 401);
  await assertLive(saved);
  let successor;
  sessions.afterRollback = async () => {
    await owner.query('UPDATE collections SET content_revision=2 WHERE id=$1', [cid]);
    await work();
    successor = await publication();
  };
  assert.equal((await deleteEntry()).status, 401);
  assert.notEqual(successor.generation, saved.generation);
  await assertLive(successor);
  assert.deepEqual(await readdir(join(root, 'exports/generations', cid)), [successor.generation]);
  await reconcileExports(db, root);
  await assertLive(successor);
  await assert.rejects(lstat(join(root, 'export-withdrawn', cid)), { code: 'ENOENT' });
});

test('removal without a live pointer leaves retained generations for reconciliation', async t => {
  const { dir, remove } = await attachment(t);
  await rm(live);
  const bytes = await readFile(join(dir, 'entries.json'));
  assert.equal((await remove()).status, 303);
  assert.deepEqual(await readFile(join(dir, 'entries.json')), bytes);
  assert.equal((await publication()).generation, null);
});

test('rollback cannot reopen damaged retained bytes', async t => {
  const { dir, rollbackRemoval } = await attachment(t);
  await rollbackRemoval(() => writeFile(join(dir, 'entries.json'), 'damaged'));
  await assert.rejects(lstat(live), { code: 'ENOENT' });
});

test('removal retains bytes through rollback and retires only the withdrawn generation on retry', async t => {
  const { sessions, saved, dir, remove } = await attachment(t);
  const bytes = await readFile(join(live, 'entries.json'));
  const orphan = join(root, 'exports/generations', cid, cid);
  await mkdir(orphan);
  sessions.afterChange = async client => {
    await assert.rejects(lstat(live), { code: 'ENOENT' });
    assert.deepEqual(await readFile(join(dir, 'entries.json')), bytes);
    const pending = await publication(client);
    assert.equal(pending.generation, null);
    assert.equal(pending.manifest, null);
    throw new SessionEnded();
  };
  assert.equal((await remove()).status, 401);
  await assertLive(saved);
  assert.deepEqual(await readFile(join(live, 'entries.json')), bytes);
  assert.deepEqual(await publication(), saved);
  sessions.afterChange = undefined;
  assert.equal((await remove()).status, 303);
  await assert.rejects(lstat(live), { code: 'ENOENT' });
  await assert.rejects(lstat(dir), { code: 'ENOENT' });
  assert.deepEqual(await readdir(orphan), []);
  const committed = await publication();
  assert.equal(committed.generation, null);
  assert.equal(committed.manifest, null);
});

test('an equivalent but noncanonical pointer blocks attachment removal', async t => {
  const { saved, remove } = await attachment(t);
  const target = './' + await readlink(live);
  await rm(live);
  await symlink(target, live);
  assert.equal((await remove()).status, 503);
  assert.equal(await readlink(live), target);
  assert.deepEqual(await publication(), saved);
  assert.equal((await owner.query('SELECT state FROM media')).rows[0].state, 'ready');
});

for (const [change, sql] of [
  ['restriction', 'UPDATE collections SET public_level=0'],
  ['attachment damage', "UPDATE media SET state='damaged'"],
]) {
  test('rollback after ' + change + ' keeps the export offline', async t => {
    const { rollbackRemoval } = await attachment(t);
    await rollbackRemoval(() => owner.query(sql));
    await assert.rejects(lstat(live), { code: 'ENOENT' });
  });
}

test('rollback leaves a successor publication intact', async t => {
  const { saved, rollbackRemoval } = await attachment(t);
  let successor;
  await rollbackRemoval(async () => {
    await owner.query('UPDATE collections SET content_revision=2 WHERE id=$1', [cid]);
    await work();
    successor = await publication();
  });
  assert.notEqual(successor.generation, saved.generation);
  await assertLive(successor);
  assert.deepEqual(await publication(), successor);
});

for (const action of ['restrict', 'archive', 'deleteEntry']) {
  test(action + ' withdraws the entire public generation directory before commit', async t => {
    const fixture = await attachment(t);
    await mkdir(join(root, 'exports/generations', cid, cid));
    const other = cid.slice(0, -1) + '2';
    await owner.query('UPDATE collections SET published=true WHERE id=$1', [other]);
    await work();
    const otherFile = join(root, 'exports/live', other, 'entries.json');
    const bytes = await readFile(otherFile);
    const { rows: [job] } = await owner.query(`INSERT INTO exports
        (collection_id,revision,actor_id,format,policy_revision,expires_at,private_file,status)
      SELECT id,1,(SELECT uploader FROM media),'csv',1,now()+interval '1 hour',gen_random_uuid(),'succeeded'
      FROM collections WHERE legacy_sgn=44 RETURNING *`);
    await mkdir(join(root, 'export-private'), { recursive: true });
    const download = join(root, 'export-private', job.private_file);
    await writeFile(download, 'private');
    fixture.sessions.afterChange = assertWithdrawn;
    assert.equal((await fixture[action]()).status, 303);
    await assertWithdrawn();
    assert.deepEqual(await readFile(otherFile), bytes);
    assert.equal(await readFile(download, 'utf8'), 'private');
    assert.deepEqual((await owner.query('SELECT * FROM exports WHERE id=$1', [job.id])).rows, [job]);
  });
}

test('a live pointer that cannot be removed aborts restriction', async t => {
  const { restrict, saved } = await attachment(t);
  await rm(live);
  await mkdir(live);
  assert.equal((await restrict()).status, 503);
  assert.deepEqual(await publication(), saved);
  assert.equal((await owner.query('SELECT public_level FROM collections WHERE id=$1', [cid])).rows[0].public_level, 1);
});
