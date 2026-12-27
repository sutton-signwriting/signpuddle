import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { before, beforeEach, test } from 'node:test';
import express from 'express';
import { chromium } from 'playwright';
import { Client, Pool } from 'pg';
import { createApp } from '../dist/app.js';
import { grantWebAccess, httpsFixture, login } from '../support/login.js';
import { clickAndNavigate, enterAndNavigate, navigate, tapAndNavigate } from '../support/navigation.js';
import { startDatabase } from '../support/service.js';

const cid = '00000000-0000-4000-8000-000000000001';
const collection = '/en/collections/' + cid;
const path = collection + '/imports';
const sign = 'L520x520S10000490x490';
const json = entries => JSON.stringify({ version: 1, encoding: 'FSW', collection: cid, entries });
const input = json([{ sign, terms: ['Orchid'] }]);
let origin, owner, db, cookie, provider, env, listen;
let visitor = 0;
before(async t => {
  t.after(() => Promise.all([owner?.end(), db?.end()]));
  const { ownerUrl, webUrl } = await startDatabase(t);
  execFileSync(process.execPath, ['dist/migrate.js'], { env: { DATABASE_URL: ownerUrl } });
  owner = new Client({ connectionString: ownerUrl });
  await owner.connect();
  db = new Pool({ connectionString: webUrl });
  await grantWebAccess(owner);
  listen = await httpsFixture(t);
  provider = await login(listen, '127.0.0.2');
  const app = express();
  origin = await listen('127.0.0.1', app);
  env = {
    SIGNPUDDLE_ORIGIN: origin, OIDC_ISSUER: provider.issuer, OIDC_SITE: 'synthetic.test',
    OIDC_CLIENT_ID: 'synthetic', OIDC_CLIENT_SECRET: 'synthetic-secret', DATABASE_URL: webUrl,
  };
  app.use(createApp(db, env));
  cookie = await signIn(origin);
});

async function signIn(origin) {
  const start = await fetch(origin + '/auth/sign-in', { redirect: 'manual' });
  const redirect = await fetch(start.headers.get('location'), { redirect: 'manual' });
  const end = await fetch(redirect.headers.get('location'), {
    redirect: 'manual', headers: { cookie: start.headers.get('set-cookie').split(';')[0] },
  });
  return end.headers.getSetCookie().find(item => item.startsWith('__Host-signpuddle=')).split(';')[0];
}

beforeEach(async () => {
  visitor++;
  await owner.query('TRUNCATE collections CASCADE');
  await owner.query('UPDATE partner_sessions SET recent_auth_time=now(), last_activity=now()');
  await owner.query(await readFile('db/demo.sql', 'utf8'));
  await owner.query('UPDATE collections SET public_level=0 WHERE legacy_sgn=42');
  await owner.query(`INSERT INTO collection_grants (collection_id, principal_id, level, grantor_id, origin)
    SELECT $1,id,5,id,'fixture' FROM principals WHERE issuer=$2`, [cid, provider.issuer]);
});

