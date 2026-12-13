import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { before, beforeEach, test } from 'node:test';
import { Pool } from 'pg';
import { administer, changeGrant, loadPolicy } from '../dist/administration.js';
import { ConfirmationRequired, SessionEnded, SessionStore } from '../dist/session-store.js';
import { writeCollection } from '../dist/write-auth.js';
import { startDatabase } from '../support/service.js';

const actor = { id: randomUUID(), sessionId: randomUUID() };
const cid = randomUUID();
let db, sessions, previous;

class ControlledSessions extends SessionStore {
  authority = { mode: 'oidc', issuer: 'https://synthetic.test', grants: [], canCreateAndRecover: false };
  events = [];

  write(who, check, change) {
    assert.deepEqual(who, actor);
    assert.equal(check, 'privileged');
    return this.transaction(async client => {
      this.client = client;
      return change(client, this.authority, async () => {
        await client.query('SELECT 1');
        this.events.push('recheck');
        if (this.expired) throw this.expired;
      });
    });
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

async function whileBlocked(options, change) {
  const blocker = await db.connect();
  let pending;
  try {
    await blocker.query('BEGIN');
    await blocker.query('SELECT id FROM collections WHERE id=$1 FOR UPDATE', [cid]);
    pending = write(options);
    for (let attempt = 0; ; attempt++) {
      const waiting = await blocker.query(`SELECT 1 FROM pg_locks
        WHERE NOT granted AND pg_backend_pid()=ANY(pg_blocking_pids(pid))`);
      if (waiting.rowCount) break;
      assert.ok(attempt < 150, 'Expected a write waiting on the Collection');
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
      async commit({ db, item, authority }) {
        sessions.events.push('commit');
        await administer(db, item, actor.id, authority, { action: 'archive' }, withdraw);
      },
    }), expiry);
    assert.deepEqual(sessions.events, ['prepare', 'recheck']);
    assert.deepEqual(await loadPolicy(db, cid, actor.id), previous);
    assert.equal((await db.query('SELECT FROM audit_events')).rowCount, 0);
  });
}
