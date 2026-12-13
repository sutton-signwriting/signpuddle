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
import { grantWebAccess, httpsFixture, login } from '../support/login.js';
import { docker, startDatabase } from '../support/service.js';

const cid = '00000000-0000-4000-8000-000000000001';
const eid = '10000000-0000-4000-8000-000000000001';
const sign = 'AS10011L520x520S10000490x490';
const collection = '/en/collections/' + cid;
let origin, cookie, issuer;
const get = (path, options = {}) => fetch(origin + path, { headers: { cookie }, ...options });

async function post(path, fields) {
  const html = await (await get(path)).text();
  const value = field => new RegExp('name="' + field + '" value="([^"]*)"').exec(html)?.[1];
  return get(path, { method: 'POST', redirect: 'manual', headers: { cookie, origin },
    body: new URLSearchParams({ csrf: value('csrf'), revision: value('revision'), ...fields }) });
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
  db.on("error", () => {});
  owner.on("error", () => {});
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
  ({ issuer } = await login(listen, '127.0.0.2'));
  const app = express();
  origin = await listen('127.0.0.1', app);
  app.use(createApp(db, {
    SIGNPUDDLE_ORIGIN: origin, OIDC_ISSUER: issuer, OIDC_SITE: 'synthetic.test',
    OIDC_CLIENT_ID: 'synthetic', OIDC_CLIENT_SECRET: 'synthetic-secret', MEDIA_ROOT: root,
  }));
  const start = await fetch(origin + '/auth/sign-in', { redirect: 'manual' });
  const redirect = await fetch(start.headers.get('location'), { redirect: 'manual' });
  const end = await fetch(redirect.headers.get('location'), {
    redirect: 'manual', headers: { cookie: start.headers.get('set-cookie').split(';')[0] },
  });
  cookie = end.headers.getSetCookie().find(item => item.startsWith('__Host-signpuddle=')).split(';')[0];
});
beforeEach(async () => {
  await owner.query('TRUNCATE collections CASCADE');
  await owner.query('UPDATE partner_sessions SET recent_auth_time=now()');
  await owner.query(await readFile('db/demo.sql', 'utf8'));
  await owner.query(`INSERT INTO collection_grants (collection_id, principal_id, level, grantor_id, origin)
    SELECT $1,id,5,id,'fixture' FROM principals WHERE issuer=$2`, [cid, issuer]);
  await owner.query('UPDATE collections SET published=false WHERE legacy_sgn=43');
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

test('failed builds keep the previous files and a manager can refresh them', async () => {
  await work();
  const previous = await (await fetch(base + 'manifest.json')).json();
  await owner.query('REVOKE SELECT ON active_terms FROM health_probe');
  await owner.query('UPDATE collections SET content_revision=2');
  try { await work(); } finally { await owner.query('GRANT SELECT ON active_terms TO health_probe'); }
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

test('a worker waiting to switch cannot publish a superseded snapshot', async () => {
  await work();
  await owner.query('UPDATE collections SET content_revision=2');
  const client = await owner.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT FROM collections WHERE id=$1 FOR UPDATE', [cid]);
    const stale = work();
    for (let i = 0; ; i++) {
      const waiting = await client.query(`SELECT FROM pg_stat_activity
        WHERE usename='health_probe' AND wait_event_type='Lock' AND query LIKE '%FOR UPDATE%'`);
      if (waiting.rowCount) break;
      assert.ok(i < 200, 'worker reached publication');
      await client.query('SELECT pg_stat_clear_snapshot(), pg_sleep(0.01)');
    }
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

test('slow private exports require a protected request and recheck policy, access and expiry', async () => {
  assert.equal((await policy(0)).status, 303);
  await owner.query('INSERT INTO entries(collection_id, sign) SELECT $1,$2 FROM generate_series(1,200)', [cid, sign]);
  const path = collection + '/exports/entries.json';
  const prepare = async () => {
    const accepted = await post(path, {});
    assert.equal(accepted.status, 202);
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
  assert.equal((await fetch(origin + link)).status, 404);
  assert.equal((await get(link.replace('.json', '.csv'))).status, 404);
  assert.equal((await fetch(base + 'entries.json')).status, 404);
  await owner.query('UPDATE collections SET policy_revision=policy_revision+1');
  assert.equal((await get(link)).status, 404);
  const next = await prepare();
  await owner.query("UPDATE exports SET expires_at=now()-interval '1 second'");
  assert.equal((await get(next)).status, 404);
  const last = await prepare();
  await owner.query('DELETE FROM collection_grants');
  assert.equal((await get(last, { method: 'HEAD' })).status, 404);
  assert.equal((await get(last)).status, 404);
});

test('Collection downloads and SignMaker load the same public files without exposing generation URLs', async t => {
  await work();
  const generation = await readlink(join(root, 'exports/live', cid));
  const old = new URL('/exports/' + generation.slice(3) + '/entries.json', base);
  assert.equal((await fetch(old)).status, 404);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ ignoreHTTPSErrors: true });
  page.setDefaultTimeout(4000);
  await page.route('**/exports/**', async route => {
    const file = new URL(route.request().url()).pathname;
    const result = await fetch(new URL(file, base));
    await route.fulfill({ body: Buffer.from(await result.arrayBuffer()), contentType: result.headers.get('content-type') });
  });
  await page.goto(origin + collection);
  assert.equal(await page.getByRole('link', { name: 'CSV' }).getAttribute('href'), '/exports/' + cid + '/entries.csv');
  await page.getByRole('link', { name: 'SignMaker', exact: true }).click();
  await page.getByRole('button', { name: 'Dictionary' }).click();
  await page.locator('#signmaker-feeds select').first().selectOption('flower');
  await page.locator('#signmaker-feeds [data-use]').click();
  assert.equal(await page.locator('textarea[name=value]').inputValue(), sign);
  assert.equal((await post(collection + '/admin', { action: 'archive' })).status, 303);
  assert.equal((await fetch(old)).status, 404);
  assert.equal((await fetch(base + 'entries.json')).status, 404);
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
  assert.equal(await work(), true);
  assert.equal((await fetch(base + 'entries.json')).status, 200);
  await owner.query('UPDATE collections SET public_level=0');
  await reconcileExports(db, root);
  assert.equal((await fetch(base + 'entries.json')).status, 404);
});