const get = url => fetch(origin + url, { headers: { cookie } });
const page = async url => (await get(url)).text();
const controls = html => Object.fromEntries([...html.matchAll(/name="(\w+)" value="([^"]*)"/g)].map(m => [m[1], m[2]]));
function post(url, body) {
  return fetch(origin + url, { method: 'POST', redirect: 'manual', headers: { cookie, origin, 'x-forwarded-for': '192.0.2.' + visitor }, body });
}
async function upload(bytes = input, options = {}) {
  const body = new FormData();
  for (const [key, value] of Object.entries({
    ...controls(await page(path)), encoding: 'FSW', mode: 'create', format: 'json', ...options,
  })) body.set(key, value);
  body.set('file', new Blob([bytes]), 'ignored.json');
  return post(path, body);
}

test('admin submits once and receives a private status link even with the worker offline', async () => {
  assert.ok((await page(collection + '/admin')).includes(path));
  const form = controls(await page(path));
  const [ack, retry] = await Promise.all([upload(input, form), upload(input, form)]);
  assert.equal(ack.status, 202);
  const job = ack.headers.get('location');
  assert.ok(job.startsWith(path + '/'));
  assert.equal(ack.headers.get('cache-control'), 'private, no-store');
  assert.equal(retry.headers.get('cache-control'), 'private, no-store');
  assert.ok((await ack.text()).includes('href="' + job + '"'));
  assert.equal(retry.status, 202);
  assert.equal(retry.headers.get('location'), job);
  assert.equal((await upload(input + ' ', form)).status, 409);
  assert.equal((await upload(input, { ...form, encoding: 'SWU' })).status, 409);
  assert.equal((await upload(input, { ...form, format: 'csv' })).status, 409);
  assert.equal((await upload(input, { ...form, mode: 'update' })).status, 409);
  const id = job.split('/').at(-1);
  assert.deepEqual((await owner.query('SELECT id FROM jobs')).rows, [{ id }]);
  const chunks = await owner.query('SELECT job_id, data FROM import_inputs ORDER BY ordinal');
  assert.ok(chunks.rows.every(row => row.job_id === id));
  assert.equal(Buffer.concat(chunks.rows.map(row => row.data)).toString(), input);
  assert.equal((await get(job)).headers.get('cache-control'), 'private, no-store');
  assert.match(await page(job), /Queued/);
  assert.equal((await fetch(origin + job)).status, 404);
  await owner.query('UPDATE collection_grants SET level=4');
  assert.equal((await get(job)).status, 404);
  assert.equal((await upload(input, form)).status, 403);
});

test('older create and update receipts sharing a key each replay only their own upload', async () => {
  const form = controls(await page(path));
  const created = (await upload(input, form)).headers.get('location');
  const updated = (await upload(input, { mode: 'update' })).headers.get('location');
  assert.notEqual(created, updated);
  // Reproduce the original mode-scoped uniqueness rule.
  await owner.query("UPDATE jobs SET request_key=$1 WHERE mode='update'", [form.key]);
  const stored = async () => (await owner.query(`SELECT j.id, j.mode, i.ordinal, i.data
    FROM jobs j FULL JOIN import_inputs i ON i.job_id=j.id ORDER BY j.id, i.ordinal`)).rows;
  const before = await stored();
  for (const [mode, link] of [['create', created], ['update', updated]]) {
    const response = await upload(input, { ...form, mode });
    assert.equal(response.status, 202);
    assert.equal(response.headers.get('location'), link);
  }
  assert.equal((await upload(input + ' ', form)).status, 409);
  assert.deepEqual(await stored(), before);
});

test('the upload form recovers safe choices and requires an explicit operation', async () => {
  const body = new FormData();
  for (const [key, value] of Object.entries(controls(await page(path)))) body.set(key, value);
  body.set('format', 'json');
  body.set('encoding', 'SWU');
  body.set('file', new Blob([input]), 'private.json');
  const response = await post(path, body);
  await assertUploadRejected(response, 422);
  const html = await response.text();
  assert.match(html, /Check the file/);
  assert.doesNotMatch(html, /private.json|Orchid/);
  assert.ok(controls(html).key);
});

test('oversize files and missing encoding never enqueue a job', async () => {
  const form = controls(await page(path));
  assert.equal((await upload(input, { ...form, csrf: 'wrong' })).status, 403);
  assert.equal((await upload(input, { ...form, encoding: '' })).status, 422);
  assert.equal((await upload(Buffer.alloc(50_000_001), form)).status, 413);
  assert.equal((await upload(input, form)).status, 202);
});

async function work() {
  const { importWorker } = await import('../dist/import-worker.js');
  await importWorker(db, env)();
}

test('worker stages an immutable preview and reports only safe row errors', async () => {
  const job = (await upload()).headers.get('location');
  await work();
  const preview = await page(job);
  assert.match(preview, /Insertions 1/);
  assert.match(preview, /Updates 0/);
  assert.match(preview, /Orchid/);
  assert.match(controls(preview).digest, /^[a-f0-9]{64}$/);
  assert.ok(controls(preview).revision);
  assert.doesNotMatch(await page(collection), /Orchid/);
  const bad = (await upload(json([{ sign, terms: [] }, { sign: 'private invalid sign', terms: [] }]))).headers.get('location');
  await work();
  const error = await page(bad);
  assert.match(error, /Row 2 · sign/);
  assert.doesNotMatch(error, /private invalid sign|Approve/);
});

test('validation progress precedes the five-Entry sample and cannot publish changes', async t => {
  const batch = json(Array.from({ length: 201 }, (_, i) => ({ sign, terms: ['Orchid-' + (i + 1)] })));
  const job = (await upload(batch)).headers.get('location');
  await owner.query(`
    CREATE FUNCTION hold_last_row() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN PERFORM pg_advisory_xact_lock(21); RETURN NEW; END $$;
    CREATE TRIGGER hold_last_row BEFORE INSERT ON import_rows FOR EACH ROW
      WHEN (NEW.ordinal=201) EXECUTE FUNCTION hold_last_row();
    SELECT pg_advisory_lock(21)`);
  t.after(() => owner.query('DROP FUNCTION hold_last_row() CASCADE'));
  const running = work();
  try {
    for (let attempt = 0; ; attempt++) {
      const progress = await page(job);
      assert.doesNotMatch(progress, /Approve|Orchid/);
      if (progress.includes('Rows checked 200')) break;
      assert.ok(attempt < 100, 'Expected a validation heartbeat');
      await delay(100);
    }
  } finally {
    await owner.query('SELECT pg_advisory_unlock(21)');
    await running;
  }
  const preview = await page(job);
  assert.match(preview, /Insertions 201 · Updates 0/);
  assert.match(preview, /Collection revision 1 · Policy revision 1/);
  assert.deepEqual(preview.match(/Orchid-\d+/g), ['Orchid-1', 'Orchid-2', 'Orchid-3', 'Orchid-4', 'Orchid-5']);
  assert.equal((await owner.query('SELECT FROM entries WHERE collection_id=$1', [cid])).rowCount, 1);
  assert.equal((await owner.query('SELECT FROM entry_revisions')).rowCount, 0);
});

test('CSV reports localized encoding and update ID errors without disclosing input', async () => {
  const csv = 'version,encoding,id,legacy_sid,sign,signtext,terms,text,source,detail,attribution,created_at,updated_at,media\n' +
    `1,FSW,private-id,,${sign},,[],Secret,,,,,,[]\n`;
  for (const [encoding, issue] of [['SWU', 'encoding (Codificação)'], ['FSW', 'id (ID da entrada)']]) {
    const job = (await upload(csv, { format: 'csv', mode: 'update', encoding })).headers.get('location');
    await work();
    const error = await page(job.replace('/en/', '/pt-BR/'));
    assert.ok(error.replace(/\s+/g, ' ').includes('Linha 1 · ' + issue));
    assert.doesNotMatch(error, /private-id|Secret|Aprovar/);
  }
  assert.equal((await owner.query('SELECT FROM import_rows')).rowCount, 0);
  assert.match(await page(collection), /Flower/);
});

test('the worker refuses ownership claims before an import can reach approval', async () => {
  const forged = json([{ sign, terms: ['Orchid'], usr: 'Secret', owner_id: cid,
    entry_owners: [{ username: 'Secret', provenance: 'reviewed' }] }]);
  const job = (await upload(forged)).headers.get('location');
  await work();
  const failure = await page(job);
  assert.match(failure, /Import failed/);
  assert.doesNotMatch(failure, /Secret|Orchid|Approve/);
  assert.equal((await owner.query('SELECT FROM import_rows')).rowCount, 0);
});

test('policy and foreign targets cannot override the upload route or leave staged rows', async () => {
  const other = '00000000-0000-4000-8000-000000000002';
  const row = { sign, terms: ['Secret'] };
  for (const extra of [{ owner_id: cid }, { public_level: 1 }, { collection_id: other }]) {
    await assertUploadRejected(await upload(input, extra), 422);
  }
  for (const header of [{ policy: { public_level: 1 } }, { collection: other }, { collection: { id: other } }]) {
    // Metadata may follow an entire staged batch.
    const bytes = JSON.stringify({ entries: Array(201).fill(row), version: 1, encoding: 'FSW', collection: cid, ...header });
    const job = (await upload(bytes)).headers.get('location');
    await work();
    const failure = await page(job);
    assert.match(failure, /Import failed/);
    assert.doesNotMatch(failure, /Secret|Approve/);
    assert.equal((await owner.query('SELECT FROM import_rows')).rowCount, 0);
  }
  assert.deepEqual((await owner.query('SELECT public_level, policy_revision, content_revision FROM collections WHERE id=$1', [cid])).rows,
    [{ public_level: 0, policy_revision: 1, content_revision: 1 }]);
  assert.doesNotMatch(await page(collection), /Secret/);
});

test('update mode validates each ID against the target Collection before approval', async () => {
  const foreign = '20000000-0000-4000-8000-000000000001';
  await owner.query('INSERT INTO entries (id,collection_id,sign) SELECT $1,id,$2 FROM collections WHERE legacy_sgn=43', [foreign, sign]);
  const job = (await upload(json([{ id: foreign, sign, terms: [] }]), { mode: 'update' })).headers.get('location');
  await work();
  assert.match(await page(job), /Row 1 · id/);
});

async function approve(job, changes = {}) {
  return post(job, new URLSearchParams({ ...controls(await page(job)), ...changes }));
}

test('identical previews require approval at the reviewed job only', async () => {
  const first = (await upload()).headers.get('location');
  const second = (await upload()).headers.get('location');
  await work();
  await work();
  await owner.query('UPDATE jobs SET updated_at=now()');
  const form = controls(await page(first));
  assert.equal(form.digest, controls(await page(second)).digest);
  assert.equal((await post(second, new URLSearchParams(form))).status, 409);
  assert.equal((await approve(first, { review: 'invalid' })).status, 409);
  await work();
  assert.deepEqual((await owner.query('SELECT status FROM jobs')).rows, [{ status: 'preview' }, { status: 'preview' }]);
  assert.doesNotMatch(await page(collection), /Orchid/);
});

test('only the approved digest and revision publish, once, through word and sign search', async () => {
  const form = controls(await page(path));
  const job = (await upload(input, form)).headers.get('location');
  await work();
  assert.equal((await approve(job, { digest: '0'.repeat(64) })).status, 409);
  assert.equal((await approve(job, { revision: '999' })).status, 409);
  const approval = controls(await page(job));
  assert.equal((await approve(job, { policy_revision: '999' })).status, 409);
  const responses = await Promise.all([post(job, new URLSearchParams(approval)), post(job, new URLSearchParams(approval))]);
  assert.deepEqual(responses.map(response => response.status), [303, 303]);
  assert.doesNotMatch(await page(collection), /Orchid/);
  await Promise.all([work(), work()]);
  assert.match(await page(job), /Import complete/);
  assert.equal((await upload(input, form)).headers.get('location'), job);
  assert.equal((await approve(job, approval)).status, 303);
  await work();
  const results = await page(collection + '/search?q=orchid');
  assert.equal(results.match(/Orchid/g)?.length, 1);
  const { rows: [created] } = await owner.query("SELECT entry_id FROM terms WHERE term='Orchid'");
  const split = await page(collection + '/entries/' + created.entry_id);
  assert.deepEqual(split.match(/Revision [0-9]+/g), ['Revision 1']);
  assert.match(split, /Unknown contributor.*Revision 1.*Imported.*Terms · Sign/s);
  assert.match(await page(collection + '/search?type=sign&q=' + sign), /Orchid/);
  assert.doesNotMatch(await page(collection + '?list=mine'), /Orchid/);
  assert.equal((await owner.query('SELECT owner_id FROM entries WHERE id=$1', [created.entry_id])).rows[0].owner_id, null);
  assert.equal((await owner.query('SELECT FROM legacy_entry_owners')).rowCount, 0);
});

test('the completion receipt identifies the applied batch even after cleanup and later edits', async () => {
  const job = (await upload(json([{ sign, terms: ['Orchid'] }, { sign, terms: ['Iris'] }]))).headers.get('location');
  await work();
  const form = controls(await page(job));
  assert.equal((await post(job, new URLSearchParams(form))).status, 303);
  assert.match(await page(job), /Waiting to apply/);
  await work();
  await owner.query("UPDATE jobs SET updated_at=now()-interval '2 days'; UPDATE collections SET content_revision=3");
  await work();
  for (let read = 0; read < 2; read++) {
    const receipt = await page(job);
    assert.match(receipt, /Import complete/);
    assert.match(receipt, /Entries applied 2/);
    assert.match(receipt, /Collection revision 2/);
    assert.ok(receipt.includes(form.digest) && receipt.includes(job.split('/').at(-1)));
    assert.doesNotMatch(receipt, /Orchid|Iris|Approve import|Retry import/);
    await work();
  }
  assert.equal((await owner.query('SELECT FROM import_rows')).rowCount, 0);
  assert.equal((await owner.query("SELECT FROM terms WHERE term IN ('Orchid','Iris')")).rowCount, 2);
  assert.equal((await owner.query("SELECT FROM audit_events WHERE action='entry-import'")).rowCount, 1);
  assert.equal((await page(collection + '/search?q=iris')).match(/Iris/g)?.length, 1);
});

test('validation rolls back at the first batch boundary after heartbeat loss', async t => {
  const batch = json(Array.from({ length: 401 }, () => ({ sign, terms: ['Orchid'] })));
  assert.equal((await upload(batch)).status, 202);
  // A sequence records attempted batches even when staging rolls back.
  await owner.query(`
    CREATE SEQUENCE staged_batches;
    CREATE FUNCTION block_batch() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$
    BEGIN
      PERFORM nextval('staged_batches');
      PERFORM pg_advisory_xact_lock(20);
      RETURN NULL;
    END $$;
    CREATE TRIGGER block_batch BEFORE INSERT ON import_rows FOR EACH STATEMENT EXECUTE FUNCTION block_batch()`);
  t.after(() => owner.query('DROP FUNCTION block_batch() CASCADE; DROP SEQUENCE staged_batches'));
  await owner.query('SELECT pg_advisory_lock(20)');
  const running = work();
  try {
    for (let attempt = 0; !(await owner.query('SELECT is_called FROM staged_batches')).rows[0].is_called; attempt++) {
      assert.ok(attempt < 100);
      await delay(20);
    }
    await owner.query('UPDATE jobs SET lease=gen_random_uuid()');
    await delay(5500);
  } finally {
    await owner.query('SELECT pg_advisory_unlock(20)');
    await running;
  }
  assert.equal((await owner.query('SELECT last_value FROM staged_batches')).rows[0].last_value, '1');
  assert.equal((await owner.query('SELECT FROM import_rows')).rowCount, 0);
});

function startWorker(t) {
  const child = spawn(process.execPath, ['dist/worker.js', '--once'], {
    env: { ...env, NODE_EXTRA_CA_CERTS: listen.certPath },
  });
  t.after(() => child.kill());
  return { child, done: once(child, 'exit') };
}

test('a restart during application rolls back the first Entry and applies the whole batch once', async t => {
  const job = (await upload(json([{ sign, terms: ['Orchid'] }, { sign, terms: ['Iris'] }]))).headers.get('location');
  await work();
  assert.equal((await approve(job)).status, 303);
  await owner.query(`
    CREATE FUNCTION hold_second() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN PERFORM pg_advisory_xact_lock(22); RETURN NEW; END $$;
    CREATE TRIGGER hold_second BEFORE INSERT ON terms FOR EACH ROW
      WHEN (NEW.term='Iris') EXECUTE FUNCTION hold_second();
    SELECT pg_advisory_lock(22)`);
  t.after(() => owner.query('DROP FUNCTION hold_second() CASCADE'));
  const first = startWorker(t);
  try {
    for (let attempt = 0; ; attempt++) {
      if ((await owner.query('SELECT FROM pg_locks WHERE NOT granted AND pg_backend_pid()=ANY(pg_blocking_pids(pid))')).rowCount) break;
      assert.ok(attempt < 250, 'Expected the worker to reach the second Entry');
      await delay(20);
    }
    const status = await page(job);
    assert.match(status, /Applying the batch.*2/);
    assert.doesNotMatch(status, /Orchid|Iris|Approve import/);
    assert.equal((await owner.query("SELECT FROM terms WHERE term IN ('Orchid','Iris')")).rowCount, 0);
  } finally {
    first.child.kill('SIGKILL');
    await first.done;
    await owner.query('SELECT pg_advisory_unlock(22)');
  }
  await owner.query("UPDATE jobs SET lease_until=now()-interval '1 minute'");
  assert.equal((await owner.query('SELECT FROM entry_revisions')).rowCount, 0);
  assert.equal((await owner.query("SELECT FROM terms WHERE term IN ('Orchid','Iris')")).rowCount, 0);
  assert.deepEqual(await startWorker(t).done, [0, null]);
  assert.match(await page(job), /Entries applied 2/);
  assert.equal((await owner.query('SELECT FROM entry_revisions')).rowCount, 2);
  assert.equal((await owner.query("SELECT FROM audit_events WHERE action='entry-import'")).rowCount, 1);
});

if (process.env.LONG_IMPORT) test('recover a killed worker and keep a long validation leased', async t => {
  const bytes = json(Array.from({ length: 500 }, (_, i) => ({ sign, terms: ['Orchid' + i] })));
  const start = performance.now();
  const ack = await upload(bytes);
  assert.equal(ack.status, 202);
  const job = ack.headers.get('location');
  const elapsed = performance.now() - start;
  t.diagnostic('Acknowledged in ' + Math.round(elapsed) + ' ms');
  assert.ok(elapsed < 10000);
  await owner.query(`
    CREATE FUNCTION slow_import() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN PERFORM pg_advisory_xact_lock(19); RETURN NULL; END $$;
    CREATE TRIGGER slow_import BEFORE INSERT ON import_rows FOR EACH STATEMENT EXECUTE FUNCTION slow_import();
  `);
  await owner.query('BEGIN; SELECT pg_advisory_xact_lock(19)');
  try {
    const first = startWorker(t);
    for (let attempt = 0; attempt < 30 && !(await page(job)).includes('Processing'); attempt++) await delay(100);
    assert.match(await page(job), /Processing/);
    first.child.kill('SIGKILL');
    await first.done;
    await delay(31000);
    const second = startWorker(t);
    // Deliberately hold validation beyond the proxy deadline and three lease periods.
    await delay(103000);
    const contender = startWorker(t);
    assert.deepEqual(await Promise.race([contender.done, delay(5000)]), [0, null]);
    assert.match(await page(job), /Processing/);
    await owner.query('COMMIT');
    assert.deepEqual(await second.done, [0, null]);
    assert.match(await page(job), /Insertions 500/);
    assert.equal((await approve(job)).status, 303);
    await work();
    assert.match(await page(job), /Import complete/);
  } finally {
    await owner.query('ROLLBACK; DROP FUNCTION slow_import() CASCADE');
  }
});

if (process.env.LONG_IMPORT) test('a long application keeps its lease while holding the job lock', async t => {
  const job = (await upload(json(Array.from({ length: 34 }, () => ({ sign, terms: ['Orchid'] }))))).headers.get('location');
  await work();
  assert.equal((await approve(job)).status, 303);
  await owner.query(`
    CREATE FUNCTION slow_entry() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN PERFORM pg_sleep(1); RETURN NEW; END $$;
    CREATE TRIGGER slow_entry BEFORE INSERT ON entries FOR EACH ROW EXECUTE FUNCTION slow_entry()`);
  t.after(() => owner.query('DROP FUNCTION slow_entry() CASCADE'));
  await work();
  assert.deepEqual((await owner.query('SELECT status, progress FROM jobs')).rows,
    [{ status: 'succeeded', progress: 34 }]);
  assert.equal((await owner.query("SELECT FROM terms WHERE term='Orchid'")).rowCount, 34);
});

if (process.env.LONG_IMPORT) test('late session closure after lease renewal pauses the rolled back batch', async t => {
  const job = await approved();
  const entries = async () => (await owner.query('SELECT id FROM entries WHERE collection_id=$1 ORDER BY id', [cid])).rows;
  const before = await entries();
  await owner.query(`
    CREATE FUNCTION close_importer() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$
    BEGIN
      IF OLD.status='queued' AND NEW.status='running' THEN
        NEW.lease_until=clock_timestamp()+interval '8 seconds';
      ELSIF NEW.status='succeeded' THEN
        PERFORM pg_sleep(4);
        UPDATE partner_session_status SET closing_at=clock_timestamp() WHERE session_id=NEW.session_id;
      END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER close_importer BEFORE UPDATE ON jobs FOR EACH ROW EXECUTE FUNCTION close_importer();
    CREATE FUNCTION delay_entry() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN PERFORM pg_sleep(5.5); RETURN NEW; END $$;
    CREATE TRIGGER delay_entry BEFORE INSERT ON entries FOR EACH ROW EXECUTE FUNCTION delay_entry()`);
  t.after(() => owner.query('DROP FUNCTION close_importer(), delay_entry() CASCADE'));
  await work();
  assert.match(await page(job), /approve to continue/);
  assert.deepEqual(await entries(), before);
  assert.equal((await owner.query("SELECT FROM terms WHERE term='Orchid'")).rowCount, 0);
  assert.equal((await owner.query("SELECT FROM audit_events WHERE action='entry-import'")).rowCount, 0);
  assert.equal((await owner.query('SELECT FROM entry_revisions')).rowCount, 0);
  assert.equal((await owner.query('SELECT content_revision FROM collections WHERE id=$1', [cid])).rows[0].content_revision, 1);
});

async function approved() {
  const job = (await upload()).headers.get('location');
  await work();
  assert.equal((await approve(job)).status, 303);
  return job;
}

test('a duplicate approval acknowledges the receipt if application finishes during UserInfo', async t => {
  const job = (await upload()).headers.get('location');
  await work();
  const form = controls(await page(job));
  const submit = () => post(job, new URLSearchParams(form));
  const entered = Promise.withResolvers();
  const resume = Promise.withResolvers();
  t.after(() => resume.resolve());
  provider.response.onUserInfo = async () => {
    delete provider.response.onUserInfo;
    entered.resolve();
    await resume.promise;
  };
  const delayed = submit();
  await entered.promise;
  assert.equal((await submit()).status, 303);
  await work();
  assert.match(await page(job), /Import complete/);
  resume.resolve();
  assert.equal((await delayed).status, 303);
  assert.deepEqual((await owner.query('SELECT status, attempts FROM jobs')).rows,
    [{ status: 'succeeded', attempts: 1 }]);
});

test('a stale approval form cannot queue a preview after Collection content, policy or geography drift', async t => {
  const job = (await upload()).headers.get('location');
  await work();
  const form = controls(await page(job));
  t.after(() => { delete provider.response.onUserInfo; });
  for (const change of ["region='BR-RJ'", 'policy_revision=2', 'content_revision=2']) {
    provider.response.onUserInfo = async () => {
      await owner.query('UPDATE collections SET ' + change + ' WHERE legacy_sgn=42');
    };
    assert.equal((await post(job, new URLSearchParams(form))).status, 409, change);
    assert.deepEqual((await owner.query('SELECT status FROM jobs')).rows, [{ status: 'preview' }]);
    await owner.query("UPDATE collections SET region='BR-SP', policy_revision=1, content_revision=1 WHERE legacy_sgn=42");
  }
});

async function finishChallenge(challenge) {
  const redirect = await fetch(challenge.headers.get('location'), { redirect: 'manual' });
  return fetch(redirect.headers.get('location'), { redirect: 'manual', headers: {
    cookie: cookie + '; ' + challenge.headers.get('set-cookie').split(';')[0],
  } });
}

test('access expiry on submission returns to review without replaying approval', async () => {
  const job = (await upload()).headers.get('location');
  await work();
  const form = controls(await page(job));
  await owner.query("UPDATE partner_sessions SET access_expires_at=now()-interval '1 minute'");
  const challenge = await post(job, new URLSearchParams(form));
  assert.equal(challenge.status, 303);
  assert.equal(new URL(challenge.headers.get('location')).searchParams.get('prompt'), 'none');
  const end = await finishChallenge(challenge);
  const review = end.headers.get('location');
  assert.equal(review, job + '?continued=1');
  assert.equal((await post(job, new URLSearchParams(form))).status, 409);
  await work();
  assert.doesNotMatch(await page(collection), /Orchid/);
  const current = controls(await page(review));
  assert.equal((await post(job, new URLSearchParams(current))).status, 303);
  await work();
  assert.match(await page(job), /Import complete/);
});

test('recent authentication expires after approval and requires a fresh confirmation', async () => {
  const job = await approved();
  await owner.query("UPDATE partner_sessions SET recent_auth_time=now()-interval '16 minutes'");
  await work();
  assert.doesNotMatch(await page(collection), /Orchid/);
  assert.match(await page(job), /approve to continue/);
  const old = controls(await page(job));
  const challenge = await approve(job, { returnTo: path });
  assert.equal(new URL(challenge.headers.get('location')).searchParams.get('max_age'), '900');
  const end = await finishChallenge(challenge);
  assert.equal(end.headers.get('location'), job);
  const replay = await post(job, new URLSearchParams(old));
  assert.equal(replay.status, 409);
  assert.match(await replay.text(), /Review the import again/);
  await work();
  const review = await page(job);
  assert.ok(review.includes('action="' + job + '"'));
  assert.match(review, /approve to continue/);
  assert.doesNotMatch(await page(collection), /Orchid/);
  assert.equal((await approve(job)).status, 303);
  await work();
  assert.match(await page(job), /Import complete/);
});

for (const [reason, change] of [
  ['a job queued before approval binding', 'UPDATE jobs SET approval_marker=NULL'],
  ['authorization renewal after approval', 'UPDATE partner_sessions SET authorization_revision=authorization_revision+1'],
]) {
  test(reason + ' pauses application for another review', async () => {
    const job = await approved();
    await owner.query(change);
    await work();
    const paused = await page(job);
    assert.match(paused, /approve to continue/);
    assert.match(paused, /Orchid/);
    assert.doesNotMatch(await page(collection), /Orchid/);
    assert.equal((await owner.query("SELECT FROM audit_events WHERE action='entry-import'")).rowCount, 0);
    assert.equal((await approve(job)).status, 303);
    await work();
    assert.match(await page(job), /Entries applied 1/);
  });
}

test('revoking Collection admin after approval prevents application and status access', async () => {
  const job = await approved();
  await owner.query('UPDATE collection_grants SET level=1');
  await work();
  assert.equal((await get(job)).status, 404);
  assert.doesNotMatch(await page(collection), /Orchid/);
});

test('apply checks fresh Site Grants when required', async t => {
  await owner.query('UPDATE collections SET require_site_grant=true');
  provider.response.profile = { site_grants: [{ site: '*', scope: 'country', role: 'admin', country: 'BR' }] };
  t.after(() => { delete provider.response.profile; });
  const job = await approved();
  const activity = async () => (await owner.query('SELECT last_activity FROM partner_sessions')).rows;
  const before = await activity();
  provider.response.profile.site_grants = [];
  await work();
  assert.deepEqual(await activity(), before);
  assert.match(await page(job), /approve to continue/);
  assert.doesNotMatch(await page(collection), /Orchid/);
  assert.equal((await approve(job)).status, 403);
  provider.response.profile.site_grants = [{ site: '*', scope: 'country', role: 'admin', country: 'BR' }];
  assert.equal((await approve(job)).status, 303);
  await work();
  assert.match(await page(job), /Import complete/);
});

test('policy drift during worker authorization fails the reviewed batch without publication', async t => {
  const job = await approved();
  provider.response.onUserInfo = () => owner.query("UPDATE collections SET region='BR-RJ' WHERE legacy_sgn=42");
  t.after(() => { delete provider.response.onUserInfo; });
  await work();
  assert.match(await page(job), /Import failed/);
  assert.doesNotMatch(await page(collection), /Orchid/);
});

test('a stale Collection and a changed staged batch both roll back without partial publication', async () => {
  const stale = await approved();
  await owner.query('UPDATE collections SET content_revision=content_revision+1');
  await work();
  assert.match(await page(stale), /Import failed/);
  const job = (await upload(json([{ sign, terms: ['Orchid'] }, { sign, terms: ['Iris'] }]))).headers.get('location');
  await work();
  await approve(job);
  await owner.query("UPDATE import_rows SET payload=replace(payload,'Iris','Daisy') WHERE ordinal=2");
  await work();
  const failure = await page(job);
  assert.match(failure, /Import failed/);
  assert.match(failure, /Checksum/);
  assert.match(failure, /No Entries changed/);
  assert.ok(controls(failure).key);
  assert.doesNotMatch(await page(collection), /Orchid|Daisy|Iris/);
  assert.equal((await owner.query("SELECT FROM audit_events WHERE action='entry-import'")).rowCount, 0);
  assert.equal((await owner.query('SELECT FROM entry_revisions')).rowCount, 0);
  assert.equal((await owner.query('SELECT content_revision FROM collections WHERE id=$1', [cid])).rows[0].content_revision, 2);
});

test('retry before preview needs recent admin access but only the reviewed batch needs the matching Site Grant', async t => {
  await owner.query('UPDATE collections SET require_site_grant=true');
  provider.response.profile = { site_grants: [] };
  t.after(() => { delete provider.response.profile; });
  const job = (await upload()).headers.get('location');
  await owner.query('UPDATE jobs SET attempts=3');
  await work();
  const retry = controls(await page(job));
  assert.equal(retry.action, 'retry');
  assert.equal(retry.digest, undefined);
  await owner.query("UPDATE partner_sessions SET recent_auth_time=now()-interval '16 minutes'");
  const challenge = await post(job, new URLSearchParams(retry));
  assert.equal(new URL(challenge.headers.get('location')).searchParams.get('max_age'), '900');
  await owner.query('UPDATE partner_sessions SET recent_auth_time=now()');
  provider.response.onUserInfo = async () => {
    delete provider.response.onUserInfo;
    await owner.query('UPDATE collections SET content_revision=2');
  };
  assert.equal((await post(job, new URLSearchParams(retry))).status, 303);
  await work();
  const preview = controls(await page(job));
  assert.equal(preview.revision, '2');
  const submit = () => post(job, new URLSearchParams(preview));
  const grant = { site: '*', scope: 'region', country: 'BR', region: 'BR-SP', role: 'admin' };
  for (const wrong of [{ ...grant, role: 'manage' }, { ...grant, region: 'BR-RJ' }]) {
    provider.response.profile.site_grants = [wrong];
    assert.equal((await submit()).status, 403);
  }
  provider.response.profile.site_grants = [grant];
  assert.equal((await submit()).status, 303);
});

test('an abandoned third application offers manual retry without starting attempt four', async () => {
  const job = await approved();
  await owner.query(`UPDATE jobs SET status='running', attempts=3, lease=gen_random_uuid(),
    lease_until=clock_timestamp()-interval '1 minute', updated_at=clock_timestamp()-interval '1 hour'`);
  await work();
  assert.deepEqual((await owner.query(`SELECT status, attempts, lease, lease_until,
    updated_at>created_at AS refreshed FROM jobs`)).rows,
    [{ status: 'retryable', attempts: 3, lease: null, lease_until: null, refreshed: true }]);
  assert.doesNotMatch(await page(collection), /Orchid/);
  assert.equal(controls(await page(job)).action, 'retry');
});

test('a transient failure permits bounded retries and manual retry after exhaustion', async t => {
  const job = await approved();
  provider.response.userInfoUnavailable = true;
  t.after(() => { delete provider.response.userInfoUnavailable; });
  await work();
  assert.match(await page(job), /Queued/);
  for (let i = 0; i < 2; i++) {
    await owner.query('UPDATE jobs SET available_at=now()');
    await work();
  }
  const status = await page(job);
  assert.match(status, /Retry/);
  assert.match(status, /3 \/ 3/);
  assert.match(status, /No Entries changed/);
  delete provider.response.userInfoUnavailable;
  assert.equal((await post(job, new URLSearchParams(controls(status)))).status, 303);
  await work();
  assert.match(await page(job), /Import complete/);
});

test('a worker returning after takeover cannot publish the same batch', async t => {
  const job = await approved();
  const entered = Promise.withResolvers();
  const resume = Promise.withResolvers();
  t.after(() => resume.resolve());
  provider.response.onUserInfo = async () => {
    delete provider.response.onUserInfo;
    entered.resolve();
    await resume.promise;
  };
  const first = work();
  await entered.promise;
  await owner.query("UPDATE jobs SET lease_until=now()-interval '1 minute'");
  await work();
  assert.match(await page(job), /Import complete/);
  resume.resolve();
  await first;
  assert.match(await page(job), /Import complete/);
  assert.equal((await page(collection)).match(/Orchid/g)?.length, 1);
  const id = job.split('/').at(-1);
  assert.deepEqual((await owner.query(`SELECT j.status, j.progress, j.lease, c.content_revision,
    a.revision, a.correlation_id FROM jobs j JOIN collections c ON c.id=j.collection_id
    JOIN audit_events a ON a.collection_id=c.id WHERE a.action='entry-import'`)).rows,
    [{ status: 'succeeded', progress: 1, lease: null, content_revision: 2, revision: 2, correlation_id: id }]);
});

test('policy and content changes retire the review and its approval controls', async () => {
  const job = (await upload()).headers.get('location');
  await work();
  const form = controls(await page(job));
  for (const column of ['content_revision', 'policy_revision']) {
    await owner.query('UPDATE collections SET ' + column + '=2 WHERE id=$1', [cid]);
    const stale = await page(job);
    assert.match(stale, /The Collection changed.*Upload the file again/);
    assert.doesNotMatch(stale, /Orchid|Approve import/);
    assert.equal((await post(job, new URLSearchParams(form))).status, 409);
    await owner.query('UPDATE collections SET ' + column + '=1 WHERE id=$1', [cid]);
  }
  await work();
  assert.doesNotMatch(await page(collection), /Orchid/);
});

test('expired previews lose their approval controls and cannot be replayed', async () => {
  const job = (await upload()).headers.get('location');
  await work();
  const form = controls(await page(job));
  await owner.query("UPDATE jobs SET updated_at=now()-interval '2 days'");
  const beforeCleanup = await page(job);
  assert.match(beforeCleanup, /Expired/);
  assert.ok(controls(beforeCleanup).key);
  assert.doesNotMatch(beforeCleanup, /Orchid|Approve/);
  assert.equal((await post(job, new URLSearchParams(form))).status, 409);
  await work();
  const status = await page(job);
  assert.match(status, /Expired/);
  assert.doesNotMatch(status, /Orchid|Approve/);
  assert.equal((await approve(job, form)).status, 409);
});

test('a CSV update keeps the Entry identity and replaces its terms and search projections', async () => {
  const eid = '10000000-0000-4000-8000-000000000001';
  const { rows: [author] } = await owner.query(`INSERT INTO principals(issuer, subject)
    VALUES ('https://author.invalid', 'author') RETURNING id`);
  await owner.query("UPDATE entries SET topic='Garden plants', owner_id=$2 WHERE id=$1", [eid, author.id]);
  const csv = 'version,encoding,id,legacy_sid,sign,signtext,terms,text,source,detail,attribution,created_at,updated_at,media\n' +
    `1,FSW,${eid},23,R520x520S10011490x490,,"[""Lily"",""Lírio""]","line 1\nline 2",,,Uploaded author,,,[]\n`;
  const job = (await upload(csv, { format: 'csv', mode: 'update' })).headers.get('location');
  await work();
  assert.match(await page(job), /Updates 1/);
  await approve(job);
  await work();
  assert.match(await page(job), /Import complete/);
  const entry = await page(collection + '/entries/' + eid);
  assert.match(entry, /Garden plants/);
  assert.match(entry, /Uploaded author/);
  assert.equal((await owner.query('SELECT FROM legacy_entry_owners')).rowCount, 0);
  assert.equal((await owner.query('SELECT owner_id FROM entries WHERE id=$1', [eid])).rows[0].owner_id, author.id);
  assert.match(entry, /Original credit.*Demo author/s);
  assert.deepEqual(entry.match(/Revision [0-9]+/g), ['Revision 2']);
  assert.match(entry, /Revision 2.*Imported.*Terms · Sign · Passage · Description · Notes · Source · Attribution/s);
  assert.match(entry, /Earlier revisions are unavailable/);
  assert.match(entry, /Lily[\s\S]*Lírio/);
  assert.doesNotMatch(entry, /Flower/);
  assert.doesNotMatch(await page(collection + '/search?q=flower'), new RegExp(eid));
  assert.match(await page(collection + '/search?type=sign&q=R520x520S10011490x490'), new RegExp(eid));
});

test('status polling stays available while a worker holds the session write lock', async () => {
  const job = await approved();
  await owner.query('BEGIN; SELECT id FROM partner_sessions FOR UPDATE');
  try {
    const response = await fetch(origin + job, { headers: { cookie }, signal: AbortSignal.timeout(1000) });
    assert.equal(response.status, 200);
  } finally {
    await owner.query('ROLLBACK');
  }
});

test('the full 50 MB file limit is accepted and malformed UTF-8 fails privately in the worker', async () => {
  const bytes = Buffer.alloc(50_000_000, ' ');
  bytes.write(input);
  bytes[bytes.length - 1] = 255;
  const ack = await upload(bytes);
  assert.equal(ack.status, 202);
  await work();
  assert.match(await page(ack.headers.get('location')), /Import failed/);
});

for (const [reason, change] of [
  ['Collection Grant', 'DELETE FROM collection_grants'],
  ['session', "UPDATE partner_sessions SET last_activity=now()-interval '3 hours'"],
]) {
  test('a blocked preview read cannot outlive the uploader’s ' + reason, async () => {
    const job = (await upload()).headers.get('location');
    await work();
    const denied = await changeWhileBlocked('jobs', 'ACCESS EXCLUSIVE', () => get(job), change);
    assert.equal(denied.status, 404);
    assert.doesNotMatch(await denied.text(), /Orchid|Jardim|Approve/);
    assert.deepEqual((await owner.query('SELECT status FROM jobs')).rows, [{ status: 'preview' }]);
  });
}

test('even another admin cannot see or approve the owner’s preview', async t => {
  const job = (await upload()).headers.get('location');
  await work();
  const form = controls(await page(job));
  t.after(() => owner.query(`UPDATE partner_sessions SET principal_id=(
    SELECT id FROM principals WHERE issuer=$1 AND subject<>'another-admin')`, [provider.issuer]));
  await owner.query(`WITH other AS (
    INSERT INTO principals (issuer,subject) VALUES ($1,'another-admin') RETURNING id
  ), admin AS (
    INSERT INTO collection_grants (collection_id,principal_id,level,grantor_id,origin)
    SELECT $2,id,5,id,'fixture' FROM other
  ) UPDATE partner_sessions SET principal_id=(SELECT id FROM other)`, [provider.issuer, cid]);
  for (const denied of [await get(job), await post(job, new URLSearchParams(form))]) {
    assert.equal(denied.status, 404);
    assert.doesNotMatch(await denied.text(), /Orchid|Jardim|Approve/);
  }
  assert.deepEqual((await owner.query('SELECT status FROM jobs')).rows, [{ status: 'preview' }]);
});

test('oversized approval forms and throttled uploads receive private, localized errors', async () => {
  const job = (await upload()).headers.get('location');
  const response = await post(job, new URLSearchParams({ digest: 'a'.repeat(3000) }));
  assert.equal(response.status, 413);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  for (let i = 0; i < 19; i++) await post(path, new URLSearchParams());
  const limited = await post(path.replace('/en/', '/pt/'), new URLSearchParams());
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get('cache-control'), 'private, no-store');
  assert.match(await limited.text(), /lang="pt"/);
});

