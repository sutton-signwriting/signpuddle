import { chromium } from 'playwright';
import { DiskMedia } from '../dist/media-storage.js';
import { publishMedia, reconcileMedia } from '../dist/media-publication.js';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { before, beforeEach, test } from 'node:test';
import express from 'express';
import { Client, Pool } from 'pg';
import { createApp } from '../dist/app.js';
import { grantWebAccess, httpsFixture, login } from '../support/login.js';
import { docker, startDatabase } from '../support/service.js';
import { sample } from '../support/media.js';

const cid = '00000000-0000-4000-8000-000000000001';
const collection = '/en/collections/' + cid;
const entry = collection + '/entries/10000000-0000-4000-8000-000000000001';
const png = sample('png');
let withdrawing, root, origin, owner, db, cookie, provider;
before(async t => {
  root = await mkdtemp(join(tmpdir(), 'entry-media-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  t.after(() => Promise.all([owner?.end(), db?.end()]));
  const { ownerUrl, webUrl } = await startDatabase(t);
  execFileSync(process.execPath, ['dist/migrate.js'], { env: { DATABASE_URL: ownerUrl } });
  owner = new Client({ connectionString: ownerUrl });
  await owner.connect();
  db = new Pool({ connectionString: webUrl });
  await grantWebAccess(owner);
  const listen = await httpsFixture(t);
  provider = await login(listen, '127.0.0.2');
  const app = express();
  origin = await listen('127.0.0.1', app);
  app.use(createApp(db, {
    SIGNPUDDLE_ORIGIN: origin, OIDC_ISSUER: provider.issuer, OIDC_SITE: 'synthetic.test',
    OIDC_CLIENT_ID: 'synthetic', OIDC_CLIENT_SECRET: 'synthetic-secret', MEDIA_ROOT: root,
  }, async () => withdrawing?.()));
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
  await owner.query('UPDATE collections SET public_level=0 WHERE legacy_sgn=42');
  await owner.query(`INSERT INTO collection_grants (collection_id, principal_id, level, grantor_id, origin)
    SELECT $1,id,5,id,'fixture' FROM principals`, [cid]);
});

const get = (path, options = {}) => fetch(origin + path, { headers: { cookie }, ...options });
async function form(path = entry) {
  const html = await (await get(path)).text();
  const value = field => new RegExp('name="' + field + '" value="([^"]*)"').exec(html)?.[1];
  return { csrf: value('csrf'), revision: value('revision') };
}
async function upload(bytes = png, name = 'flower.png', type = 'image/png', path = entry + '/media', fields) {
  const body = new FormData();
  for (const [key, value] of Object.entries(fields ?? await form())) body.set(key, value);
  body.set('file', new Blob([bytes], { type }), name);
  return get(path, { method: 'POST', redirect: 'manual', headers: { origin, cookie }, body });
}

async function link(path = entry) {
  const html = await (await get(path)).text();
  return /<(?:img|video) [^>]*src="([^"]*\/media\/[^"]+)"/.exec(html)?.[1];
}

test('a writer attaches a private image, visible only through its authorized Entry', async () => {
  const saved = await upload();
  assert.equal(saved.status, 303);
  assert.equal(saved.headers.get('location'), entry);
  const path = await link();
  assert.ok(path.startsWith(entry + '/media/'));
  const result = await get(path);
  assert.equal(result.status, 200);
  assert.equal(result.headers.get('cache-control'), 'private, no-store');
  assert.equal(result.headers.get('content-type'), 'image/png');
  assert.equal(result.headers.get('x-content-type-options'), 'nosniff');
  assert.match(result.headers.get('content-disposition'), /^inline; filename="[\w.-]+\.png"$/);
  assert.deepEqual(Buffer.from(await result.arrayBuffer()), png);
  assert.equal((await fetch(origin + path)).status, 404);
  assert.equal((await get(path.replace(cid, cid.slice(0, -1) + '2'))).status, 404);
  await owner.query('DELETE FROM collection_grants');
  assert.equal((await get(path)).status, 404);
});

test('private video supports HEAD and single byte ranges without disclosing size on denial', async () => {
  const bytes = sample('mp4');
  assert.equal((await upload(bytes, 'movie.mp4', 'video/mp4')).status, 303);
  const path = await link();
  const head = await get(path, { method: 'HEAD' });
  assert.equal(head.headers.get('content-length'), String(bytes.length));
  assert.equal(head.headers.get('accept-ranges'), 'bytes');
  assert.equal(head.headers.get('content-type'), 'video/mp4');
  assert.equal(await head.text(), '');
  for (const [range, start, end] of [['2-9', 2, 9], ['-4', bytes.length-4, bytes.length-1],
    ['4-', 4, bytes.length-1], ['1-999999', 1, bytes.length-1]]) {
    const res = await get(path, { headers: { cookie, range: 'bytes=' + range } });
    assert.equal(res.status, 206);
    assert.equal(res.headers.get('content-range'), 'bytes ' + start + '-' + end + '/' + bytes.length);
    assert.equal(res.headers.get('content-length'), String(end-start+1));
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), bytes.subarray(start, end+1));
  }
  for (const range of ['-0', '5-3', bytes.length + '-', '0-1,4-5', 'x', '-']) {
    const res = await get(path, { headers: { cookie, range: 'bytes=' + range } });
    assert.equal(res.status, 416);
    assert.equal(res.headers.get('content-range'), 'bytes */' + bytes.length);
  }
  await owner.query('DELETE FROM collection_grants');
  for (const method of ['GET', 'HEAD']) {
    const res = await get(path, { method, headers: { cookie, range: 'bytes=0-1' } });
    assert.equal(res.status, 404);
    assert.equal(res.headers.get('content-range'), null);
    assert.equal(res.headers.get('accept-ranges'), null);
    assert.equal(res.headers.get('content-disposition'), null);
  }
});

