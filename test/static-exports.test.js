import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, readlink, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { before, beforeEach, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { Pool } from 'pg';
import { exportWorker, reconcileExports } from '../dist/export-worker.js';
import { grantWebAccess } from '../support/login.js';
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
  await owner.query('TRUNCATE collections CASCADE');
  await owner.query(await readFile('db/demo.sql', 'utf8'));
  await owner.query('UPDATE collections SET published=false WHERE legacy_sgn=43');
});

async function publication() {
  return (await owner.query('SELECT * FROM exports WHERE collection_id=$1 AND actor_id IS NULL', [cid])).rows[0];
}

async function assertLive(previous) {
  assert.equal(await readlink(live), '../generations/' + cid + '/' + previous.generation);
  assert.deepEqual(JSON.parse(await readFile(join(live, 'manifest.json'))), previous.manifest);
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
