import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { before, beforeEach, test } from 'node:test';
import { Pool } from 'pg';
import { administer, changeGrant, loadPolicy } from '../dist/administration.js';
import { deposit, fields, issueForm, saveDraft, selectVersion } from '../dist/drafts.js';
import { exportWorker } from '../dist/export-worker.js';
import { approveImport, importReview } from '../dist/import-approval.js';
import { runImport } from '../dist/import-worker.js';
import { mediaRoutes } from '../dist/media.js';
import { DiskMedia, publicPath } from '../dist/media-storage.js';
import { deleteEntry, publish, reviewDeletion } from '../dist/publication.js';
import { ConfirmationRequired, SessionEnded, SessionStore } from '../dist/session-store.js';
import { writeCollection } from '../dist/write-auth.js';
import { httpsFixture } from '../support/login.js';
import { sample } from '../support/media.js';
import { startDatabase } from '../support/service.js';

const actor = { id: randomUUID(), sessionId: randomUUID() };
const cid = randomUUID();
let db, sessions, previous;

class ControlledSessions extends SessionStore {
  authority = { authorizationRevision: 0, mode: 'oidc', issuer: 'https://synthetic.test', grants: [], canCreateAndRecover: false };
  events = [];
  check = 'privileged';

  write(who, check, change, supplied) {
    assert.deepEqual(who, actor);
    assert.equal(check, this.check);
    return this.transaction(async client => {
      this.client = client;
      return change(client, this.authority, async () => {
        await client.query('SELECT 1');
        this.events.push('recheck');
        await this.onRecheck?.();
        if (this.expired) throw this.expired;
      });
    }, supplied);
  }
}

before(async t => {
  t.after(() => db?.end());
  const { ownerUrl } = await startDatabase(t);
  execFileSync(process.execPath, ['dist/migrate.js'], { env: { DATABASE_URL: ownerUrl } });
  db = new Pool({ connectionString: ownerUrl });
  await db.query("INSERT INTO principals (id, issuer, subject) VALUES ($1,'https://synthetic.test','admin')", [actor.id]);
});

beforeEach(async () => {
  sessions = new ControlledSessions(db);
  await db.query('TRUNCATE collections CASCADE');
  await db.query(`INSERT INTO collections (id, name, kind, icon, language, country, region, public_level, published)
    VALUES ($1,'Garden','dictionary','📘','ASL','US','US-CA',1,true)`, [cid]);
  await db.query(`INSERT INTO collection_grants (collection_id, principal_id, level, grantor_id, origin)
    VALUES ($1,$2,5,$2,'creation')`, [cid, actor.id]);
  previous = await loadPolicy(db, cid, actor.id);
});

function write(options = {}) {
  return writeCollection(sessions, actor, {
    previous, revision: '1', role: 'admin',
    async commit() { sessions.events.push('commit'); },
    ...options,
  });
}

test('an unpinned content change reaches preparation and commit on the session client in order', async () => {
  await db.query('UPDATE collections SET content_revision=7');
  const result = await write({
    async prepare({ db, item, authority }) {
      sessions.events.push('prepare');
      assert.equal(db, sessions.client);
      assert.equal(authority, sessions.authority);
      return item.content_revision;
    },
    async commit({ db, item, prepared }) {
      sessions.events.push('commit');
      assert.equal(db, sessions.client);
      assert.equal(item.content_revision, 7);
      return prepared;
    },
  });
  assert.deepEqual(sessions.events, ['prepare', 'recheck', 'commit']);
  assert.equal(result, 7);
});

test('a pinned import content revision stops drift before preparation or recheck', async () => {
  await assert.rejects(whileBlocked({
    contentRevision: 1,
    async prepare() { sessions.events.push('prepare'); },
  }, 'UPDATE collections SET content_revision=2'), { status: 409 });
  assert.deepEqual(sessions.events, []);
});

async function stageUpload(client) {
  sessions.check = 'ordinary';
  const id = randomUUID();
  await client.query('INSERT INTO import_inputs VALUES ($1,0,$2)', [id, Buffer.from('[]')]);
  return { id, access: { role: 'admin', upload: true, previous, client } };
}

