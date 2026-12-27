import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readlink, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { before, beforeEach, test } from 'node:test';
import { Pool } from 'pg';
import { interchange } from '../dist/interchange.js';
import express from 'express';
import { chromium } from 'playwright';
import { createApp } from '../dist/app.js';
import { formSender, grantConfirmation, submitWithReview, grantWebAccess, httpsFixture, login } from '../support/login.js';
import { revisionForm } from '../support/media.js';
import { clickAndNavigate, enterAndNavigate, navigate, tapAndNavigate } from '../support/navigation.js';
import { docker, startDatabase } from '../support/service.js';

const cid = '00000000-0000-4000-8000-000000000001';
const eid = '10000000-0000-4000-8000-000000000001';
const sign = 'AS10011L520x520S10000490x490';
const collection = '/en/collections/' + cid;
let origin, cookie, issuer, foreign, provider;
const get = (path, options = {}) => fetch(origin + path, { headers: { cookie }, ...options });

async function form(path) {
  const html = await (await get(path)).text();
  const value = field => new RegExp('name="' + field + '" value="([^"]*)"').exec(html)?.[1];
  return path.endsWith('/delete') ? revisionForm(html) : { csrf: value('csrf'), revision: value('revision') };
}

async function post(path, fields) {
  return submitWithReview(get, origin, cookie, path, { ...await form(path), ...fields });
}

const policy = public_level => post(collection + '/admin', {
  action: 'policy', public_level, registered_level: 0, country: 'BR', region: 'BR-SP',
});