async function proxy(t) {
  const conf = join(root, 'server.conf');
  await mkdir(join(root, 'public'), { recursive: true });
  await writeFile(conf, 'server { listen 8080; include /etc/nginx/media.conf; }');
  const id = await docker('run', '-d', '-p', '127.0.0.1::8080',
    '-v', conf + ':/etc/nginx/conf.d/default.conf:ro',
    '-v', join(process.cwd(), 'deploy/nginx/media.conf') + ':/etc/nginx/media.conf:ro',
    '-v', join(root, 'public') + ':/var/lib/signpuddle/media/public:ro', 'nginx:1.28-alpine');
  t.after(() => docker('rm', '-f', id));
  await docker('exec', id, 'nginx', '-t');
  return 'http://' + await docker('port', id, '8080/tcp');
}

async function post(path, fields) {
  return get(path, { method: 'POST', redirect: 'manual', headers: { origin, cookie },
    body: new URLSearchParams({ ...await form(path), ...fields }) });
}
const policy = public_level => post(collection + '/admin', {
  action: 'policy', public_level, registered_level: 0, country: 'BR', region: 'BR-SP',
});

test('nginx sees ready public bytes only, and old links stay withdrawn across visibility changes', async t => {
  await owner.query('UPDATE collections SET public_level=1 WHERE legacy_sgn=42');
  assert.equal((await upload()).status, 303);
  const path = await link();
  assert.match(path, /^\/media\//);
  const nginx = await proxy(t);
  const published = await fetch(nginx + path);
  assert.equal(published.status, 200);
  assert.equal(published.headers.get('content-type'), 'image/png');
  assert.match(published.headers.get('cache-control'), /no-store/);
  assert.equal(published.headers.get('x-content-type-options'), 'nosniff');
  assert.deepEqual(Buffer.from(await published.arrayBuffer()), png);
  assert.equal((await get(path)).status, 404);
  assert.equal((await fetch(nginx + '/media/' + cid + '/')).status, 404);
  assert.equal((await policy(0)).headers.get('location'), collection);
  assert.equal((await fetch(nginx + path)).status, 404);
  const restricted = await link();
  assert.equal((await get(restricted)).status, 200);
  assert.equal((await fetch(nginx + restricted)).status, 404);
  assert.equal((await policy(1)).status, 303);
  const next = await link();
  assert.notEqual(next, path);
  assert.equal((await fetch(nginx + next)).status, 200);
  assert.equal((await fetch(nginx + path)).status, 404);
  assert.equal((await get(restricted)).status, 404);
  assert.equal((await post(collection + '/admin', { action: 'archive' })).status, 303);
  assert.equal((await fetch(nginx + next)).status, 404);
});

test('replacement, attachment removal and Entry deletion withdraw obsolete public URLs', async t => {
  await owner.query('UPDATE collections SET public_level=1 WHERE legacy_sgn=42');
  const nginx = await proxy(t);
  assert.equal((await upload()).status, 303);
  const first = await link();
  const action = (url, verb) => entry + '/media/' + url.split('/').at(-1).split('.')[0] + '/' + verb;
  const replace = action(first, 'replace');
  const gif = sample('gif');
  assert.equal((await upload(gif, 'second.gif', 'image/gif', replace)).status, 303);
  const second = await link();
  assert.equal((await fetch(nginx + first)).status, 404);
  assert.deepEqual(Buffer.from(await (await fetch(nginx + second)).arrayBuffer()), gif);
  const fields = await form();
  const remove = action(second, 'delete');
  assert.equal((await post(remove, { ...fields, confirm: 'yes' })).status, 303);
  assert.equal((await fetch(nginx + second)).status, 404);
  assert.equal(await link(), undefined);
  assert.equal((await upload()).status, 303);
  const third = await link();
  assert.equal((await fetch(nginx + third)).status, 200);
  assert.equal((await post(entry + '/delete', { action: 'delete', confirm: 'yes' })).status, 303);
  assert.equal((await fetch(nginx + third)).status, 404);
  assert.equal((await get(entry)).status, 404);
});

test('add permits the creator’s first attachment only, with current CSRF and Entry revision', async () => {
  const initial = await form();
  await owner.query('UPDATE collection_grants SET level=2');
  const submit = fields => upload(png, 'sample.png', 'image/png', entry + '/media', fields);
  assert.equal((await submit(initial)).status, 403);
  await owner.query('UPDATE entries SET created_by=(SELECT id FROM principals)');
  assert.equal((await submit({ ...initial, csrf: 'bad' })).status, 403);
  assert.equal((await submit({ ...initial, revision: '2' })).status, 409);
  assert.equal((await upload(png, 'sample.jpg', 'image/jpeg')).status, 422);
  assert.equal((await submit(initial)).status, 303);
  assert.equal((await submit(initial)).status, 403);
  await owner.query('UPDATE collection_grants SET level=3');
  assert.equal((await submit(initial)).status, 409);
});

test('completion rechecks Collection and Site Grants after staging', async t => {
  await owner.query('UPDATE collections SET require_site_grant=true');
  assert.equal((await upload()).status, 403);
  provider.response.profile = { site_grants: [{ role: 'edit', scope: 'global', site: '*' }] };
  provider.response.onUserInfo = () => owner.query('DELETE FROM collection_grants');
  t.after(() => { delete provider.response.onUserInfo; delete provider.response.profile; });
  assert.equal((await upload()).status, 404);
  await owner.query('UPDATE collections SET public_level=1 WHERE legacy_sgn=42');
  assert.equal(await link(), undefined);
});

test('reconciliation restores missing projections and clears abandoned stages, orphan objects and stale public paths', async () => {
  await owner.query('UPDATE collections SET public_level=1 WHERE legacy_sgn=42');
  await owner.query('REVOKE INSERT ON audit_events FROM health_probe');
  try { assert.equal((await upload()).status, 503); }
  finally { await owner.query('GRANT INSERT ON audit_events TO health_probe'); }
  assert.equal(await link(), undefined);
  assert.equal((await upload()).status, 303);
  const path = (await link()).replace('/media/', 'public/');
  const stale = join(root, 'public', cid, randomUUID(), randomUUID() + '.png');
  await mkdir(join(stale, '..'), { recursive: true });
  await writeFile(stale, png);
  await rm(join(root, path));
  const abandoned = join(root, 'stage', randomUUID());
  const active = join(root, 'stage', randomUUID());
  await writeFile(abandoned, png);
  await writeFile(active, png);
  await utimes(abandoned, 0, 0);
  await reconcileMedia(db, new DiskMedia(root));
  await assert.rejects(readFile(stale), { code: 'ENOENT' });
  await assert.rejects(readFile(abandoned), { code: 'ENOENT' });
  assert.deepEqual(await readFile(active), png);
  assert.deepEqual(await readFile(join(root, path)), png);
  assert.equal((await readdir(join(root, 'objects', cid))).length, 1);
});

test('a failed withdrawal aborts restriction, and a waiting publisher cannot reopen a hidden Collection', async t => {
  await owner.query('UPDATE collections SET public_level=1 WHERE legacy_sgn=42');
  assert.equal((await upload()).status, 303);
  const nginx = await proxy(t);
  const path = await link();
  t.after(() => { withdrawing = undefined; });
  withdrawing = () => { throw Error('withdrawal failed'); };
  assert.equal((await policy(0)).status, 503);
  assert.equal((await fetch(origin + entry)).status, 200);
  const store = new DiskMedia(root);
  await reconcileMedia(db, store);
  assert.equal((await fetch(nginx + path)).status, 200);
  let worker;
  withdrawing = async () => {
    assert.equal((await fetch(nginx + path)).status, 404);
    worker = publishMedia(db, store, cid);
    await new Promise(resolve => setTimeout(resolve, 40));
    assert.equal((await fetch(nginx + path)).status, 404);
  };
  assert.equal((await policy(0)).headers.get('location'), collection);
  assert.ok(worker);
  await worker;
  assert.equal((await fetch(nginx + path)).status, 404);
});

test('a writer can attach, view, replace and remove an image without JavaScript', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ javaScriptEnabled: false, ignoreHTTPSErrors: true });
  await page.context().addCookies([{ name: '__Host-signpuddle', value: cookie.split('=')[1], url: origin + '/', secure: true }]);
  await page.goto(origin + entry);
  page.setDefaultTimeout(4000);
  const submit = async (button, name) => {
    const action = page.getByRole('button', { name: button });
    await action.locator('..').locator('input[type=file]').setInputFiles({ name, mimeType: 'image/png', buffer: png });
    await action.click();
    assert.equal(await page.locator('figure img').getAttribute('alt'), name);
    assert.equal(await page.locator('figure img').evaluate(img => img.naturalWidth), 16);
  };
  await submit('Attach file', 'test.png');
  await submit('Replace file', 'second.png');
  await page.getByLabel('Confirm removal').check();
  await page.getByRole('button', { name: 'Remove attachment' }).click();
  assert.equal(page.url(), origin + entry);
  assert.equal(await page.locator('figure').count(), 0);
});

test('a missing disk mount cannot silently approve a restriction or clean another instance', async t => {
  await owner.query('UPDATE collections SET public_level=1 WHERE legacy_sgn=42');
  assert.equal((await upload()).status, 303);
  const { rename } = await import('node:fs/promises');
  const mounted = root + '-detached';
  await rename(root, mounted);
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
    await rename(mounted, root);
  });
  await mkdir(root);
  await assert.rejects(reconcileMedia(db, new DiskMedia(root)));
  assert.equal((await policy(0)).status, 503);
  assert.equal((await fetch(origin + entry)).status, 200);
});