test('only the upload caller can commit or roll back the private input and job together', async () => {
  const client = await db.connect();
  const counts = async connection => (await connection.query(`SELECT
    (SELECT count(*)::int FROM import_inputs) AS chunks,
    (SELECT count(*)::int FROM jobs) AS jobs`)).rows[0];
  const empty = { chunks: 0, jobs: 0 };
  const complete = { chunks: 1, jobs: 1 };
  try {
    for (const finish of ['ROLLBACK', 'COMMIT']) {
      await client.query('BEGIN');
      const { id, access } = await stageUpload(client);
      await writeCollection(sessions, actor, {
        ...access,
        async prepare({ db }) {
          assert.equal(db, client);
          assert.deepEqual(await counts(db), { chunks: 1, jobs: 0 });
          sessions.events.push('prepare');
        },
        async commit({ db }) {
          assert.equal(db, client);
          assert.equal(sessions.client, client);
          sessions.events.push('commit');
          await db.query(`INSERT INTO jobs
            (id,collection_id,actor_id,session_id,request_key,mode,encoding,format,input_digest)
            VALUES ($1,$2,$3,$4,$5,'create','FSW','json','synthetic')`,
            [id, cid, actor.id, actor.sessionId, randomUUID()]);
        },
      });
      assert.deepEqual(sessions.events.splice(0), ['prepare', 'recheck', 'commit']);
      assert.deepEqual(await counts(client), complete);
      assert.deepEqual(await counts(db), empty);
      await client.query(finish);
      assert.deepEqual(await counts(db), finish === 'COMMIT' ? complete : empty);
    }
  } finally {
    client.release(true);
  }
});

test('expiry at upload recheck skips enqueue and leaves the caller in control of rollback', async () => {
  sessions.expired = new SessionEnded();
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const { access } = await stageUpload(client);
    await assert.rejects(writeCollection(sessions, actor, {
      ...access,
      async commit() { assert.fail('Expired upload reached enqueue'); },
    }), SessionEnded);
    assert.deepEqual(sessions.events, ['recheck']);
    assert.equal((await client.query('SELECT FROM import_inputs')).rowCount, 1);
    assert.equal((await db.query('SELECT FROM import_inputs')).rowCount, 0);
    await client.query('ROLLBACK');
    assert.equal((await client.query('SELECT FROM import_inputs')).rowCount, 0);
  } finally {
    client.release(true);
  }
});

test('privileged and Site Grant writes reject a caller transaction before authorization', async () => {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    await assert.rejects(write({ client }), /ordinary/);
    sessions.check = 'site';
    await assert.rejects(write({
      client, role: 'add', target: { cid, owner: actor.id },
      previous: { ...previous, require_site_grant: true },
    }), /ordinary/);
    assert.deepEqual(sessions.events, []);
    await client.query('ROLLBACK');
  } finally {
    client.release();
  }
});

async function preview(age = '0 hours') {
  const row = JSON.stringify({ sign: 'L520x520S10000490x490', terms: ['Iris'] });
  const digest = createHash('sha256').update(row + '\n').digest('hex');
  const { rows: [job] } = await db.query(`INSERT INTO jobs
    (id,collection_id,actor_id,session_id,request_key,mode,encoding,format,input_digest,
     status,digest,revision,policy_revision,total,updated_at)
    VALUES (gen_random_uuid(),$1,$2,$3,gen_random_uuid(),'create','FSW','json','input',
      'preview',$4,1,1,1,now()-$5::interval) RETURNING *`, [cid, actor.id, actor.sessionId, digest, age]);
  await db.query('INSERT INTO import_rows VALUES ($1,1,$2)', [job.id, row]);
  const form = { action: 'approve', review: importReview(actor, job, sessions.authority.authorizationRevision), digest: job.digest, revision: '1', policy_revision: '1' };
  return { job, approve: () => approveImport(sessions, actor, job, form, previous) };
}

test('a matching review cannot queue a preview past its retention deadline', async () => {
  const { job, approve } = await preview('25 hours');
  await assert.rejects(approve(), { status: 409 });
  assert.deepEqual((await db.query('SELECT * FROM jobs')).rows, [job]);
});

test('expired confirmation at approval recheck leaves the reviewed preview untouched', async () => {
  const { job, approve } = await preview();
  sessions.expired = new ConfirmationRequired();
  await assert.rejects(approve(), ConfirmationRequired);
  assert.deepEqual(sessions.events, ['recheck']);
  assert.deepEqual((await db.query('SELECT * FROM jobs')).rows, [job]);
});