let root, owner, db, base, work;
before(async t => {
  root = await mkdtemp(join(tmpdir(), 'exports-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { ownerUrl, webUrl } = await startDatabase(t);
  execFileSync(process.execPath, ['dist/migrate.js'], { env: { DATABASE_URL: ownerUrl } });
  owner = new Pool({ connectionString: ownerUrl });
  db = new Pool({ connectionString: webUrl });
  db.on('error', () => {});
  owner.on('error', () => {});
  t.after(() => Promise.all([owner.end(), db.end()]));
  await grantWebAccess(owner);
  await mkdir(join(root, 'exports'));
  const conf = join(root, 'test.conf');
  await writeFile(conf, 'server { listen 8080; include /etc/nginx/exports.conf; }');
  const id = await docker('run', '-d', '-p', '127.0.0.1::8080',
    '-v', conf + ':/etc/nginx/conf.d/default.conf:ro',
    '-v', join(process.cwd(), 'deploy/nginx/exports.conf') + ':/etc/nginx/exports.conf:ro',
    '-v', join(root, 'exports') + ':/var/lib/signpuddle/exports:ro', 'nginx:1.28-alpine');
  t.after(() => docker('rm', '-f', id));
  await docker('exec', id, 'nginx', '-t');
  base = 'http://' + await docker('port', id, '8080/tcp') + '/exports/' + cid + '/';
  const { exportWorker } = await import('../dist/export-worker.js');
  work = exportWorker(db, root);
  const listen = await httpsFixture(t);
  ({ issuer, origin, cookie, provider } = await signedIn(listen, '127.0.0.2'));
  foreign = await signedIn(listen, '127.0.0.3');
});

async function signedIn(listen, host) {
  const { issuer, response } = await login(listen, host);
  const app = express();
  const origin = await listen('127.0.0.1', app);
  // Match the deployment's same-origin nginx downloads, including attachments.
  app.get('/exports/:id/:file', async (req, res) => {
    const response = await fetch(new URL(req.path, base));
    for (const name of ['content-type', 'content-disposition', 'cache-control']) {
      const value = response.headers.get(name);
      if (value) res.set(name, value);
    }
    res.status(response.status).send(Buffer.from(await response.arrayBuffer()));
  });
  app.use(createApp(db, {
    SIGNPUDDLE_ORIGIN: origin, OIDC_ISSUER: issuer, OIDC_SITE: 'synthetic.test',
    OIDC_CLIENT_ID: 'synthetic', OIDC_CLIENT_SECRET: 'synthetic-secret', MEDIA_ROOT: root,
  }));
  const start = await fetch(origin + '/auth/sign-in', { redirect: 'manual' });
  const redirect = await fetch(start.headers.get('location'), { redirect: 'manual' });
  const end = await fetch(redirect.headers.get('location'), {
    redirect: 'manual', headers: { cookie: start.headers.get('set-cookie').split(';')[0] },
  });
  const cookie = end.headers.getSetCookie().find(item => item.startsWith('__Host-signpuddle=')).split(';')[0];
  return { origin, issuer, cookie, provider: response };
}

beforeEach(async () => {
  for (const directory of ['live', 'generations']) {
    await rm(join(root, 'exports', directory), { recursive: true, force: true });
  }
  await owner.query('TRUNCATE collections CASCADE');
  await owner.query('UPDATE partner_sessions SET recent_auth_time=now()');
  await owner.query(await readFile('db/demo.sql', 'utf8'));
  await owner.query(`INSERT INTO collection_grants (collection_id, principal_id, level, grantor_id, origin)
    SELECT $1,id,5,id,'fixture' FROM principals WHERE issuer=$2`, [cid, issuer]);
  await owner.query('UPDATE collections SET published=false WHERE legacy_sgn=43');
});

test('readers see the published revision and checksums even while a newer revision is queued', async () => {
  const read = async () => (await fetch(origin + collection)).text();
  const empty = await read();
  assert.match(empty, /No downloads are available yet/);
  assert.doesNotMatch(empty, /\/exports\//);
  assert.equal((await fetch(base + 'manifest.json')).status, 404);
  await work();
  const manifest = await (await fetch(base + 'manifest.json')).json();
  const current = await read();
  assert.match(current, /Current version · Collection revision 1/);
  assert.ok(current.includes(manifest.timestamp));
  assert.ok(current.includes('/exports/' + cid + '/manifest.json'));
  assert.doesNotMatch(current, /alphabet\.json|Refresh downloads|Files written/);
  await owner.query('UPDATE collections SET content_revision=2');
  const previous = await read();
  assert.match(previous, /Last successful version · Collection revision 1/);
  assert.doesNotMatch(previous, /Current version|Queued|Files written/);
  for (const name of ['entries.csv', 'entries.json', 'dictionary.json']) {
    const bytes = await (await fetch(base + name)).arrayBuffer();
    const checksum = createHash('sha256').update(Buffer.from(bytes)).digest('hex');
    for (const page of [current, previous]) {
      assert.ok(page.includes('/exports/' + cid + '/' + name));
      assert.ok(page.includes(checksum));
    }
  }
});

test('one public build coalesces changes and round-trips both v1 downloads', async () => {
  const word = '=flôr "🌺"\n花';
  await owner.query('UPDATE terms SET term=$1 WHERE ordinal=1', [word]);
  await owner.query(`UPDATE entries SET text=$1, source=$2`, ['+formula\n"hi"', "'literal"]);
  await owner.query('UPDATE collections SET content_revision=2; UPDATE collections SET content_revision=3');
  assert.equal(await work(), true);
  assert.equal(await work(), false);
  const manifest = await (await fetch(base + 'manifest.json')).json();
  assert.equal(manifest.revision, 3);
  assert.ok(Date.parse(manifest.timestamp));
  for (const format of ['csv', 'json']) {
    const name = 'entries.' + format;
    const result = await fetch(base + name);
    assert.equal(result.status, 200);
    assert.equal(result.headers.get('cache-control'), 'private, no-store');
    const bytes = Buffer.from(await result.arrayBuffer());
    assert.deepEqual(manifest.files[name], { size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') });
    const rows = await Array.fromAsync(interchange([bytes], { format, encoding: 'FSW', mode: 'update' }));
    assert.deepEqual(rows, [{ id: eid, sign, signtext: 'L520x520S10000490x490 R520x520S10011490x490 S38700463x496',
      terms: [word, 'Flower'], text: '+formula\n"hi"', source: "'literal", detail: 'Left and right lanes', attribution: 'Demo author' }]);
    if (format === 'csv') assert.match(bytes.toString(), /"'\+formula/);
  }
});

test('SignMaker reads all term and explicit alphabet alternatives in their own order', async () => {
  const other = eid.slice(0, -1) + '2';
  const second = 'R520x520S10011490x490';
  await owner.query('INSERT INTO entries(collection_id,id,sign) VALUES($1,$2,$3)', [cid, other, second]);
  await owner.query("INSERT INTO terms(entry_id,ordinal,term) VALUES($1,1,'FLOWER')", [other]);
  await owner.query("INSERT INTO alphabet_mappings VALUES($1,'é',1,$2),($1,'é',2,$3)", [cid, other, eid]);
  await work();
  const { alternatives } = await import('../public/signmaker-feeds.js');
  const feed = async kind => (await fetch(base + kind + '.json')).json();
  const dictionary = await feed('dictionary');
  assert.equal(dictionary.language, 'Libras');
  assert.deepEqual(alternatives(dictionary, cid, 'flower'), [sign, second]);
  assert.deepEqual(alternatives(await feed('alphabet'), cid, 'é'), [second, sign]);
  assert.deepEqual(alternatives(dictionary, cid, '__proto__'), []);
});

test('only valid changes to distinct alphabet signs refresh the eligible public feed', async () => {
  const other = eid.slice(0, -1) + '2';
  const duplicate = eid.slice(0, -1) + '3';
  const foreign = eid.slice(0, -1) + '4';
  const second = 'R520x520S10011490x490';
  await owner.query(`INSERT INTO entries(collection_id,id,sign)
    VALUES ($1,$2,$3), ($1,$4,$5), ((SELECT id FROM collections WHERE legacy_sgn=43),$6,$3)`,
    [cid, other, second, duplicate, sign, foreign]);
  const save = (character, ...ids) => post(collection + '/admin', {
    action: 'alphabet', character, entries: ids.join('\n'),
  });
  const alphabet = base + 'alphabet.json';
  const { alternatives } = await import('../public/signmaker-feeds.js');
  const read = async () => alternatives(await (await fetch(alphabet)).json(), cid, 'é');
  assert.equal(await work(), true);
  assert.equal((await fetch(alphabet)).status, 404);
  assert.equal((await save('E\u0301', eid, other)).status, 303);
  assert.equal(await work(), true);
  assert.deepEqual(await read(), [sign, second]);
  for (const ids of [[foreign], [eid, eid], [eid, duplicate]]) {
    const rejected = await save('É', ...ids);
    assert.equal(rejected.status, 422);
    assert.match(await rejected.text(), /different sign for each Entry/);
    assert.equal(await work(), false);
  }
  assert.equal((await save('É', other, eid)).status, 303);
  assert.deepEqual(await read(), [sign, second]);
  assert.equal(await work(), true);
  assert.deepEqual(await read(), [second, sign]);
  await owner.query('UPDATE entries SET sign=$1 WHERE id=$2', [second, eid]);
  await owner.query('UPDATE collections SET content_revision=content_revision+1 WHERE id=$1', [cid]);
  assert.equal(await work(), true);
  assert.deepEqual(await read(), [second]);
  assert.equal((await save('é')).status, 303);
  assert.equal(await work(), true);
  assert.equal((await fetch(alphabet)).status, 404);
  assert.equal((await fetch(base + 'dictionary.json')).status, 200);
  assert.equal((await (await fetch(base + 'manifest.json')).json()).revision, 5);
});

test('a manager refreshing exports needs the exact Site Grant when required', async t => {
  await owner.query('UPDATE collection_grants SET level=4');
  await owner.query('UPDATE collections SET require_site_grant=true WHERE id=$1', [cid]);
  await work();
  const status = async () => (await get(collection + '/admin')).text();
  const refresh = () => post(collection + '/admin', { action: 'refresh' });
  t.after(() => { delete provider.profile; });
  const grant = { site: 'synthetic.test', scope: 'country', country: 'BR', role: 'admin' };
  provider.profile = { site_grants: [grant] };
  assert.doesNotMatch(await status(), /Refresh downloads|Files written/);
  const denied = await refresh();
  assert.equal(denied.status, 403);
  assert.doesNotMatch(await denied.text(), /Refresh downloads|Files written|Ready|Jardim/);
  assert.equal(await work(), false);
  grant.role = 'manage';
  assert.match(await status(), /Files written 3/);
  const accepted = await refresh();
  assert.equal(accepted.status, 303);
  assert.equal(accepted.headers.get('location'), collection + '/admin#downloads');
  assert.match(await status(), /Queued · Collection revision 1 · Files written 0/);
  assert.match(await (await fetch(origin + collection)).text(), /Last successful version/);
  assert.equal(await work(), true);
  assert.deepEqual((await owner.query('SELECT action FROM audit_events')).rows, [{ action: 'export-refresh' }]);
});

for (const [change, sql, status] of [
  ['revocation', 'DELETE FROM collection_grants', 403],
  ['archive', 'UPDATE collections SET archived_at=now()', 404],
]) {
  test(change + ' during the build status check hides the entire settings page', async t => {
    await owner.query('UPDATE collections SET require_site_grant=true WHERE id=$1', [cid]);
    t.after(() => { delete provider.onUserInfo; });
    provider.onUserInfo = () => owner.query(sql);
    const denied = await get(collection + '/admin');
    assert.equal(denied.status, status);
    assert.doesNotMatch(await denied.text(), /Jardim|Refresh downloads|Files written|Save details/);
    assert.equal((await owner.query('SELECT FROM audit_events')).rowCount, 0);
  });
}

test('step-up returns to review without refreshing and a revoked manager cannot reuse the form', async t => {
  await work();
  const path = collection + '/admin';
  const original = await form(path);
  const refresh = () => submitWithReview(get, origin, cookie, path, { ...original, action: 'refresh' });
  await owner.query('UPDATE partner_sessions SET recent_auth_time=NULL');
  assert.doesNotMatch(await (await get(path)).text(), /Refresh downloads|Files written/);
  const start = await refresh();
  assert.equal(start.status, 303);
  assert.equal(new URL(start.headers.get('location')).searchParams.get('max_age'), '900');
  const login = await fetch(start.headers.get('location'), { redirect: 'manual' });
  const end = await fetch(login.headers.get('location'), { redirect: 'manual',
    headers: { cookie: start.headers.get('set-cookie').split(';')[0] + '; ' + cookie } });
  assert.equal(end.headers.get('location'), path);
  assert.match(await (await get(path)).text(), /Refresh downloads/);
  assert.equal(await work(), false);
  t.after(() => { delete provider.onUserInfo; });
  provider.onUserInfo = () => owner.query('DELETE FROM collection_grants');
  for (const response of [await refresh(), await get(path)]) {
    assert.equal(response.status, 403);
    assert.doesNotMatch(await response.text(), /Refresh downloads|Files written/);
  }
  assert.equal(await work(), false);
  assert.equal((await owner.query('SELECT FROM audit_events')).rowCount, 0);
});

test('failed builds keep the previous files and a manager can refresh them', async () => {
  await work();
  const previous = await (await fetch(base + 'manifest.json')).json();
  await owner.query('REVOKE SELECT ON active_terms FROM health_probe');
  await owner.query('UPDATE collections SET content_revision=2');
  try { await work(); } finally { await owner.query('GRANT SELECT ON active_terms TO health_probe'); }
  assert.deepEqual((await owner.query('SELECT status, failure, progress FROM exports')).rows,
    [{ status: 'queued', failure: 'build', progress: 2 }]);
  const retry = await owner.query('SELECT extract(epoch FROM available_at-clock_timestamp())::float AS seconds FROM exports');
  assert.ok(Math.abs(retry.rows[0].seconds - 5) < 0.5);
  assert.match(await (await get(collection + '/admin')).text(), /Files written 2/);
  assert.equal(await work(), false);
  assert.deepEqual(await (await fetch(base + 'manifest.json')).json(), previous);
  for (let i = 0; i < 2; i++) {
    assert.equal((await post(collection + '/admin', { action: 'refresh' })).status, 303);
  }
  assert.equal(await work(), true);
  assert.equal(await work(), false);
  const next = await (await fetch(base + 'manifest.json')).json();
  assert.equal(next.revision, 2);
  assert.deepEqual(next.files, previous.files);
});

test('restriction and Entry deletion withdraw all files before returning', async () => {
  await work();
  assert.equal((await fetch(base + 'entries.json')).status, 200);
  assert.equal((await policy(0)).status, 303);
  for (const file of ['entries.json','entries.csv','manifest.json','dictionary.json','alphabet.json']) {
    assert.equal((await fetch(base + file)).status, 404);
  }
  assert.equal(await work(), false);
  assert.equal((await policy(1)).status, 303);
  assert.equal((await fetch(base + 'entries.json')).status, 404);
  await work();
  assert.equal((await post(collection + '/entries/' + eid + '/delete', { action: 'delete', confirm: 'yes' })).status, 303);
  assert.equal((await fetch(base + 'entries.json')).status, 404);
  await work();
  assert.deepEqual((await (await fetch(base + 'entries.json')).json()).entries, []);
});

async function waitForBlockedWorker(client, count = 1) {
  for (let i = 0; i < 200; i++) {
    const waiting = await client.query(`SELECT FROM pg_stat_activity
      WHERE usename='health_probe' AND pg_backend_pid()=ANY(pg_blocking_pids(pid))`);
    if (waiting.rowCount >= count) return;
    await client.query('SELECT pg_stat_clear_snapshot(), pg_sleep(0.01)');
  }
  assert.fail('worker did not reach the lock');
}

test('a refresh waiting for the export row rechecks recent sign-in before queueing', async t => {
  await work();
  const now = Math.floor(Date.now() / 1000) + 15;
  t.mock.timers.enable({ apis: ['Date'], now: now * 1000 });
  await owner.query('UPDATE partner_sessions SET recent_auth_time=to_timestamp($1)', [now - 900]);
  const lock = await owner.connect();
  let refresh;
  try {
    await lock.query('BEGIN; SELECT FROM exports FOR UPDATE');
    refresh = post(collection + '/admin', { action: 'refresh' });
    await waitForBlockedWorker(lock);
    t.mock.timers.tick(1000);
  } finally {
    await lock.query('ROLLBACK');
    lock.release();
  }
  const challenge = await refresh;
  assert.equal(challenge.status, 303);
  assert.equal(new URL(challenge.headers.get('location')).searchParams.get('max_age'), '900');
  assert.equal(await work(), false);
  assert.equal((await owner.query('SELECT FROM audit_events')).rowCount, 0);
});

test('a manager can check progress without replacing or auditing a running attempt', async () => {
  await owner.query(`UPDATE exports SET status='running', attempts=1, lease=gen_random_uuid(),
    lease_until=clock_timestamp()+interval '30 seconds', progress=2`);
  const before = await owner.query('SELECT * FROM exports');
  const admin = await (await get(collection + '/admin')).text();
  assert.match(admin, /Processing · Collection revision 1 · Files written 2/);
  assert.doesNotMatch(admin, /Refresh downloads/);
  const response = await post(collection + '/admin', { action: 'refresh' });
  assert.equal(response.status, 409);
  assert.ok((await response.text()).includes(collection + '/admin#downloads'));
  assert.deepEqual((await owner.query('SELECT * FROM exports')).rows, before.rows);
  assert.equal((await owner.query('SELECT FROM audit_events')).rowCount, 0);
});

for (const action of ['restrict', 'archive']) {
  test(action + ' during a rebuild withdraws every nginx download and fences the staged worker', async () => {
    await owner.query("INSERT INTO alphabet_mappings VALUES($1,'é',1,$2)", [cid, eid]);
    await work();
    const previous = await (await fetch(base + 'manifest.json')).json();
    const files = ['entries.csv', 'entries.json', 'dictionary.json', 'alphabet.json', 'manifest.json'];
    for (const file of files) assert.equal((await fetch(base + file)).status, 200);
    await owner.query('UPDATE collections SET content_revision=2 WHERE id=$1', [cid]);
    const lock = await owner.connect();
    let rebuild, change;
    try {
      // Queue the visibility confirmation before the worker at the switch lock.
      const path = collection + '/admin';
      const { csrf, revision } = await form(path);
      const send = formSender(get, origin, cookie, csrf);
      const proposal = await send(path, action === 'restrict'
        ? { action: 'policy', revision, public_level: 0, registered_level: 0, country: 'BR', region: 'BR-SP' }
        : { action, revision });
      const reviewPath = proposal.headers.get('location');
      const review = grantConfirmation(await (await get(reviewPath)).text());
      await lock.query('BEGIN; LOCK TABLE collections IN EXCLUSIVE MODE');
      change = send(reviewPath, { action: 'confirm', review });
      await waitForBlockedWorker(lock);
      rebuild = work();
      await waitForBlockedWorker(lock, 2);
      const { rows: [{ lease }] } = await owner.query('SELECT lease FROM exports');
      assert.deepEqual(JSON.parse(await readFile(join(root, 'export-stage', lease, 'manifest.json'))).revision, 2);
      assert.deepEqual(await (await fetch(base + 'manifest.json')).json(), previous);
      for (const path of ['/export-stage/' + lease, '/exports/export-stage/' + lease,
        '/exports/live/' + cid, '/exports/generations/' + cid + '/' + lease]) {
        assert.equal((await fetch(new URL(path + '/entries.csv', base))).status, 404);
      }
    } finally {
      await lock.query('ROLLBACK');
      lock.release();
      await Promise.all([rebuild, change]);
    }
    assert.equal((await change).status, 303);
    assert.equal((await fetch(origin + collection)).status, 404);
    assert.equal(await work(), false);
    for (const file of files) assert.equal((await fetch(base + file)).status, 404);
  });
}

test('publication rechecks the lease after waiting for the export row lock', async () => {
  await work();
  const previous = await readlink(join(root, 'exports/live', cid));
  await owner.query('UPDATE collections SET content_revision=2');
  await expireWhileWaiting('SELECT FROM collections FOR UPDATE');
  assert.equal(await readlink(join(root, 'exports/live', cid)), previous);
  assert.equal(await work(), true);
  assert.equal((await (await fetch(base + 'manifest.json')).json()).revision, 2);
});

async function seedPrivateExport() {
  assert.equal((await policy(0)).status, 303);
  await owner.query('INSERT INTO entries(collection_id, sign) SELECT $1,$2 FROM generate_series(1,200)', [cid, sign]);
}

async function requestPrivateExport() {
  await seedPrivateExport();
  const accepted = await post(collection + '/exports/entries.json', {});
  assert.equal(accepted.status, 303);
  return accepted.headers.get('location');
}

test('a private receipt reports progress without polling the download or extending the session', async () => {
  const link = await requestPrivateExport();
  const receipt = await get(link);
  assert.equal(receipt.status, 202);
  const html = await receipt.text();
  assert.match(html, /Download receipt/);
  assert.ok(html.includes(new URL(origin + link).searchParams.get('job')));
  assert.match(html, /Queued/);
  const status = receipt.headers.get('location');
  assert.equal(status, link + '&status=1');
  await owner.query("UPDATE partner_sessions SET last_activity=now()-interval '1 minute'");
  const activity = async () => (await owner.query('SELECT id,last_activity FROM partner_sessions ORDER BY id')).rows;
  const before = await activity();
  const lock = await owner.connect();
  try {
    await lock.query('BEGIN; LOCK TABLE entries IN ACCESS EXCLUSIVE MODE');
    const preparing = work();
    await waitForBlockedWorker(lock);
    const running = await get(status);
    assert.equal(running.status, 202);
    assert.match(await running.text(), /Processing[\s\S]*Attempts[\s\S]*1 \/ 3/);
    await lock.query('COMMIT');
    await preparing;
  } finally {
    await lock.query('ROLLBACK');
    lock.release();
  }
  const ready = await get(status);
  assert.equal(ready.status, 200);
  assert.equal(ready.headers.get('cache-control'), 'private, no-store');
  assert.equal(ready.headers.get('content-disposition'), null);
  assert.match((await ready.text()).replace(/<[^>]+>/g, ''), /Ready[\s\S]*Entries processed 201[\s\S]*Download JSON/);
  assert.deepEqual(await activity(), before);
});

async function interruptedDownload() {
  await owner.query(`UPDATE exports SET status='running', attempts=3, lease=gen_random_uuid(),
    lease_until=clock_timestamp() WHERE actor_id IS NOT NULL`);
  assert.equal(await work(), true);
}

test('only the requester can retry a current failed private download', async () => {
  const link = await requestPrivateExport();
  const receipt = link + '&status=1';
  await interruptedDownload();
  const failed = await get(receipt);
  assert.match(await failed.text(), /The worker timed out.[\s\S]*Try again/);
  await owner.query(`INSERT INTO collection_grants (collection_id, principal_id, level, grantor_id, origin)
    SELECT $1,id,1,id,'fixture' FROM principals WHERE issuer=$2`, [cid, foreign.issuer]);
  const foreignGet = (path, options) => fetch(foreign.origin + path, { headers: { cookie: foreign.cookie }, ...options });
  const page = await (await foreignGet(collection + '/exports/entries.json')).text();
  const csrf = /name="csrf" value="([^"]+)"/.exec(page)[1];
  const other = await formSender(foreignGet, foreign.origin, foreign.cookie, csrf)(receipt, {});
  assert.equal(other.status, 404);
  assert.equal(await other.text(), '');
  const retry = formSender(get, origin, cookie, (await form(receipt)).csrf);
  await owner.query('UPDATE collections SET content_revision=content_revision+1');
  const denied = await retry(receipt, {});
  assert.equal(denied.status, 404);
  assert.equal(await denied.text(), '');
  assert.equal(await work(), false);
  assert.deepEqual((await owner.query('SELECT status, revision FROM exports')).rows, [{ status: 'failed', revision: 1 }]);
  const fresh = (await post(collection + '/exports/entries.json', {})).headers.get('location');
  await interruptedDownload();
  const accepted = await retry(fresh + '&status=1', {});
  assert.equal(accepted.status, 303);
  const replacement = accepted.headers.get('location');
  assert.notEqual(replacement, fresh);
  const jobs = async () => (await owner.query('SELECT * FROM exports')).rows;
  const queued = await jobs();
  const replay = await retry(fresh + '&status=1', {});
  assert.equal(replay.status, 404);
  assert.equal(await replay.text(), '');
  assert.deepEqual(await jobs(), queued);
  assert.equal(await work(), true);
  assert.equal((await (await get(replacement)).json()).entries.length, 201);
});

for (const [reason, change] of [
  ['access revocation', 'DELETE FROM collection_grants'],
  ['archive', 'UPDATE collections SET archived_at=clock_timestamp()'],
  ['policy change', 'UPDATE collections SET policy_revision=policy_revision+1'],
  ['content change', 'UPDATE collections SET content_revision=content_revision+1'],
  ['expiry', 'UPDATE exports SET expires_at=clock_timestamp()'],
]) {
  test('private preparation discards the job and file after in-flight ' + reason, async () => {
    const link = await requestPrivateExport();
    const lock = await owner.connect();
    try {
      await lock.query('BEGIN; LOCK TABLE entries IN ACCESS EXCLUSIVE MODE');
      const preparing = work();
      await waitForBlockedWorker(lock);
      const { rows: [{ lease }] } = await owner.query('SELECT lease FROM exports');
      await owner.query(change);
      await lock.query('COMMIT');
      await preparing;
      assert.equal((await owner.query('SELECT FROM exports')).rowCount, 0);
      await assert.rejects(readFile(join(root, 'export-private', lease)), { code: 'ENOENT' });
      assert.equal((await get(link)).status, 404);
    } finally {
      await lock.query('ROLLBACK');
      lock.release();
    }
  });
}

test('private preparation rechecks View after waiting for the job lock', async () => {
  const link = await requestPrivateExport();
  const entries = await owner.connect();
  const job = await owner.connect();
  try {
    await entries.query('BEGIN; LOCK TABLE entries IN ACCESS EXCLUSIVE MODE');
    const preparing = work();
    await waitForBlockedWorker(entries);
    await job.query('BEGIN');
    const { rows: [{ lease }] } = await job.query('SELECT lease FROM exports FOR UPDATE');
    await entries.query('COMMIT');
    await waitForBlockedWorker(job);
    await owner.query('DELETE FROM collection_grants');
    await job.query('COMMIT');
    await preparing;
    assert.equal((await owner.query('SELECT FROM exports')).rowCount, 0);
    await assert.rejects(readFile(join(root, 'export-private', lease)), { code: 'ENOENT' });
    assert.equal((await get(link)).status, 404);
  } finally {
    for (const client of [entries, job]) {
      await client.query('ROLLBACK');
      client.release();
    }
  }
});

test('private preparation cannot finish after lease expiry during a lock wait', async () => {
  const link = await requestPrivateExport();
  await expireWhileWaiting('LOCK TABLE entries IN ACCESS EXCLUSIVE MODE');
  assert.equal((await get(link)).status, 202);
  assert.equal(await work(), true);
  assert.equal((await (await get(link)).json()).entries.length, 201);
});

test('a replaced private worker leaves the new owner’s file and download intact', async () => {
  const link = await requestPrivateExport();
  const lock = await owner.connect();
  try {
    await lock.query('BEGIN; LOCK TABLE entries IN ACCESS EXCLUSIVE MODE');
    const stale = work();
    await waitForBlockedWorker(lock);
    const first = await owner.query('UPDATE exports SET lease_until=clock_timestamp() RETURNING lease');
    const successor = work();
    await waitForBlockedWorker(lock, 2);
    const { rows: [{ lease }] } = await owner.query('SELECT lease FROM exports');
    assert.notEqual(lease, first.rows[0].lease);
    await lock.query('COMMIT');
    await Promise.all([stale, successor]);
    assert.deepEqual((await owner.query('SELECT status, attempts, private_file, progress, failure FROM exports')).rows,
      [{ status: 'succeeded', attempts: 2, private_file: lease, progress: 201, failure: null }]);
    assert.equal((await (await get(link)).json()).entries.length, 201);
    await assert.rejects(readFile(join(root, 'export-private', first.rows[0].lease)), { code: 'ENOENT' });
  } finally {
    await lock.query('ROLLBACK');
    lock.release();
  }
});

async function expireWhileWaiting(lock) {
  const collectionLock = await owner.connect();
  const rowLock = await owner.connect();
  try {
    await collectionLock.query('BEGIN');
    await collectionLock.query(lock);
    const stale = work();
    await waitForBlockedWorker(collectionLock);
    await owner.query("UPDATE exports SET lease_until=clock_timestamp()+interval '1 second'");
    await rowLock.query('BEGIN; SELECT FROM exports FOR UPDATE');
    await collectionLock.query('COMMIT');
    await waitForBlockedWorker(rowLock);
    await rowLock.query('SELECT pg_sleep(1); COMMIT');
    await stale;
  } finally {
    for (const client of [collectionLock, rowLock]) {
      await client.query('ROLLBACK');
      client.release();
    }
  }
}

test('a worker waiting to switch cannot publish a superseded snapshot', async () => {
  await work();
  await owner.query('UPDATE collections SET content_revision=2');
  const client = await owner.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT FROM collections WHERE id=$1 FOR UPDATE', [cid]);
    const stale = work();
    await waitForBlockedWorker(client);
    assert.equal((await (await fetch(base + 'manifest.json')).json()).revision, 1);
    await client.query('UPDATE collections SET content_revision=3; COMMIT');
    await stale;
    assert.equal((await (await fetch(base + 'manifest.json')).json()).revision, 1);
    assert.equal(await work(), true);
    assert.equal((await (await fetch(base + 'manifest.json')).json()).revision, 3);
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
});

test('only current readers can stream private CSV and JSON', async () => {
  assert.equal((await policy(0)).status, 303);
  for (const format of ['csv', 'json']) {
    const path = collection + '/exports/entries.' + format;
    const result = await get(path);
    assert.equal(result.status, 200);
    assert.equal(result.headers.get('cache-control'), 'private, no-store');
    const rows = await Array.fromAsync(interchange([Buffer.from(await result.arrayBuffer())], { format, encoding: 'FSW', mode: 'update' }));
    assert.equal(rows[0].sign, sign);
    assert.equal((await fetch(origin + path)).status, 404);
  }
  assert.equal((await get(collection + '/exports/dictionary.json')).status, 404);
  await owner.query('DELETE FROM collection_grants');
  assert.equal((await get(collection + '/exports/entries.json')).status, 404);
});

async function assertPrivateDenial(response) {
  assert.equal(response.status, 404);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  for (const header of ['content-length', 'content-range', 'accept-ranges', 'content-disposition', 'etag']) {
    assert.equal(response.headers.get(header), null, header);
  }
  assert.equal((await response.arrayBuffer()).byteLength, 0);
}

async function deniedDownload(link, site = { origin, cookie }) {
  for (const method of ['HEAD', 'GET']) {
    const response = await fetch(site.origin + link, { method, headers: { cookie: site.cookie, range: 'bytes=0-11' } });
    await assertPrivateDenial(response);
  }
}

for (const prepared of [false, true]) {
  test('a session ending during a ' + (prepared ? 'prepared' : 'direct') + ' read prevents disclosure', async () => {
    let urls;
    if (prepared) {
      const link = await requestPrivateExport();
      await work();
      urls = [link, link + '&status=1'];
    } else {
      assert.equal((await policy(0)).status, 303);
      urls = ['csv', 'json'].map(format => collection + '/exports/entries.' + format);
    }
    const lock = await owner.connect();
    try {
      await lock.query('BEGIN; LOCK TABLE ' + (prepared ? 'exports' : 'entries') + ' IN ACCESS EXCLUSIVE MODE');
      const requests = urls.map(url => get(url, { headers: { cookie, range: 'bytes=0-11' } }));
      await waitForBlockedWorker(lock, 2);
      await owner.query('UPDATE partner_session_status SET closing_at=clock_timestamp()');
      await lock.query('COMMIT');
      for (const response of await Promise.all(requests)) await assertPrivateDenial(response);
    } finally {
      await lock.query('ROLLBACK');
      lock.release();
      await owner.query('UPDATE partner_session_status SET closing_at=NULL');
    }
  });
}

test('expiry during the session recheck denies the receipt and Range request', async () => {
  const link = await requestPrivateExport();
  await work();
  const jobs = await owner.connect();
  const sessions = await owner.connect();
  try {
    await jobs.query('BEGIN; LOCK TABLE exports IN ACCESS EXCLUSIVE MODE');
    const requests = [link, link + '&status=1'].map(url => get(url, { headers: { cookie, range: 'bytes=0-11' } }));
    await waitForBlockedWorker(jobs, 2);
    await sessions.query('BEGIN; LOCK TABLE partner_sessions IN ACCESS EXCLUSIVE MODE');
    await jobs.query('COMMIT');
    await waitForBlockedWorker(sessions, 2);
    await owner.query('UPDATE exports SET expires_at=clock_timestamp()');
    await sessions.query('COMMIT');
    for (const response of await Promise.all(requests)) await assertPrivateDenial(response);
  } finally {
    for (const client of [jobs, sessions]) {
      await client.query('ROLLBACK');
      client.release();
    }
  }
});

test('a missing prepared file reveals no bytes or size while the receipt is current', async () => {
  const link = await requestPrivateExport();
  assert.equal(await work(), true);
  const { rows: [{ private_file }] } = await owner.query('SELECT private_file FROM exports');
  await rm(join(root, 'export-private', private_file));
  await deniedDownload(link);
});

test('private CSV bytes expire outside public storage and disclose no size', async () => {
  await seedPrivateExport();
  const path = collection + '/exports/entries.csv';
  const link = (await post(path, {})).headers.get('location');
  assert.equal(await work(), true);
  const result = await get(link);
  assert.equal(result.status, 200);
  assert.equal(result.headers.get('cache-control'), 'private, no-store');
  assert.equal(result.headers.get('content-disposition'), 'attachment; filename="entries.csv"');
  const bytes = Buffer.from(await result.arrayBuffer());
  const rows = await Array.fromAsync(interchange([bytes], { format: 'csv', encoding: 'FSW', mode: 'update' }));
  assert.equal(rows.length, 201);
  assert.equal(rows[0].sign, sign);
  const { rows: [{ private_file }] } = await owner.query('SELECT private_file FROM exports');
  const file = join(root, 'export-private', private_file);
  assert.deepEqual(await readFile(file), bytes);
  for (const name of ['entries.csv', 'entries.json', 'manifest.json', 'dictionary.json', 'alphabet.json']) {
    assert.equal((await fetch(base + name)).status, 404);
  }
  await assert.rejects(readlink(join(root, 'exports/live', cid)), { code: 'ENOENT' });
  await deniedDownload(link + '&status=1&status=1');
  await deniedDownload(link + '&status=0');
  await owner.query('UPDATE exports SET expires_at=clock_timestamp()');
  await deniedDownload(link);
  await deniedDownload(link + '&status=1');
  assert.equal(await work(), false);
  await assert.rejects(readFile(file), { code: 'ENOENT' });
});

test('slow private exports require a protected request and recheck policy, access and expiry', async () => {
  await seedPrivateExport();
  const path = collection + '/exports/entries.json';
  const prepare = async () => {
    const accepted = await post(path, {});
    assert.equal(accepted.status, 303);
    const link = accepted.headers.get('location');
    assert.ok(link.startsWith(path + '?job='));
    assert.equal((await get(link)).status, 202);
    assert.equal(await work(), true);
    return link;
  };
  assert.equal((await get(path, { method: 'POST' })).status, 403);
  const link = await prepare();
  const result = await get(link);
  assert.equal(result.headers.get('cache-control'), 'private, no-store');
  assert.equal((await result.json()).entries.length, 201);
  const part = await get(link, { headers: { cookie, range: 'bytes=0-11' } });
  assert.equal(part.status, 206);
  assert.equal(await part.text(), '{"version":1');
  assert.equal((await fetch(origin + link)).status, 404);
  const other = cid.slice(0, -1) + '3';
  await owner.query(`INSERT INTO collection_grants (collection_id, principal_id, level, grantor_id, origin)
    SELECT CASE WHEN issuer=$1 THEN $2::uuid ELSE $3::uuid END,id,1,id,'fixture' FROM principals`, [issuer, other, cid]);
  assert.equal((await get(link.replace(cid, other))).status, 404);
  await deniedDownload(link, foreign);
  await deniedDownload(link + '&status=1', foreign);
  assert.equal((await get(link.replace('.json', '.csv'))).status, 404);
  assert.equal((await fetch(base + 'entries.json')).status, 404);
  const savedFile = async () => join(root, 'export-private', (await owner.query('SELECT private_file FROM exports')).rows[0].private_file);
  const superseded = await savedFile();
  await owner.query('UPDATE collections SET policy_revision=policy_revision+1');
  await deniedDownload(link);
  const next = await prepare();
  await assert.rejects(readFile(superseded), { code: 'ENOENT' });
  const expired = await savedFile();
  await owner.query("UPDATE exports SET expires_at=now()-interval '1 second'");
  await deniedDownload(next);
  const last = await prepare();
  await assert.rejects(readFile(expired), { code: 'ENOENT' });
  await owner.query('DELETE FROM collection_grants');
  await deniedDownload(last);
  await deniedDownload(last + '&status=1');
});

test('Collection downloads and SignMaker load the same public files without exposing generation URLs', async t => {
  await owner.query("INSERT INTO alphabet_mappings VALUES($1,'é',1,$2)", [cid, eid]);
  await work();
  const generation = await readlink(join(root, 'exports/live', cid));
  const old = new URL('/exports/' + generation.slice(3) + '/entries.json', base);
  assert.equal((await fetch(old)).status, 404);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ ignoreHTTPSErrors: true });
  page.setDefaultTimeout(4000);
  await page.goto(origin + collection);
  const grid = await page.locator('.cards').boundingBox();
  for (const name of ['CSV', 'SignMaker']) {
    const link = page.getByRole('link', { name, exact: true });
    assert.ok((await link.boundingBox()).y >= grid.y + grid.height);
  }
  assert.equal(await page.getByRole('link', { name: 'CSV' }).getAttribute('href'), '/exports/' + cid + '/entries.csv');
  await clickAndNavigate(page.getByRole('link', { name: 'SignMaker', exact: true }));
  const use = page.getByRole('button', { name: 'Use current sign' });
  const input = page.locator('textarea[name=value]');
  await input.fill('unfinished');
  async function assertNoChoices() {
    assert.ok(await use.isDisabled());
    assert.equal(await page.getByRole('combobox', { disabled: true }).count(), 2);
    assert.equal(await input.inputValue(), 'unfinished');
  }
  await assertNoChoices();
  await page.route('**/alphabet.json', route => route.fulfill({
    json: { version: 1, collection: cid, mappings: [] },
  }), { times: 1 });
  const alphabet = page.getByRole('button', { name: 'Alphabet' });
  const empty = page.waitForResponse('**/alphabet.json');
  await alphabet.click();
  await empty;
  await page.getByRole('button', { name: 'Alphabet', disabled: false }).waitFor();
  await assertNoChoices();
  await page.getByRole('button', { name: 'Dictionary' }).click();
  await page.locator('#signmaker-feeds select').first().selectOption('flower');
  await page.locator('#signmaker-feeds [data-use]').click();
  assert.equal(await page.locator('textarea[name=value]').inputValue(), sign);
  assert.equal((await post(collection + '/admin', { action: 'archive' })).status, 303);
  assert.equal((await fetch(old)).status, 404);
  assert.equal((await fetch(base + 'entries.json')).status, 404);
  await input.fill('unfinished');
  for (const name of ['Dictionary', 'Alphabet']) {
    await page.getByRole('button', { name }).click();
    await page.getByText('Service unavailable', { exact: true }).waitFor();
    await assertNoChoices();
  }
  await input.fill(sign);
  const response = page.waitForResponse(page.url());
  await clickAndNavigate(page.getByRole('button', { name: 'Preview' }));
  assert.equal((await response).status(), 404);
});

test('a missing installation marker blocks a restriction even without media attachments', async () => {
  await work();
  const marker = join(root, '.installation');
  await rename(marker, marker + '.bak');
  try {
    assert.equal((await policy(0)).status, 503);
    assert.equal((await fetch(origin + collection)).status, 200);
  } finally { await rename(marker + '.bak', marker); }
});

test('reconciliation withdraws ineligible files and replaces a lost pointer', async () => {
  const { reconcileExports } = await import('../dist/export-worker.js');
  await work();
  await rm(join(root, 'exports/live', cid));
  await reconcileExports(db, root);
  assert.equal((await fetch(base + 'entries.json')).status, 200);
  await owner.query('UPDATE collections SET public_level=0');
  await reconcileExports(db, root);
  assert.equal((await fetch(base + 'entries.json')).status, 404);
});

test('only ready attachment descriptors survive export and reconciliation', async () => {
  const { DiskMedia } = await import('../dist/media-storage.js');
  const { checkStorage, reconcileMedia } = await import('../dist/media-publication.js');
  await checkStorage(db, new DiskMedia(root));
  const { rows: [file] } = await owner.query(`INSERT INTO media(entry_id,object_key,mime,size,sha256,filename,position,uploader)
    SELECT $1,gen_random_uuid(),'image/png',12,decode(repeat('ff',32),'hex'),'flower.png',1,id
    FROM principals WHERE issuer=$2 RETURNING id,uploader,object_key`, [eid, issuer]);
  await work();
  const exported = await (await fetch(base + 'entries.json')).text();
  assert.ok(!exported.includes(file.object_key) && !exported.includes(file.uploader));
  assert.deepEqual(JSON.parse(exported).entries[0].media, [{ id: file.id, mime: 'image/png', size: 12,
    sha256: 'ff'.repeat(32), filename: 'flower.png' }]);
  await assert.rejects(reconcileMedia(db, new DiskMedia(root)), /reconciliation failed/);
  assert.equal(await work(), true);
  assert.deepEqual((await (await fetch(base + 'entries.json')).json()).entries[0].media, []);
});

for (const firstBuild of [true, false]) {
  test('a failed switch commit restores the previous nginx state, first build=' + firstBuild, async () => {
    const { reconcileExports } = await import('../dist/export-worker.js');
    if (!firstBuild) await work();
    const previous = firstBuild ? null : await (await fetch(base + 'manifest.json')).json();
    await owner.query(`UPDATE collections SET content_revision=2;
      CREATE FUNCTION interrupt_switch() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'simulated commit failure'; END $$;
      CREATE CONSTRAINT TRIGGER interrupt_switch AFTER UPDATE ON exports DEFERRABLE INITIALLY DEFERRED
        FOR EACH ROW WHEN (NEW.status='succeeded') EXECUTE FUNCTION interrupt_switch()`);
    try { await work(); } finally { await owner.query('DROP FUNCTION interrupt_switch() CASCADE'); }
    assert.deepEqual((await owner.query('SELECT status, failure, progress FROM exports')).rows,
      [{ status: 'queued', failure: 'switch', progress: 3 }]);
    assert.match(await (await get(collection + '/admin')).text(), /Could not publish the files/);
    const check = async () => {
      assert.equal((await fetch(base + 'entries.csv')).status, firstBuild ? 404 : 200);
      const manifest = await fetch(base + 'manifest.json');
      if (firstBuild) assert.equal(manifest.status, 404);
      else assert.deepEqual(await manifest.json(), previous);
    };
    await check();
    await reconcileExports(db, root);
    await check();
  });
}

test('a damaged file invalidates the generation even when the manifest is intact', async () => {
  const { reconcileExports } = await import('../dist/export-worker.js');
  await work();
  const csv = join(root, 'exports/live', cid, 'entries.csv');
  const bytes = await readFile(csv);
  await writeFile(csv, Buffer.alloc(bytes.length));
  await reconcileExports(db, root);
  assert.equal((await fetch(base + 'entries.json')).status, 404);
  assert.equal(await work(), true);
  assert.deepEqual(await readFile(csv), bytes);
});

test('failed first builds display a safe manager status and allow retry', async () => {
  await owner.query('UPDATE exports SET attempts=2');
  await owner.query('REVOKE SELECT ON active_terms FROM health_probe');
  try { await work(); } finally { await owner.query('GRANT SELECT ON active_terms TO health_probe'); }
  assert.deepEqual((await owner.query('SELECT status, failure, progress FROM exports')).rows,
    [{ status: 'failed', failure: 'build', progress: 2 }]);
  assert.match(await (await get(collection + '/admin')).text(), /Could not build the files/);
  assert.doesNotMatch(await (await fetch(origin + collection)).text(), /Queued|Could not build the files/);
  assert.equal((await post(collection + '/admin', { action: 'refresh' })).status, 303);
  assert.equal(await work(), true);
  assert.match(await (await get(collection + '/admin')).text(), /Files written.*3/);
});

test('an abandoned third publication fails without a fourth attempt and allows manual refresh', async () => {
  await work();
  const previous = await readlink(join(root, 'exports/live', cid));
  await owner.query(`UPDATE collections SET content_revision=2;
    UPDATE exports SET status='running', attempts=3, progress=2, lease=gen_random_uuid(), lease_until=clock_timestamp()`);
  assert.equal(await work(), true);
  assert.deepEqual((await owner.query('SELECT status, attempts, progress, failure, lease, lease_until FROM exports')).rows,
    [{ status: 'failed', attempts: 3, progress: 0, failure: 'lease', lease: null, lease_until: null }]);
  assert.equal(await work(), false);
  assert.match(await (await get(collection + '/admin')).text(), /The worker timed out/);
  assert.equal(await readlink(join(root, 'exports/live', cid)), previous);
  assert.equal((await post(collection + '/admin', { action: 'refresh' })).status, 303);
  assert.equal(await work(), true);
  assert.equal((await (await fetch(base + 'manifest.json')).json()).revision, 2);
});

test('a lost heartbeat stops publication before taking the storage lock', async () => {
  const { DiskMedia } = await import('../dist/media-storage.js');
  const { setTimeout: delay } = await import('node:timers/promises');
  await work();
  const previous = await readlink(join(root, 'exports/live', cid));
  await owner.query('UPDATE collections SET content_revision=2');
  const client = await owner.connect();
  try {
    await client.query('BEGIN; SELECT FROM collections FOR UPDATE');
    const stale = work();
    await waitForBlockedWorker(client);
    const successor = await owner.query(`UPDATE exports SET lease=gen_random_uuid(), attempts=2, progress=1,
      lease_until=clock_timestamp()+interval '30 seconds' RETURNING *`);
    await delay(5500);
    await new DiskMedia(root).exclusive(cid, async () => {
      await client.query('COMMIT');
      assert.equal(await Promise.race([stale, delay(2000, false, { ref: false })]), true);
    });
    assert.deepEqual((await owner.query('SELECT * FROM exports')).rows, successor.rows);
    assert.equal(await readlink(join(root, 'exports/live', cid)), previous);
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
});

const downloadLabels = {
  en: {
    prepare: 'Prepare download', poll: 'Check download', timeout: 'The worker timed out.',
    retry: 'Try again', retrieve: 'Download JSON',
    current: 'Current version', previous: 'Last successful version', manifest: 'Manifest', checksums: 'Checksums',
    settings: 'Collection settings', failure: 'Could not build the files.', refresh: 'Refresh downloads',
    check: 'Check build status', queued: 'Queued', ready: 'Ready', downloads: 'Downloads',
  },
  'pt-BR': {
    prepare: 'Preparar download', poll: 'Verificar download', timeout: 'O tempo de processamento acabou.',
    retry: 'Tentar novamente', retrieve: 'Baixar JSON',
    current: 'Versão atual', previous: 'Última versão gerada com sucesso', manifest: 'Manifesto', checksums: 'Somas de verificação',
    settings: 'Configurações da coleção', failure: 'Não foi possível criar os arquivos.', refresh: 'Atualizar downloads',
    check: 'Verificar progresso', queued: 'Na fila', ready: 'Pronto', downloads: 'Downloads',
  },
  ar: {
    prepare: 'تحضير التنزيل', poll: 'تحقق من التنزيل', timeout: 'انتهت مهلة المعالجة.',
    retry: 'إعادة المحاولة', retrieve: 'تنزيل JSON',
    current: 'الإصدار الحالي', previous: 'آخر إصدار ناجح', manifest: 'بيان الملفات', checksums: 'قيم التحقق',
    settings: 'إعدادات المجموعة', failure: 'تعذر إنشاء الملفات.', refresh: 'تحديث التنزيلات',
    check: 'التحقق من حالة الإنشاء', queued: 'في الانتظار', ready: 'جاهز', downloads: 'التنزيلات',
  },
};

async function downloadPage(t, javaScriptEnabled) {
  const browser = await chromium.launch({ args: ['--ignore-certificate-errors'] });
  t.after(() => browser.close());
  const page = await browser.newPage({ javaScriptEnabled, ignoreHTTPSErrors: true, hasTouch: true });
  page.setDefaultTimeout(5000);
  await page.context().addCookies([{ name: '__Host-signpuddle', value: cookie.split('=')[1], url: origin, secure: true }]);
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
  const focused = locator => locator.evaluate(node => node === document.activeElement);
  const link = name => page.getByRole('link', { name, exact: true });
  const button = name => page.getByRole('button', { name, exact: true });
  return { page, fits, focused, link, button };
}

test('automatic receipt checks show a running heartbeat, recover manually and clear revoked details', async t => {
  const { page, link, focused } = await downloadPage(t, true);
  await page.clock.install();
  const receipt = origin + await requestPrivateExport() + '&status=1';
  await page.goto(receipt);
  const status = page.getByRole('status');
  const refresh = link('Check download');
  assert.match(await status.innerText(), /Queued.*Entries processed 0/s);
  const lock = await owner.connect();
  let preparing;
  try {
    await lock.query('BEGIN');
    await lock.query('SELECT FROM collections WHERE id=$1 FOR UPDATE', [cid]);
    preparing = work();
    await waitForBlockedWorker(lock);
    await page.clock.fastForward(3500);
    await status.filter({ hasText: 'Processing' }).waitFor();
    await status.filter({ hasText: 'Entries processed 201' }).waitFor({ timeout: 12000 });
    assert.ok(await focused(status));
    await page.route(receipt, route => route.abort(), { times: 1 });
    await page.clock.fastForward(3500);
    await status.filter({ hasText: 'Service unavailable' }).waitFor();
    await enterAndNavigate(refresh);
    await status.filter({ hasText: 'Entries processed 201' }).waitFor();
    await owner.query('DELETE FROM collection_grants');
    await page.clock.fastForward(3500);
    await status.filter({ hasText: 'Page not found' }).waitFor();
    assert.doesNotMatch(await page.getByRole('main').innerText(), /Jardim|Download receipt|201|Check download/);
    assert.ok(await focused(status));
  } finally {
    await lock.query('ROLLBACK');
    lock.release();
    await preparing;
  }
});

for (const javaScriptEnabled of [false, true]) {
  test('localized private download receipt, failure and retry, JavaScript=' + javaScriptEnabled, async t => {
    const { page, fits, focused, link, button } = await downloadPage(t, javaScriptEnabled);
    if (javaScriptEnabled) await page.clock.install();
    await seedPrivateExport();
    await owner.query('UPDATE collection_grants SET level=1');
    await owner.query('UPDATE collections SET name=$1 WHERE id=$2', ['Jardim'.repeat(30), cid]);
    const status = page.getByRole('status');
    for (const [width, height] of [[390, 844], [768, 1024], [1440, 900]]) {
      await page.setViewportSize({ width, height });
      for (const [locale, labels] of Object.entries(downloadLabels)) {
        const url = origin + collection.replace('/en/', '/' + locale + '/');
        await owner.query('UPDATE collections SET content_revision=content_revision+1 WHERE id=$1', [cid]);
        assert.equal((await page.goto(url)).status(), 200);
        const panel = page.getByRole('region', { name: labels.downloads });
        assert.equal(await panel.getByRole('link').count(), 2);
        await enterAndNavigate(panel.getByRole('link', { name: 'JSON' }));
        const prepare = button(labels.prepare);
        await prepare.waitFor();
        assert.ok(await focused(prepare));
        assert.ok(await fits());
        if (width === 390) await tapAndNavigate(prepare);
        else await navigate(page, () => page.keyboard.press('Enter'));
        const refresh = link(labels.poll);
        await refresh.waitFor();
        assert.equal(await page.evaluate(() => document.dir), locale === 'ar' ? 'rtl' : 'ltr');
        assert.ok((await status.innerText()).includes(labels.queued));
        assert.ok(await focused(status));
        await page.keyboard.press('Tab');
        assert.ok(await focused(refresh));
        assert.ok(await fits());
        await interruptedDownload();
        if (javaScriptEnabled && width === 390) await page.clock.fastForward(3500);
        else await navigate(page, () => page.keyboard.press('Enter'));
        const alert = page.getByRole('alert');
        assert.equal(await alert.innerText(), labels.timeout);
        assert.ok(await focused(alert));
        await page.keyboard.press('Tab');
        assert.ok(await focused(button(labels.retry)));
        await navigate(page, () => page.keyboard.press('Enter'));
        await refresh.waitFor();
        assert.ok(await focused(status));
        assert.equal(await work(), true);
        if (javaScriptEnabled) await page.clock.fastForward(3500);
        else await enterAndNavigate(refresh);
        const retrieve = link(labels.retrieve);
        await retrieve.waitFor();
        assert.ok((await status.innerText()).includes(labels.ready));
        assert.ok(await focused(status));
        assert.ok(await fits());
        await page.keyboard.press('Tab');
        assert.ok(await focused(retrieve));
        const event = page.waitForEvent('download');
        await page.keyboard.press('Enter');
        assert.equal(JSON.parse(await readFile(await (await event).path())).entries.length, 201);
        await enterAndNavigate(link('Jardim'.repeat(30)));
        await panel.waitFor();
        await page.goBack();
        await retrieve.waitFor();
        assert.ok(await fits());
      }
    }
  });

  test('localized downloads and failed build recovery, JavaScript=' + javaScriptEnabled, async t => {
    const { page, fits, focused, link, button } = await downloadPage(t, javaScriptEnabled);
    await owner.query('UPDATE collection_grants SET level=4');
    await owner.query('UPDATE collections SET name=$1 WHERE id=$2', ['Jardim'.repeat(30), cid]);
    await owner.query("INSERT INTO alphabet_mappings VALUES($1,'é',1,$2)", [cid, eid]);
    await work();
    for (const [width, height] of [[390, 844], [768, 1024], [1440, 900]]) {
      await page.setViewportSize({ width, height });
      for (const [locale, labels] of Object.entries(downloadLabels)) {
        const url = origin + collection.replace('/en/', '/' + locale + '/');
        await owner.query(`UPDATE collections SET content_revision=content_revision+1 WHERE public_level=1;
          UPDATE exports SET attempts=2; REVOKE SELECT ON active_terms FROM health_probe`);
        try { await work(); } finally { await owner.query('GRANT SELECT ON active_terms TO health_probe'); }
        assert.equal((await page.goto(url)).status(), 200);
        assert.equal(await page.evaluate(() => document.dir), locale === 'ar' ? 'rtl' : 'ltr');
        const panel = page.getByRole('region', { name: labels.downloads });
        assert.ok((await panel.innerText()).includes(labels.previous));
        assert.equal(await panel.getByRole('link').count(), 5);
        const event = page.waitForEvent('download');
        await link(labels.manifest).press('Enter');
        const manifest = JSON.parse(await readFile(await (await event).path()));
        await page.keyboard.press('Tab');
        const toggle = page.getByText(labels.checksums, { exact: false });
        assert.ok(await focused(toggle));
        await page.keyboard.press('Enter');
        const expanded = await panel.innerText();
        for (const name of ['entries.csv', 'entries.json', 'dictionary.json', 'alphabet.json']) {
          assert.ok(expanded.includes(manifest.files[name].sha256));
        }
        assert.ok(await fits());
        await enterAndNavigate(link(labels.settings));
        const alert = page.getByRole('alert');
        assert.equal(await alert.innerText(), labels.failure);
        assert.ok(await focused(alert));
        await page.keyboard.press('Tab');
        const refresh = button(labels.refresh);
        assert.ok(await focused(refresh));
        assert.ok(await fits());
        if (width === 390) await tapAndNavigate(refresh);
        else await navigate(page, () => page.keyboard.press('Enter'));
        const status = page.getByRole('status');
        await button(labels.check).waitFor();
        assert.ok((await status.innerText()).includes(labels.queued));
        assert.ok(await focused(status));
        assert.ok(await fits());
        assert.deepEqual(await (await fetch(base + 'manifest.json')).json(), manifest);
        assert.equal(await work(), true);
        await enterAndNavigate(button(labels.check));
        await page.getByText(labels.ready, { exact: false }).waitFor();
        assert.ok((await status.innerText()).includes(labels.ready));
        // Let the build status fragment take focus before moving it to the link.
        await status.and(page.locator(':focus')).waitFor();
        await link(labels.downloads).press('Enter');
        await page.waitForURL(url + '#downloads');
        assert.ok((await panel.innerText()).includes(labels.current));
        await page.goBack();
        assert.ok((await status.innerText()).includes(labels.ready));
      }
    }
  });
}