test('temporary failure to read an input is retried, never blamed on the uploaded file', async t => {
  const job = (await upload()).headers.get('location');
  t.after(() => owner.query('GRANT SELECT ON import_inputs TO health_probe'));
  await owner.query('REVOKE SELECT ON import_inputs FROM health_probe; GRANT SELECT (job_id) ON import_inputs TO health_probe');
  await work();
  assert.match(await page(job), /Queued/);
});

function duringUpload(change) {
  return changeWhileBlocked('import_inputs', 'SHARE', upload, change);
}

async function changeWhileBlocked(table, lock, request, change) {
  await owner.query(`BEGIN; LOCK TABLE ${table} IN ${lock} MODE`);
  const pending = request();
  try {
    for (let attempt = 0; ; attempt++) {
      const waiting = await owner.query(`SELECT FROM pg_locks
        WHERE relation=$1::regclass AND NOT granted AND pg_backend_pid()=ANY(pg_blocking_pids(pid))`, [table]);
      if (waiting.rowCount) break;
      assert.ok(attempt < 200, 'Expected a request waiting on ' + table);
      await delay(10);
    }
    await owner.query('SELECT id FROM partner_sessions FOR UPDATE NOWAIT');
    await owner.query('SELECT id FROM collections FOR UPDATE NOWAIT');
    await owner.query(change);
    await owner.query('COMMIT');
  } catch (error) {
    await owner.query('ROLLBACK');
    await pending;
    throw error;
  }
  return pending;
}