test('approval locks the Collection before the job and rejects job drift before recheck', async () => {
  const { job, approve } = await preview();
  await db.query(`INSERT INTO principals (issuer,subject) VALUES ('https://synthetic.test','other');
    INSERT INTO collections (name,kind,icon,language,country,published)
    VALUES ('Elsewhere','dictionary','📘','ASL','US',true)`);
  for (const change of ["actor_id=(SELECT id FROM principals WHERE subject='other')",
    "collection_id=(SELECT id FROM collections WHERE name='Elsewhere')", "digest='other'", 'revision=2', 'policy_revision=2', 'total=2',
    "status='failed'", "status='paused'", "mode='update'", "kind='other'"]) {
    await assert.rejects(whileLocked('collections', approve,
      'SELECT id FROM jobs FOR UPDATE NOWAIT; UPDATE jobs SET ' + change), { status: 409 }, change);
    assert.deepEqual(sessions.events, []);
    await db.query(`UPDATE jobs SET digest=$1, revision=1, policy_revision=1, total=1,
      status='preview', mode='create', kind='import', actor_id=$2, collection_id=$3`, [job.digest, actor.id, cid]);
  }
});

async function assertUnpublishedImport() {
  assert.equal((await db.query('SELECT FROM entries')).rowCount, 0);
  assert.equal((await db.query('SELECT FROM audit_events')).rowCount, 0);
  assert.equal((await loadPolicy(db, cid, actor.id)).content_revision, 1);
}

test('application takes the Collection lock before verifying the claimed job and rejects drift before recheck', async () => {
  const { approve } = await preview();
  await approve();
  sessions.events = [];
  await whileLocked('collections', () => runImport(db, sessions),
    'SELECT id FROM jobs FOR UPDATE NOWAIT; UPDATE jobs SET policy_revision=2');
  assert.deepEqual(sessions.events, []);
  assert.deepEqual((await db.query('SELECT status FROM jobs')).rows, [{ status: 'failed' }]);
  await assertUnpublishedImport();
});

test('session expiry at application recheck pauses the locked job without publishing any Entry', async () => {
  const { approve } = await preview();
  await approve();
  sessions.events = [];
  sessions.onRecheck = async () => {
    await assert.rejects(db.query('SELECT id FROM jobs FOR UPDATE NOWAIT'), { code: '55P03' });
  };
  sessions.expired = new SessionEnded();
  await runImport(db, sessions);
  assert.deepEqual(sessions.events, ['recheck']);
  assert.deepEqual((await db.query('SELECT status, progress, lease FROM jobs')).rows,
    [{ status: 'paused', progress: 0, lease: null }]);
  await assertUnpublishedImport();
});

test('a superseded worker exits before recheck and leaves the successor lease untouched', async () => {
  const { approve } = await preview();
  await approve();
  sessions.events = [];
  const successor = randomUUID();
  await whileLocked('collections', () => runImport(db, sessions),
    `UPDATE jobs SET lease='${successor}', attempts=2, progress=1`);
  assert.deepEqual(sessions.events, []);
  assert.deepEqual((await db.query('SELECT status, lease, attempts, progress FROM jobs')).rows,
    [{ status: 'running', lease: successor, attempts: 2, progress: 1 }]);
  await assertUnpublishedImport();
});

function whileBlocked(options, change) {
  return whileLocked('collections', () => write(options), change);
}