async function assertUploadRejected(response, status) {
  assert.equal(response.status, status);
  assert.equal(response.headers.get('location'), null);
  assert.equal((await owner.query('SELECT FROM import_inputs')).rowCount, 0);
  assert.equal((await owner.query('SELECT FROM jobs')).rowCount, 0);
}

for (const [reason, change, status] of [
  ['policy drift', 'UPDATE collections SET policy_revision=policy_revision+1', 409],
  ['a changed Site Grant requirement', 'UPDATE collections SET require_site_grant=true', 409],
  ['visible demotion', 'UPDATE collection_grants SET level=1', 403],
  ['loss of private access', 'DELETE FROM collection_grants', 404],
  ['session expiry', "UPDATE partner_sessions SET last_activity=now()-interval '3 hours'", 401],
]) {
  test(reason + ' during upload leaves no input or job', async () => {
    const denied = await duringUpload(change);
    await assertUploadRejected(denied, status);
    assert.doesNotMatch(await denied.text(), /Jardim|Orchid|Collection settings/);
  });

  if (status !== 409) test(reason + ' also protects correction of a rejected upload', async () => {
    const oversized = () => upload(Buffer.alloc(50_000_001));
    const denied = await changeWhileBlocked('import_inputs', 'SHARE', oversized, change);
    await assertUploadRejected(denied, status);
    assert.doesNotMatch(await denied.text(), /Jardim|Collection settings|Preview/);
  });
}

test('upload needs only ordinary admin access and does not pin content before preview', async () => {
  await owner.query(`UPDATE collections SET require_site_grant=true;
    UPDATE partner_sessions SET recent_auth_time=now()-interval '16 minutes'`);
  const response = await duringUpload('UPDATE collections SET content_revision=content_revision+1');
  assert.equal(response.status, 202);
  assert.match(await page(response.headers.get('location')), /Queued/);
});

test('session closure at the final adapter check rolls back the inserted job and input', async t => {
  await owner.query(`
    CREATE FUNCTION close_uploader() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$
    BEGIN
      UPDATE partner_session_status SET closing_at=clock_timestamp() WHERE session_id=NEW.session_id;
      RETURN NEW;
    END $$;
    CREATE TRIGGER close_uploader AFTER INSERT ON jobs FOR EACH ROW EXECUTE FUNCTION close_uploader()`);
  t.after(() => owner.query('DROP FUNCTION close_uploader() CASCADE'));
  await assertUploadRejected(await upload(), 401);
});

test('a failed queue insert rolls back the upload and permits retry with the same key', async () => {
  const form = controls(await page(path));
  await owner.query('REVOKE INSERT ON jobs FROM health_probe');
  try {
    await assertUploadRejected(await upload(input, form), 503);
  } finally {
    await owner.query('GRANT INSERT ON jobs TO health_probe');
  }
  assert.equal((await upload(input, form)).status, 202);
});