async function whileLocked(table, run, change) {
  const blocker = await db.connect();
  let pending;
  try {
    await blocker.query('BEGIN');
    await blocker.query('SELECT id FROM ' + table + ' FOR UPDATE');
    pending = run();
    for (let attempt = 0; ; attempt++) {
      const waiting = await blocker.query(`SELECT 1 FROM pg_locks
        WHERE NOT granted AND pg_backend_pid()=ANY(pg_blocking_pids(pid))`);
      if (waiting.rowCount) break;
      assert.ok(attempt < 150, 'Expected a write waiting on ' + table);
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    await blocker.query(change);
    await blocker.query('COMMIT');
  } catch (error) {
    await blocker.query('ROLLBACK');
    throw error;
  } finally {
    blocker.release();
  }
  return pending;
}

test('losing private access during the lock wait hides even a policy conflict', async () => {
  await db.query('UPDATE collections SET public_level=0');
  previous = await loadPolicy(db, cid, actor.id);
  await assert.rejects(whileBlocked({}, 'DELETE FROM collection_grants; UPDATE collections SET policy_revision=2'),
    { status: 404 });
  assert.deepEqual(sessions.events, []);
});

test('a visible demotion during the lock wait forbids administration', async () => {
  await assert.rejects(whileBlocked({}, 'UPDATE collection_grants SET level=4'), { status: 403 });
  assert.deepEqual(sessions.events, []);
  await write({ role: 'manage' });
  assert.deepEqual(sessions.events, ['recheck', 'commit']);
});

test('absent and archived Collections cannot be changed', async () => {
  await assert.rejects(write({ previous: { ...previous, id: randomUUID() } }), { status: 404 });
  await db.query('UPDATE collections SET archived_at=now()');
  await assert.rejects(write(), { status: 404 });
  assert.deepEqual(sessions.events, []);
});

const regional = { site: 'synthetic.test', role: 'admin', scope: 'region', country: 'US', region: 'US-CA' };

for (const [field, change, revision] of [
  ['submitted revision', 'SELECT 1', '2'],
  ['previous policy revision', 'policy_revision=2', '2'],
  ['Site Grant requirement', 'require_site_grant=true'],
  ['country', "country='BR'"],
  ['region', "region='US-NY'"],
]) {
  test(field + ' drift stops the write before preparation or recheck', async () => {
    if (field === 'country' || field === 'region') {
      await db.query('UPDATE collections SET require_site_grant=true');
      if (field === 'country') await db.query('UPDATE collections SET region=NULL');
      previous = await loadPolicy(db, cid, actor.id);
      sessions.authority.grants = [field === 'country'
        ? { site: 'synthetic.test', role: 'admin', scope: 'country', country: 'US' } : regional];
    }
    const options = {
      revision: revision ?? '1',
      async prepare() { sessions.events.push('prepare'); },
    };
    const result = field === 'submitted revision' ? write(options) : whileBlocked(options, 'UPDATE collections SET ' + change);
    await assert.rejects(result, { status: 409 });
    assert.deepEqual(sessions.events, []);
  });
}

test('a Site Grant must match the exact role and cover the stored region', async () => {
  await db.query('UPDATE collections SET require_site_grant=true');
  previous = await loadPolicy(db, cid, actor.id);
  sessions.authority.grants = [regional];
  await assert.rejects(write({ role: 'manage' }), { status: 403 });
  sessions.authority.grants = [{ ...regional, region: 'US-NY' }];
  await assert.rejects(write(), { status: 403 });
  assert.deepEqual(sessions.events, []);
  sessions.authority.grants = [regional];
  await write();
  assert.deepEqual(sessions.events, ['recheck', 'commit']);
});

test('only explicit recovery can restore private access and it still waits and checks for drift', async () => {
  await db.query('UPDATE collections SET public_level=0; DELETE FROM collection_grants');
  previous = await loadPolicy(db, cid, actor.id);
  const recover = {
    role: 'recover',
    async commit({ db, item, authority }) {
      sessions.events.push('commit');
      await changeGrant(db, item, actor.id, actor.id, 5, 'recover', authority);
    },
  };
  sessions.authority.grants = [regional];
  await assert.rejects(write(recover), { status: 404 });
  await assert.rejects(write({ ...recover, previous: undefined }), { status: 404 });
  sessions.authority.grants = [{ site: 'synthetic.test', role: 'admin', scope: 'global' }];
  sessions.authority.canCreateAndRecover = true;
  await assert.rejects(write(), { status: 404 });
  await assert.rejects(whileBlocked(recover, "UPDATE collections SET region='US-NY'"), { status: 409 });
  assert.deepEqual(sessions.events, []);
  previous = await loadPolicy(db, cid, actor.id);
  assert.equal(previous.level, 0);
  sessions.expired = new ConfirmationRequired();
  await assert.rejects(write(recover), ConfirmationRequired);
  assert.deepEqual(sessions.events, ['recheck']);
  assert.equal((await loadPolicy(db, cid, actor.id)).level, 0);
  assert.equal((await db.query('SELECT FROM audit_events')).rowCount, 0);
  sessions.expired = undefined;
  await write(recover);
  assert.deepEqual(sessions.events, ['recheck', 'recheck', 'commit']);
  assert.equal((await loadPolicy(db, cid, actor.id)).level, 5);
  assert.deepEqual((await db.query('SELECT actor_id, action, revision FROM audit_events')).rows,
    [{ actor_id: actor.id, action: 'recover', revision: 2 }]);
});

for (const expiry of [ConfirmationRequired, SessionEnded]) {
  test(expiry.name + ' after preparation prevents commit, audit and withdrawal', async () => {
    sessions.expired = new expiry();
    const withdraw = async () => { sessions.events.push('withdraw'); };
    await assert.rejects(write({
      async prepare() { sessions.events.push('prepare'); },
      async commit({ db, item }) {
        sessions.events.push('commit');
        await administer(db, item, actor.id, { action: 'archive' }, withdraw);
      },
    }), expiry);
    assert.deepEqual(sessions.events, ['prepare', 'recheck']);
    assert.deepEqual(await loadPolicy(db, cid, actor.id), previous);
    assert.equal((await db.query('SELECT FROM audit_events')).rowCount, 0);
  });
}

const target = { cid, eid: null, owner: actor.id };
const payload = fields({ sign: 'L520x520S10000490x490', terms: 'garden', text: 'private copy' });

test('expiry at ordinary save keeps the late submission private and available for retry', async () => {
  sessions.check = 'ordinary';
  const token = await issueForm(db, target, 'csrf', null);
  const binding = await deposit(db, cid, null, 'csrf', token, payload);
  sessions.expired = new SessionEnded();
  await assert.rejects(saveDraft(sessions, actor, target, binding), SessionEnded);
  assert.deepEqual(sessions.events, ['recheck']);
  assert.equal((await db.query('SELECT FROM drafts')).rowCount, 0);
  assert.deepEqual((await db.query('SELECT id, payload FROM draft_recoveries')).rows, [{ id: binding.id, payload }]);
  sessions.expired = undefined;
  const { saved, item } = await saveDraft(sessions, actor, target, binding);
  assert.deepEqual(saved.payload, payload);
  assert.deepEqual(item, previous);
  assert.equal((await db.query('SELECT FROM draft_recoveries')).rowCount, 0);
  await assert.rejects(saveDraft(sessions, actor, target, binding), { status: 409 });
  assert.deepEqual(sessions.events, ['recheck', 'recheck']);
});

async function savedDraft() {
  const token = await issueForm(db, target, 'csrf', null);
  const binding = await deposit(db, cid, null, 'csrf', token, payload);
  sessions.check = 'ordinary';
  const result = await saveDraft(sessions, actor, target, binding);
  sessions.events = [];
  return result;
}

test('version selection and confirmed discard recheck before changing either private copy', async () => {
  const { saved } = await savedDraft();
  const token = await issueForm(db, target, 'csrf', null, saved);
  const other = fields({ text: 'second tab' });
  const copy = await deposit(db, cid, null, 'csrf', token, other);
  const selected = { draft: saved.id, revision: '1', base: '' };
  sessions.expired = new SessionEnded();
  for (const action of [
    { action: 'restore', recovery: copy.id },
    { action: 'discard', confirm: 'yes', recovery: copy.id },
    { action: 'discard', confirm: 'yes' },
  ]) {
    await assert.rejects(selectVersion(sessions, actor, target, { ...selected, ...action }), SessionEnded);
  }
  assert.deepEqual(sessions.events, ['recheck', 'recheck', 'recheck']);
  assert.deepEqual((await db.query('SELECT * FROM drafts')).rows, [saved]);
  assert.deepEqual((await db.query('SELECT id, payload FROM draft_recoveries')).rows, [{ id: copy.id, payload: other }]);
  sessions.expired = undefined;
  await selectVersion(sessions, actor, target, { ...selected, action: 'restore', recovery: copy.id });
  assert.deepEqual((await db.query('SELECT revision, payload FROM drafts')).rows, [{ revision: 2, payload: other }]);
  await assert.rejects(selectVersion(sessions, actor, target, { ...selected, action: 'discard', confirm: 'yes' }), { status: 409 });
  assert.equal(sessions.events.length, 4);
});

test('only a fresh add grant and a live session can publish the exact saved draft', async () => {
  await db.query('UPDATE collections SET require_site_grant=true');
  const { saved, item } = await savedDraft();
  sessions.check = 'site';
  const submit = () => publish(sessions, actor, target, saved, item);
  sessions.authority.grants = [{ ...regional, role: 'edit' }];
  await assert.rejects(submit(), { status: 403 });
  assert.deepEqual(sessions.events, []);
  sessions.authority.grants = [{ ...regional, role: 'add' }];
  sessions.expired = new SessionEnded();
  await assert.rejects(submit(), SessionEnded);
  assert.deepEqual(sessions.events, ['recheck']);
  assert.deepEqual((await db.query('SELECT * FROM drafts')).rows, [saved]);
  for (const table of ['entries', 'terms', 'entry_signs', 'entry_symbols', 'activity_events', 'audit_events']) {
    assert.equal((await db.query('SELECT FROM ' + table)).rowCount, 0, table);
  }
  assert.equal((await loadPolicy(db, cid, actor.id)).content_revision, 1);
  sessions.expired = undefined;
  const id = await submit();
  assert.deepEqual((await db.query('SELECT id, sign, terms FROM public_entries')).rows,
    [{ id, sign: payload.sign, terms: ['garden'] }]);
  for (const table of ['entry_signs', 'entry_symbols', 'activity_events']) {
    assert.deepEqual((await db.query('SELECT entry_id FROM ' + table)).rows, [{ entry_id: id }], table);
  }
  assert.deepEqual((await db.query('SELECT action, revision FROM audit_events')).rows,
    [{ action: 'entry-create', revision: 1 }]);
  assert.equal((await loadPolicy(db, cid, actor.id)).content_revision, 2);
  assert.equal((await db.query('SELECT FROM drafts')).rowCount, 0);
});

test('publication waits for a newer draft and rejects it before recheck', async () => {
  const { saved, item } = await savedDraft();
  const submit = () => publish(sessions, actor, target, saved, item);
  await assert.rejects(whileLocked('drafts', submit,
    `UPDATE drafts SET revision=2, payload=jsonb_set(payload, '{text}', '"later copy"')`), { status: 409 });
  assert.deepEqual(sessions.events, []);
  assert.deepEqual((await db.query('SELECT revision, payload FROM drafts')).rows,
    [{ revision: 2, payload: { ...payload, text: 'later copy' } }]);
  assert.equal((await db.query('SELECT FROM entries')).rowCount, 0);
});

test('publishing without a saved policy snapshot releases preflight locks before fresh authorization', async () => {
  await db.query('UPDATE collections SET require_site_grant=true');
  const { saved } = await savedDraft();
  sessions.authority.grants = [{ ...regional, role: 'add' }];
  const checks = [];
  sessions.write = async function(who, check, change) {
    checks.push(check);
    if (check === 'site') {
      await db.query('SELECT id FROM collections FOR UPDATE NOWAIT');
      await db.query('SELECT id FROM drafts FOR UPDATE NOWAIT');
      await db.query("UPDATE collections SET region='US-NY'");
    }
    this.check = check;
    return ControlledSessions.prototype.write.call(this, who, check, change);
  };
  await assert.rejects(publish(sessions, actor, target, saved), { status: 409 });
  assert.deepEqual(checks, ['ordinary', 'site']);
  assert.deepEqual(sessions.events, []);
  assert.deepEqual((await db.query('SELECT * FROM drafts')).rows, [saved]);
});

async function restrictedEntry() {
  const eid = randomUUID();
  await db.query('INSERT INTO entries (id, collection_id, sign) VALUES ($1,$2,$3)', [eid, cid, payload.sign]);
  await db.query('UPDATE collections SET require_site_grant=true');
  const item = await loadPolicy(db, cid, actor.id);
  return { eid, item };
}

test('an Entry changed after saving an edit stops publication before recheck and preserves the exact draft', async () => {
  const { eid } = await restrictedEntry();
  const edit = { ...target, eid };
  const token = await issueForm(db, edit, 'csrf', 1);
  const binding = await deposit(db, cid, eid, 'csrf', token, payload);
  sessions.check = 'ordinary';
  const { saved, item } = await saveDraft(sessions, actor, edit, binding);
  assert.equal(saved.base_revision, 1);
  sessions.events = [];
  sessions.check = 'site';
  sessions.authority.grants = [{ ...regional, role: 'edit' }];
  const submit = () => publish(sessions, actor, edit, saved, item);
  await assert.rejects(whileLocked('entries', submit, 'UPDATE entries SET revision=2'), { status: 409 });
  assert.deepEqual(sessions.events, []);
  assert.deepEqual((await db.query('SELECT * FROM drafts')).rows, [saved]);
  assert.deepEqual((await db.query('SELECT id, revision, text FROM entries')).rows, [{ id: eid, revision: 2, text: null }]);
  assert.equal((await db.query('SELECT FROM audit_events')).rowCount, 0);
  assert.equal((await loadPolicy(db, cid, actor.id)).content_revision, 1);
});

test('a newer Entry or expired confirmation prevents deletion and withdrawal', async () => {
  const { eid, item } = await restrictedEntry();
  const withdraw = async (collection, client, entry) => {
    assert.equal(collection, cid);
    assert.equal(client, sessions.client);
    assert.equal(entry, eid);
    sessions.events.push('withdraw');
  };
  const reviewed = async () => {
    sessions.check = 'ordinary';
    const { review, entry } = await reviewDeletion(sessions, actor, { ...target, eid });
    sessions.check = 'privileged';
    return { revision: String(entry.revision), review };
  };
  const remove = fields => deleteEntry(sessions, actor, { ...target, eid }, item, fields, { pool: db, additional: withdraw });
  const first = await reviewed();
  sessions.authority.grants = [regional];
  await assert.rejects(remove(first), { status: 403 });
  sessions.authority.grants = [{ ...regional, role: 'manage' }];
  await assert.rejects(whileLocked('entries', () => remove(first), 'UPDATE entries SET revision=2'), { status: 409 });
  assert.deepEqual(sessions.events, []);
  const current = await reviewed();
  sessions.expired = new ConfirmationRequired();
  await assert.rejects(remove(current), ConfirmationRequired);
  assert.deepEqual(sessions.events, ['recheck']);
  assert.deepEqual((await db.query('SELECT id, revision FROM entries WHERE deleted_at IS NULL')).rows, [{ id: eid, revision: 2 }]);
  assert.equal((await db.query('SELECT FROM audit_events')).rowCount, 0);
  assert.equal((await db.query('SELECT FROM activity_events')).rowCount, 0);
  assert.equal((await loadPolicy(db, cid, actor.id)).content_revision, 1);
  sessions.expired = undefined;
  await remove(current);
  assert.deepEqual(sessions.events, ['recheck', 'recheck', 'withdraw']);
  assert.equal((await db.query('SELECT FROM public_entries')).rowCount, 0);
  assert.deepEqual((await db.query('SELECT action, revision FROM audit_events')).rows,
    [{ action: 'entry-delete', revision: 3 }]);
});

test('an Entry removed during authorization stays missing even without the required Site Grant', async () => {
  const { eid, item } = await restrictedEntry();
  sessions.check = 'ordinary';
  const { review } = await reviewDeletion(sessions, actor, { ...target, eid });
  sessions.check = 'privileged';
  const remove = () => deleteEntry(sessions, actor, { ...target, eid }, item, { revision: '1', review },
    { pool: db, additional: async () => sessions.events.push('withdraw') });
  await assert.rejects(whileLocked('collections', remove, 'UPDATE entries SET deleted_at=now()'), { status: 404 });
  assert.deepEqual(sessions.events, []);
});

async function attachedMedia(t) {
  await db.query('UPDATE media_installation SET exports_enabled=false');
  const { eid } = await restrictedEntry();
  await db.query('UPDATE collection_grants SET level=3');
  sessions.authority.grants = [{ ...regional, role: 'edit' }];
  sessions.use = async () => actor;
  sessions.csrfToken = () => 'csrf';
  sessions.write = async function(who, check, change) {
    this.events.push(check);
    if (check === 'privileged') await this.onPrivileged?.();
    this.check = check;
    try {
      return await ControlledSessions.prototype.write.call(this, who, check, async (...args) => {
        const result = await change(...args);
        if (check !== 'ordinary') await this.afterChange?.(check);
        return result;
      });
    } catch (error) {
      await this.afterRollback?.();
      throw error;
    }
  };

  const root = await mkdtemp(join(tmpdir(), 'media-write-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new DiskMedia(root);
  t.mock.method(store, 'exclusive', function(cid, work) {
    return DiskMedia.prototype.exclusive.call(this, cid, async () => {
      if (sessions.expireAtLock) sessions.expired = sessions.expireAtLock;
      return work();
    });
  });
  for (const operation of ['stage', 'put', 'unlinkExportPointer', 'withdraw', 'delete', 'publish', 'discard']) {
    t.mock.method(store, operation, async function(...args) {
      sessions.events.push(operation);
      const result = await DiskMedia.prototype[operation].apply(this, args);
      if (operation === 'discard' && sessions.failCleanup) throw Error('staging cleanup failed');
      return result;
    });
  }
  const app = express();
  const listen = await httpsFixture(t);
  const origin = await listen('127.0.0.1', app);
  app.use(mediaRoutes(db, store, { origin }, sessions, (res, path, mode) => res.send(mode)));
  const url = origin + '/en/collections/' + cid + '/entries/' + eid + '/media';
  const post = (path, body) => fetch(url + path, { method: 'POST', headers: { origin }, redirect: 'manual', body });
  const png = sample('png');
  const upload = (path, revision) => {
    const body = new FormData();
    body.set('csrf', 'csrf');
    body.set('revision', revision);
    body.set('file', new Blob([png], { type: 'image/png' }), 'garden.png');
    return post(path, body);
  };
  assert.equal((await upload('', '1')).status, 303);
  assert.deepEqual(sessions.events, ['ordinary', 'site', 'stage', 'site', 'recheck', 'put', 'discard', 'publish']);
  const original = (await db.query('SELECT * FROM media')).rows;
  const path = '/' + original[0].id;

  const remove = () => post(path + '/delete', new URLSearchParams({ csrf: 'csrf', revision: '2', confirm: 'yes' }));
  const replace = () => upload(path + '/replace', '2');
  sessions.events = [];
  return { root, png, original, remove, replace };
}

test('media waits for the storage lock before recheck and preserves denials despite cleanup failure', async t => {
  sessions.failCleanup = true;
  const { root, original, remove, replace } = await attachedMedia(t);
  sessions.expireAtLock = new SessionEnded();
  assert.equal((await replace()).status, 401);
  assert.deepEqual(sessions.events, ['ordinary', 'site', 'stage', 'site', 'recheck', 'discard']);
  assert.deepEqual(await readdir(join(root, 'stage')), []);

  sessions.events = [];
  sessions.expired = undefined;
  sessions.expireAtLock = new ConfirmationRequired();
  assert.equal(await (await remove()).text(), 'step-up');
  assert.deepEqual(sessions.events, ['ordinary', 'privileged', 'recheck']);
  assert.deepEqual((await db.query('SELECT * FROM media')).rows, original);
  assert.deepEqual((await db.query('SELECT revision FROM entries')).rows, [{ revision: 2 }]);
  assert.equal((await loadPolicy(db, cid, actor.id)).content_revision, 2);
  assert.deepEqual((await db.query('SELECT action, revision FROM audit_events')).rows,
    [{ action: 'media-attach', revision: 2 }]);
});

test('a new Entry revision stops confirmed media removal before recheck', async t => {
  const { remove } = await attachedMedia(t);
  sessions.onPrivileged = () => db.query('UPDATE entries SET revision=3');
  assert.equal((await remove()).status, 409);
  assert.deepEqual(sessions.events, ['ordinary', 'privileged']);
});

test('expiry after withdrawal restores only committed public media and exports before retry', async t => {
  const { root, original, png, remove } = await attachedMedia(t);
  assert.equal(await exportWorker(db, root)(), true);
  const archive = join(root, 'exports/live', cid, 'entries.csv');
  const csv = await readFile(archive);
  const { rows: [saved] } = await db.query('SELECT generation FROM exports');
  const image = join(root, 'public', publicPath(cid, (await db.query('SELECT * FROM public_media')).rows[0]));
  sessions.afterChange = async () => {
    await assert.rejects(readFile(image), { code: 'ENOENT' });
    await assert.rejects(readFile(archive), { code: 'ENOENT' });
    throw new ConfirmationRequired();
  };
  assert.equal(await (await remove()).text(), 'step-up');
  assert.deepEqual(await readFile(image), png);
  assert.deepEqual(await readFile(archive), csv);
  assert.deepEqual((await db.query('SELECT * FROM media')).rows, original);

  sessions.afterChange = undefined;
  sessions.events = [];
  assert.equal((await remove()).status, 303);
  assert.deepEqual(sessions.events, ['ordinary', 'privileged', 'recheck', 'unlinkExportPointer', 'withdraw', 'delete']);
  assert.deepEqual(await readdir(join(root, 'objects', cid)), []);
  await assert.rejects(readFile(archive), { code: 'ENOENT' });
  await assert.rejects(readFile(join(root, 'exports/generations', cid, saved.generation, 'entries.csv')), { code: 'ENOENT' });
  assert.deepEqual((await db.query('SELECT state FROM media')).rows, [{ state: 'deleted' }]);
});

test('an expired replacement cannot restore public files after a concurrent restriction', async t => {
  const { root, original, replace } = await attachedMedia(t);
  assert.equal(await exportWorker(db, root)(), true);
  const image = join(root, 'public', publicPath(cid, (await db.query('SELECT * FROM public_media')).rows[0]));
  sessions.afterChange = () => {
    if (sessions.events.includes('put')) throw new SessionEnded();
  };
  sessions.afterRollback = () => db.query('UPDATE collections SET public_level=0');
  assert.equal((await replace()).status, 401);
  assert.deepEqual((await db.query('SELECT * FROM media')).rows, original);
  await assert.rejects(readFile(image), { code: 'ENOENT' });
  await assert.rejects(readFile(join(root, 'exports/live', cid, 'entries.csv')), { code: 'ENOENT' });
  assert.deepEqual(await readdir(join(root, 'objects', cid)), [original[0].object_key]);
});