test('the upload receipt is private to its Collection and issuer even for another admin', async () => {
  const job = (await upload()).headers.get('location');
  const other = '00000000-0000-4000-8000-000000000002';
  await owner.query(`INSERT INTO collection_grants (collection_id, principal_id, level, grantor_id, origin)
    SELECT $1,principal_id,5,principal_id,'fixture' FROM partner_sessions`, [other]);
  assert.equal((await get(path.replace(cid, other))).status, 200);
  assert.equal((await get(job.replace(cid, other))).status, 404);

  const alternate = await login(listen, '127.0.0.3');
  const app = express();
  const partner = await listen('127.0.0.1', app);
  app.use(createApp(db, { ...env, SIGNPUDDLE_ORIGIN: partner, OIDC_ISSUER: alternate.issuer }));
  const headers = { cookie: await signIn(partner) };
  await owner.query(`INSERT INTO collection_grants (collection_id, principal_id, level, grantor_id, origin)
    SELECT $1,p.id,5,p.id,'fixture' FROM principals p JOIN principals original USING (subject)
    WHERE p.issuer=$2 AND original.issuer=$3`, [cid, alternate.issuer, provider.issuer]);
  assert.equal((await fetch(partner + path, { headers })).status, 200);
  assert.equal((await fetch(partner + job, { headers })).status, 404);
  assert.equal((await get(job)).status, 200);
});

test('a silent return to the upload form never extends idle time', async () => {
  await owner.query("UPDATE partner_sessions SET last_activity=now()-interval '119 minutes'");
  assert.equal((await get(path + '?continued=1')).status, 200);
  await owner.query("UPDATE partner_sessions SET last_activity=last_activity-interval '2 minutes'");
  assert.equal((await get(path + '?continued=1')).status, 401);
});

test('sign-in links identify the imports list and valid jobs without reflecting malformed IDs', async () => {
  const job = path + '/00000000-0000-4000-8000-000000000002';
  for (const target of [path, job]) {
    const response = await fetch(origin + target + '?key=private');
    assert.ok((await response.text()).includes('href="/auth/sign-in?returnTo=' + encodeURIComponent(target) + '"'));
  }
  const invalid = await fetch(origin + path + '/bad');
  assert.equal(invalid.status, 404);
  assert.doesNotMatch(await invalid.text(), /returnTo=/);
});

const uploadLabels = {
  en: {
    mode: 'Operation', encoding: 'Encoding', format: 'File format', submit: 'Preview',
    invalid: 'Check the file', received: 'Upload received', status: 'Check import status',
    review: 'Review import', count: 'Updates 1', row: 'Row 1',
  },
  'pt-BR': {
    mode: 'Operação', encoding: 'Codificação', format: 'Formato do arquivo', submit: 'Pré-visualizar',
    invalid: 'Confira o arquivo', received: 'Arquivo recebido', status: 'Verificar importação',
    review: 'Revisar importação', count: 'Atualizações 1', row: 'Linha 1',
  },
  ar: {
    mode: 'العملية', encoding: 'الترميز', format: 'صيغة الملف', submit: 'معاينة',
    invalid: 'تحقق من الملف', received: 'تم استلام الملف', status: 'تحقق من حالة الاستيراد',
    review: 'مراجعة الاستيراد', count: 'التحديثات 1', row: 'الصف 1',
  },
};

const importSizes = [[390, 844], [768, 1024], [1440, 900]];

async function importBrowser(t, javaScriptEnabled) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const screen = await browser.newPage({
    javaScriptEnabled, ignoreHTTPSErrors: true, hasTouch: true,
    extraHTTPHeaders: { 'x-forwarded-for': '198.51.100.' + visitor },
  });
  screen.setDefaultTimeout(5000);
  cookie = await signIn(origin);
  await screen.context().addCookies([{ name: '__Host-signpuddle', value: cookie.split('=')[1], url: origin, secure: true }]);
  await owner.query('UPDATE collections SET name=$1 WHERE id=$2', ['Jardim'.repeat(30), cid]);
  const fits = () => screen.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
  const focused = locator => locator.evaluate(node => node === document.activeElement);
  return { screen, fits, focused };
}

for (const javaScriptEnabled of [false, true]) {
  test('localized private upload and review ' + (javaScriptEnabled ? 'with' : 'without') + ' JavaScript', async t => {
    const { screen, fits, focused } = await importBrowser(t, javaScriptEnabled);
    const id = '10000000-0000-4000-8000-000000000001';
    const entries = [{ id, sign: '𝠂𝤚𝤚񀀁𝣼𝣼', terms: ['Orquídea'], text: 'وصف'.repeat(100) }];
    const bytes = Buffer.from(JSON.stringify({ version: 1, collection: cid, encoding: 'SWU', entries }));
    const file = screen.getByLabel(/UTF-8/);
    for (const [width, height] of importSizes) {
      await screen.setViewportSize({ width, height });
      for (const [locale, labels] of Object.entries(uploadLabels)) {
        const url = origin + path.replace('/en/', '/' + locale + '/');
        assert.equal((await screen.goto(url)).status(), 200);
        assert.equal(await screen.evaluate(() => document.dir), locale === 'ar' ? 'rtl' : 'ltr');
        const options = [[labels.mode, 'update'], [labels.encoding, 'SWU'], [labels.format, 'json']];
        for (const [label, value] of options) await screen.getByLabel(label).selectOption(value);
        const button = screen.getByRole('button', { name: labels.submit });
        assert.ok(await button.evaluate(node => node.getBoundingClientRect().height >= 44));
        assert.ok(await fits());
        const selectFile = buffer => file.setInputFiles({ name: 'batch.json', mimeType: 'application/json', buffer });
        const link = screen.getByRole('link', { name: labels.status });
        const alert = screen.getByRole('alert');
        if (width === 768) {
          await selectFile(Buffer.from(bytes.toString().replace(id, 'private-id')));
          await enterAndNavigate(button);
          await link.waitFor();
          await work();
          await enterAndNavigate(link);
          assert.ok((await alert.innerText()).includes(labels.row));
          assert.doesNotMatch(await screen.getByRole('main').innerText(), /private-id|Orquídea/);
        } else {
          await selectFile(Buffer.alloc(0));
          if (width === 390) await tapAndNavigate(button);
          else await enterAndNavigate(button);
        }
        assert.ok((await alert.innerText()).includes(labels.invalid));
        assert.ok(await focused(alert));
        for (const [label, value] of options) assert.equal(await screen.getByLabel(label).inputValue(), value);
        await selectFile(bytes);
        await file.focus();
        await screen.keyboard.press('Tab');
        assert.ok(await focused(button));
        await navigate(screen, () => screen.keyboard.press('Enter'));
        const receipt = screen.getByRole('status');
        assert.ok((await receipt.innerText()).includes(labels.received));
        assert.ok(await fits());
        assert.ok(await focused(link));
        await work();
        await enterAndNavigate(link);
        const heading = screen.getByRole('heading', { name: labels.review });
        assert.ok(await focused(heading));
        const sample = await screen.getByRole('main').innerText();
        assert.ok(sample.includes(labels.count) && sample.includes('Orquídea') && sample.includes(sign));
        assert.ok(await fits());
        const job = screen.url();
        const language = locale === 'ar' ? 'English' : 'العربية';
        await screen.locator('header summary').click();
        await clickAndNavigate(screen.getByRole('link', { name: language, exact: true }));
        assert.ok(screen.url().endsWith(job.slice(job.indexOf('/collections/'))));
        assert.equal(await screen.getByText('Orquídea', { exact: true }).count(), 1);
        await screen.goBack();
        assert.equal(screen.url(), job);
        assert.ok(await heading.isVisible());
      }
    }
    await screen.goto(origin + collection + '/entries/' + id);
    const published = await screen.getByRole('main').innerText();
    assert.match(published, /Flower/);
    assert.doesNotMatch(published, /Orquídea/);
  });
}

const approvalLabels = {
  en: {
    approve: 'Approve import', queued: 'Queued', paused: 'Paused.', retry: 'Retry import',
    complete: 'Import complete', applied: 'Entries applied 1', stale: 'The Collection changed.',
  },
  'pt-BR': {
    approve: 'Aprovar importação', queued: 'Na fila', paused: 'Importação pausada.', retry: 'Repetir importação',
    complete: 'Importação concluída', applied: 'Entradas aplicadas 1', stale: 'A coleção mudou.',
  },
  ar: {
    approve: 'الموافقة على الاستيراد', queued: 'في الانتظار', paused: 'توقّف الاستيراد مؤقتًا.', retry: 'إعادة محاولة الاستيراد',
    complete: 'اكتمل الاستيراد', applied: 'المدخلات المطبّقة 1', stale: 'تغيّرت المجموعة.',
  },
};

for (const javaScriptEnabled of [false, true]) {
  test('localized approval and recovery ' + (javaScriptEnabled ? 'with' : 'without') + ' JavaScript', async t => {
    const { screen, fits, focused } = await importBrowser(t, javaScriptEnabled);
    const main = screen.getByRole('main');
    const heading = main.getByRole('heading', { level: 2 });
    for (const [width, height] of importSizes) {
      await screen.setViewportSize({ width, height });
      for (const [locale, labels] of Object.entries(approvalLabels)) {
        const ack = width === 1440 ? await upload(JSON.stringify({
          version: 1, encoding: 'SWU', collection: cid,
          entries: [{ id: '10000000-0000-4000-8000-000000000001', sign: '𝠂𝤚𝤚񀀁𝣼𝣼', terms: ['Orchid'] }],
        }), { mode: 'update', encoding: 'SWU' }) : await upload();
        assert.equal(ack.status, 202);
        const job = ack.headers.get('location');
        await work();
        const url = origin + job.replace('/en/', '/' + locale + '/');
        const status = main.getByRole('link', { name: uploadLabels[locale].status });
        const approveButton = main.getByRole('button', { name: labels.approve });
        await screen.goto(url);
        assert.equal(await screen.evaluate(() => document.dir), locale === 'ar' ? 'rtl' : 'ltr');
        assert.ok(await focused(heading));
        assert.ok((await main.innerText()).includes('Orchid'));
        if (width === 1440) await screen.keyboard.press('Tab'); // Update previews link to the Entry.
        await screen.keyboard.press('Tab');
        assert.ok(await focused(approveButton));
        if (width === 1440) {
          await owner.query('UPDATE collections SET policy_revision=policy_revision+1 WHERE id=$1', [cid]);
          await enterAndNavigate(approveButton);
          assert.ok(await focused(main.getByRole('heading', { level: 1 })));
          await enterAndNavigate(status);
          assert.ok((await heading.innerText()).includes(labels.stale));
          assert.ok(await focused(heading));
          assert.equal(await approveButton.count(), 0);
          const choices = uploadLabels[locale];
          assert.equal(await main.getByLabel(choices.mode).inputValue(), 'update');
          assert.equal(await main.getByLabel(choices.encoding).inputValue(), 'SWU');
          assert.equal(await main.getByLabel(choices.format).inputValue(), 'json');
          assert.doesNotMatch(await main.innerText(), /Orchid/);
          assert.ok(await fits());
          continue;
        }
        if (width === 390) {
          await owner.query('UPDATE partner_sessions SET recent_auth_time=NULL');
          const callback = screen.waitForResponse(response => response.url().startsWith(origin + '/auth/callback'));
          await enterAndNavigate(approveButton);
          assert.equal((await callback).status(), 303);
          assert.equal(screen.url(), url);
          assert.equal(await heading.innerText(), uploadLabels[locale].review);
          assert.ok(await focused(heading));
        }
        await enterAndNavigate(approveButton);
        await main.getByRole('heading', { name: labels.queued, exact: true }).waitFor();
        assert.ok(await focused(heading));
        if (width === 390) {
          await owner.query('UPDATE partner_sessions SET authorization_revision=authorization_revision+1');
        } else {
          await owner.query("UPDATE jobs SET attempts=3 WHERE status='queued'");
        }
        await work();
        await enterAndNavigate(status);
        await approveButton.or(main.getByRole('button', { name: labels.retry })).waitFor();
        assert.ok(await focused(heading));
        assert.ok(await fits());
        if (width === 390) {
          assert.ok((await heading.innerText()).includes(labels.paused));
          await tapAndNavigate(approveButton);
        } else {
          const retry = main.getByRole('button', { name: labels.retry });
          await screen.keyboard.press('Tab');
          assert.ok(await focused(retry));
          await enterAndNavigate(retry);
        }
        await main.getByRole('heading', { name: labels.queued, exact: true }).waitFor();
        await work();
        await enterAndNavigate(status);
        assert.equal(screen.url(), url);
        await main.getByRole('heading', { name: labels.complete, exact: true }).waitFor();
        assert.ok(await focused(heading));
        const receipt = await main.getByRole('status').innerText();
        assert.ok(receipt.includes(labels.applied) && receipt.includes(job.split('/').at(-1)));
        assert.ok(await fits());
        assert.equal(await main.getByRole('button').count(), 0);
        await clickAndNavigate(main.getByRole('link', { name: /Jardim/ }));
        await screen.goBack();
        assert.equal(screen.url(), url);
        assert.equal(await main.getByRole('status').innerText(), receipt);
      }
    }
    assert.equal((await owner.query("SELECT FROM terms WHERE term='Orchid'")).rowCount, 6);
  });
}
