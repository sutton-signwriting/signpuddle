import { chromium } from 'playwright';
import { exportWorker } from '../dist/export-worker.js';
import { DiskMedia } from '../dist/media-storage.js';
import { publishMedia, reconcileMedia } from '../dist/media-publication.js';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { text } from 'node:stream/consumers';
import { join } from 'node:path';
import { before, beforeEach, test } from 'node:test';
import express from 'express';
import { Client, Pool } from 'pg';
import { createApp } from '../dist/app.js';
import { submitWithReview, grantWebAccess, httpsFixture, login } from '../support/login.js';
import { enterAndNavigate, navigate } from '../support/navigation.js';
import { docker, startDatabase } from '../support/service.js';
import { decodedWidth, revisionForm, sample } from '../support/media.js';

const cid = '00000000-0000-4000-8000-000000000001';
const collection = '/en/collections/' + cid;
const entry = collection + '/entries/10000000-0000-4000-8000-000000000001';
const png = sample('png');
let listen, databaseUrl, withdrawing, root, origin, owner, db, cookie, provider;
before(async t => {
  root = await mkdtemp(join(tmpdir(), 'entry-media-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  t.after(() => Promise.all([owner?.end(), db?.end()]));
  const { ownerUrl, webUrl } = await startDatabase(t);
  execFileSync(process.execPath, ['dist/migrate.js'], { env: { DATABASE_URL: ownerUrl } });
  owner = new Client({ connectionString: ownerUrl });
  await owner.connect();
  databaseUrl = webUrl;
  db = new Pool({ connectionString: webUrl });
  await grantWebAccess(owner);
  listen = await httpsFixture(t);
  provider = await login(listen, '127.0.0.2');
  const app = express();
  origin = await listen('127.0.0.1', app);
  app.use(createApp(db, {
    SIGNPUDDLE_ORIGIN: origin, OIDC_ISSUER: provider.issuer, OIDC_SITE: 'synthetic.test',
    OIDC_CLIENT_ID: 'synthetic', OIDC_CLIENT_SECRET: 'synthetic-secret', MEDIA_ROOT: root,
  }, async () => withdrawing?.()));
  cookie = await signIn(origin);
});

async function signIn(host) {
  const start = await fetch(host + '/auth/sign-in', { redirect: 'manual' });
  const redirect = await fetch(start.headers.get('location'), { redirect: 'manual' });
  const end = await fetch(redirect.headers.get('location'), {
    redirect: 'manual', headers: { cookie: start.headers.get('set-cookie').split(';')[0] },
  });
  return end.headers.getSetCookie().find(item => item.startsWith('__Host-signpuddle=')).split(';')[0];
}

beforeEach(async () => {
  await owner.query('TRUNCATE collections CASCADE');
  await owner.query('UPDATE partner_sessions SET recent_auth_time=now()');
  await owner.query(await readFile('db/demo.sql', 'utf8'));
  await owner.query('UPDATE collections SET public_level=0 WHERE legacy_sgn=42');
  await owner.query(`INSERT INTO collection_grants (collection_id, principal_id, level, grantor_id, origin)
    SELECT $1,id,5,id,'fixture' FROM principals WHERE issuer=$2`, [cid, provider.issuer]);
});

const get = (path, options = {}) => fetch(origin + path, { headers: { cookie }, ...options });
async function form(path = entry) {
  const html = await (await get(path)).text();
  return revisionForm(html);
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
  const other = cid.slice(0, -1) + '2';
  await owner.query('UPDATE collections SET registered_level=3 WHERE id=$1', [other]);
  const forged = path.replace(cid, other);
  assert.equal((await upload(png, 'another.png', 'image/png', forged + '/replace')).status, 404);
  assert.equal((await post(forged + '/delete', { ...await form(), confirm: 'yes' })).status, 404);
  assert.equal((await get(path)).status, 200);
  assert.equal((await get(path.replace(cid, cid.slice(0, -1) + '2'))).status, 404);
  await owner.query('DELETE FROM collection_grants');
  assert.equal((await get(path)).status, 404);
});

test('private video supports HEAD and single byte ranges without disclosing size on denial', async () => {
  const bytes = sample('mp4');
  assert.equal((await upload(bytes, 'movie.mp4', 'video/mp4')).status, 303);
  const path = await link();
  assert.match(await (await get(entry)).text(), /<video[^>]*controls[^>]*aria-label="movie.mp4"/);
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
  await mkdir(join(root, 'exports'), { recursive: true });
  await writeFile(conf, 'server { listen 8080; include /etc/nginx/media.conf; include /etc/nginx/exports.conf; }');
  const id = await docker('run', '-d', '-p', '127.0.0.1::8080',
    '-v', conf + ':/etc/nginx/conf.d/default.conf:ro',
    '-v', join(process.cwd(), 'deploy/nginx/media.conf') + ':/etc/nginx/media.conf:ro',
    '-v', join(process.cwd(), 'deploy/nginx/exports.conf') + ':/etc/nginx/exports.conf:ro',
    '-v', join(root, 'exports') + ':/var/lib/signpuddle/exports:ro',
    '-v', join(root, 'public') + ':/var/lib/signpuddle/media/public:ro', 'nginx:1.28-alpine');
  t.after(() => docker('rm', '-f', id));
  await docker('exec', id, 'nginx', '-t');
  return 'http://' + await docker('port', id, '8080/tcp');
}

async function post(path, fields) {
  return submitWithReview(get, origin, cookie, path, { ...await form(path), ...fields });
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
  assert.equal((await post(remove, fields)).status, 403);
  assert.equal((await post(remove, { ...fields, revision: '2', confirm: 'yes' })).status, 409);
  assert.equal((await fetch(nginx + second)).status, 200);
  assert.equal((await post(remove, { ...fields, confirm: 'yes' })).status, 303);
  assert.equal((await fetch(nginx + second)).status, 404);
  assert.equal(await link(), undefined);
  const split = await (await fetch(origin + entry)).text();
  assert.deepEqual(split.match(/Revision [0-9]+/g), ['Revision 4', 'Revision 3', 'Revision 2']);
  assert.equal(split.match(/Unknown editor[\s\S]*?Attachments/g)?.length, 3);
  assert.doesNotMatch(split, /second.gif|flower.png|media-replace|media-attach|media-delete/);
  assert.equal((await upload()).status, 303);
  const third = await link();
  assert.equal((await fetch(nginx + third)).status, 200);
  assert.equal((await post(entry + '/delete', { action: 'delete', confirm: 'yes' })).status, 303);
  assert.equal((await fetch(nginx + third)).status, 404);
  const deleted = await get(entry);
  assert.equal(deleted.status, 404);
  assert.doesNotMatch(await deleted.text(), /Revision history|Demo author/);
  assert.deepEqual((await owner.query('SELECT revision FROM entry_revisions ORDER BY revision')).rows.map(r => r.revision),
    [2, 3, 4, 5, 6]);
});

test('add permits the creator’s first attachment only, with current CSRF and Entry revision', async () => {
  const initial = await form();
  await owner.query(`UPDATE entries SET owner_id=(SELECT principal_id FROM collection_grants);
    UPDATE collection_grants SET level=1`);
  const submit = fields => upload(png, 'sample.png', 'image/png', entry + '/media', fields);
  assert.equal((await submit(initial)).status, 403);
  assert.equal((await owner.query('SELECT FROM media')).rowCount, 0);
  await owner.query('UPDATE collection_grants SET level=2');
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

test('an Entry that already has media at revision one requires Edit even for its creator', async () => {
  assert.equal((await upload()).status, 303);
  const original = await link();
  const fields = { ...await form(), revision: '1' };
  await owner.query(`UPDATE entries SET revision=1, created_by=(SELECT principal_id FROM collection_grants);
    UPDATE collection_grants SET level=2`);
  assert.doesNotMatch(await (await get(entry)).text(), /Attach file/);
  assert.equal((await upload(png, 'more.png', 'image/png', entry + '/media', fields)).status, 403);
  assert.equal((await upload(png, 'more.png', 'image/png', original + '/replace', fields)).status, 403);
  assert.equal((await post(original + '/delete', { ...fields, confirm: 'yes' })).status, 403);
  assert.deepEqual(Buffer.from(await (await get(original)).arrayBuffer()), png);
  assert.deepEqual((await owner.query('SELECT revision FROM entries')).rows, [{ revision: 1 }]);

  await owner.query("UPDATE media SET state='damaged'");
  assert.doesNotMatch(await (await get(entry)).text(), /Attach file|flower\.png/);
  assert.equal((await get(original)).status, 404);
  assert.equal((await upload(png, 'more.png', 'image/png', entry + '/media', fields)).status, 403);
  assert.deepEqual((await owner.query('SELECT state FROM media')).rows, [{ state: 'damaged' }]);
  assert.deepEqual((await owner.query('SELECT revision FROM entries')).rows, [{ revision: 1 }]);
});

test('completion rechecks Collection and Site Grants after staging', async t => {
  await owner.query('UPDATE collections SET require_site_grant=true');
  assert.equal((await upload()).status, 403);
  provider.response.profile = { site_grants: [{ role: 'edit', scope: 'global', site: '*' }] };
  let checks = 0;
  provider.response.onUserInfo = () => ++checks === 2 && owner.query('DELETE FROM collection_grants');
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
  assert.equal((await owner.query('SELECT FROM entry_revisions')).rowCount, 0);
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

test('an interrupted restriction restores the same nginx media and export before retry', async t => {
  const { media, download, csv } = await publishedAttachment(t);
  t.after(() => { withdrawing = undefined; });
  let attempts = 0;
  withdrawing = async () => {
    assert.equal((await fetch(media)).status, 404);
    assert.equal((await fetch(download)).status, 404);
    assert.equal((await fetch(origin + entry)).status, 200);
    if (++attempts === 1) throw Error('interrupted');
  };
  assert.equal((await policy(0)).status, 503);
  assert.equal(attempts, 1);
  assert.deepEqual(Buffer.from(await (await fetch(media)).arrayBuffer()), png);
  assert.equal(await (await fetch(download)).text(), csv);
  assert.equal((await owner.query("SELECT FROM audit_events WHERE action='policy'")).rowCount, 0);
  assert.equal((await policy(0)).status, 303);
  assert.equal(attempts, 2);
  for (const url of [media, download, origin + entry]) assert.equal((await fetch(url)).status, 404);
  assert.equal((await get(entry)).status, 200);
  assert.deepEqual(await readdir(join(root, 'export-withdrawn', cid)), []);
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

for (const javaScriptEnabled of [false, true]) test('localized attachment recovery and removal with JavaScript ' + javaScriptEnabled, async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ javaScriptEnabled, ignoreHTTPSErrors: true, hasTouch: true });
  await page.context().addCookies([{ name: '__Host-signpuddle', value: cookie.split('=')[1], url: origin + '/', secure: true }]);
  page.setDefaultTimeout(4000);
  const button = name => page.getByRole('button', { name, exact: true });
  const focused = locator => locator.and(page.locator(':focus')).waitFor();
  const fits = async () => assert.ok(await page.evaluate(async () => {
    await document.fonts.ready;
    return document.documentElement.scrollWidth <= innerWidth;
  }), page.url());
  const success = async text => {
    await focused(page.getByRole('status').filter({ hasText: text }));
    await fits();
  };
  const name = 'Flor'.repeat(38) + '.png';
  for (const labels of [
    {
      locale: 'en', initial: 'New attachment', replacement: 'Replacement file',
      attach: 'Attach file', replace: 'Replace file', confirm: 'Confirm removal', remove: 'Remove attachment',
      invalid: 'The file is invalid', kept: 'The original attachment is unchanged.',
      added: 'Attachment added.', changed: 'Attachment replaced.', removed: 'Attachment removed.',
    },
    {
      locale: 'pt-BR', initial: 'Novo anexo', replacement: 'Arquivo de substituição',
      attach: 'Anexar arquivo', replace: 'Substituir arquivo', confirm: 'Confirmar remoção', remove: 'Remover anexo',
      invalid: 'O arquivo é inválido', kept: 'O anexo original não foi alterado.',
      added: 'Anexo adicionado.', changed: 'Anexo substituído.', removed: 'Anexo removido.',
    },
    {
      locale: 'ar', initial: 'مرفق جديد', replacement: 'الملف البديل',
      attach: 'إرفاق ملف', replace: 'استبدال الملف', confirm: 'تأكيد الحذف', remove: 'حذف المرفق',
      invalid: 'الملف غير صالح', kept: 'لم يتغيّر المرفق الأصلي.',
      added: 'تم إرفاق الملف.', changed: 'تم استبدال المرفق.', removed: 'تم حذف المرفق.',
    },
  ]) {
    const { locale, initial, replacement, attach, replace, confirm, remove, invalid, kept, added, changed, removed } = labels;
    const path = entry.replace('/en/', '/' + locale + '/');
    const url = origin + path;
    const submit = async (label, action, filename, buffer) => {
      const input = page.getByLabel(label);
      await input.setInputFiles({ name: filename, mimeType: 'image/png', buffer });
      await input.focus();
      await page.keyboard.press('Tab');
      await focused(button(action));
      await navigate(page, () => page.keyboard.press('Enter'));
    };
    for (const [width, height] of [[390, 844], [768, 1024], [1440, 900]]) {
      await page.setViewportSize({ width, height });
      await page.goto(url);
      assert.equal(await page.evaluate(() => document.dir), locale === 'ar' ? 'rtl' : 'ltr');
      await submit(initial, attach, 'broken.png', Buffer.of(1));
      const error = page.getByRole('heading', { name: invalid });
      await focused(error);
      await fits();
      if (width === 390) {
        await page.goBack();
        assert.equal(page.url(), url);
      }
      await submit(initial, attach, name, png);
      await success(added);
      const image = page.getByRole('img', { name, exact: true });
      assert.equal(await decodedWidth(image), 16);
      const original = await page.getByRole('link', { name, exact: true }).getAttribute('href');
      assert.equal(original, await link(path));
      await submit(replacement, replace, 'broken.png', png.subarray(0, 18));
      await focused(error);
      assert.ok(await page.getByText(kept).isVisible());
      assert.deepEqual(Buffer.from(await (await get(original)).arrayBuffer()), png);
      await page.keyboard.press('Tab');
      await focused(page.getByLabel(replacement));
      await fits();
      await submit(replacement, replace, 'second.png', png);
      await success(changed);
      assert.equal((await get(original)).status, 404);
      assert.equal(await decodedWidth(page.getByRole('img', { name: 'second.png' })), 16);
      const check = page.getByRole('checkbox', { name: confirm });
      await button(remove).tap();
      await focused(check);
      assert.ok((await check.boundingBox()).height >= 20);
      assert.ok(await link(path));
      await check.press('Space');
      await enterAndNavigate(button(remove));
      await success(removed);
      assert.equal(page.url(), url);
      assert.equal(await link(path), undefined);
      await page.reload();
      assert.equal(await page.getByText(removed, { exact: true }).count(), 0);
    }
  }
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

test('mixed-case UUIDs use the same storage paths for upload and withdrawal', async t => {
  const id = randomUUID();
  const eid = randomUUID();
  await owner.query(`INSERT INTO collections(id, name, kind, icon, language, country, public_level, registered_level, published)
    VALUES($1,'Flowers','dictionary','📘','ASL','US',1,3,true)`, [id]);
  await owner.query("INSERT INTO entries(id,collection_id,sign) VALUES($1,$2,'L520x520S10000490x490')", [eid,id]);
  const path = '/en/collections/' + id + '/entries/' + eid;
  const alternate = path.replace(id, id.toUpperCase());
  assert.equal((await upload(png, 'img.png', 'image/png', alternate + '/media', await form(path))).status, 303);
  const url = await link(path);
  const nginx = await proxy(t);
  assert.equal((await fetch(nginx + url)).status, 200);
  const mid = url.split('/').at(-1).split('.')[0];
  const remove = alternate + '/media/' + mid + '/delete';
  assert.equal((await post(remove, { ...await form(path), confirm: 'yes' })).status, 303);
  assert.equal((await fetch(nginx + url)).status, 404);
});

test('a checksum failure keeps damaged media unavailable until a verified restore', async t => {
  await owner.query('UPDATE collections SET public_level=1 WHERE legacy_sgn=42');
  assert.equal((await upload()).status, 303);
  const url = await link();
  const nginx = await proxy(t);
  const store = new DiskMedia(root);
  await reconcileMedia(db, store);
  const objects = join(root, 'objects', cid);
  const original = join(objects, (await readdir(objects))[0]);
  await writeFile(original, Buffer.alloc(png.length));
  await assert.rejects(reconcileMedia(db, store));
  await publishMedia(db, store, cid);
  assert.equal((await fetch(nginx + url)).status, 404);
  assert.equal(await link(), undefined);
  await writeFile(original, png);
  await reconcileMedia(db, store);
  assert.equal((await fetch(nginx + await link())).status, 200);
});

test('a rejected replacement offers the same revision for retry and leaves the original available', async () => {
  assert.equal((await upload()).status, 303);
  const path = await link();
  const replace = path + '/replace';
  const staged = await readdir(join(root, 'stage'));
  let retry;
  for (const [bytes, status, message] of [
    [png.subarray(0, 30), 422, 'The file is invalid'],
    [Buffer.alloc(10_000_001), 413, 'The file is too large'],
  ]) {
    const rejected = await upload(bytes, 'attempt.png', 'image/png', replace);
    assert.equal(rejected.status, status);
    assert.equal(rejected.headers.get('cache-control'), 'private, no-store');
    const html = await rejected.text();
    assert.ok(html.includes(message));
    assert.match(html, /PNG.*GIF.*JPEG.*10 MB.*MP4.*50 MB/);
    assert.ok(html.includes('action="' + replace + '"'));
    retry = revisionForm(html);
    assert.deepEqual(retry, await form());
    assert.deepEqual(Buffer.from(await (await get(path)).arrayBuffer()), png);
    assert.deepEqual(await readdir(join(root, 'stage')), staged);
  }
  assert.equal((await upload()).status, 303);
  assert.equal((await upload(png, 'again.png', 'image/png', replace, retry)).status, 409);
  assert.deepEqual(Buffer.from(await (await get(path)).arrayBuffer()), png);
});

test('the multipart form reports oversized images as 413', async () => {
  const res = await upload(Buffer.alloc(10_000_001));
  assert.equal(res.status, 413);
  assert.match(res.headers.get('content-security-policy'), /default-src 'self'/);
  assert.equal(await link(), undefined);
});

test('initial media uses the add Site Grant even when the creator has local edit access', async t => {
  await owner.query('UPDATE collections SET require_site_grant=true');
  await owner.query('UPDATE entries SET created_by=(SELECT id FROM principals)');
  provider.response.profile = { site_grants: [{ role: 'add', scope: 'global', site: '*' }] };
  t.after(() => { delete provider.response.profile; });
  assert.equal((await upload()).status, 303);
  assert.equal((await upload(Buffer.alloc(0))).status, 403);
});

test('loss of a publisher database connection cannot resurrect withdrawn nginx bytes', async t => {
  await owner.query('UPDATE collections SET public_level=1 WHERE legacy_sgn=42');
  assert.equal((await upload()).status, 303);
  const url = await link();
  const nginx = await proxy(t);
  const pool = new Pool({ connectionString: databaseUrl, application_name: 'synthetic-media-worker' });
  t.after(() => pool.end());
  let resume, arrived;
  const blocked = new Promise(resolve => { arrived = resolve; });
  const pending = new Promise(resolve => { resume = resolve; });
  class DelayedDisk extends DiskMedia {
    async publish(cid, file) {
      arrived();
      await pending;
      await super.publish(cid, file);
    }
  }
  const job = assert.rejects(publishMedia(pool, new DelayedDisk(root), cid));
  await blocked;
  await owner.query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name='synthetic-media-worker'");
  const restricting = policy(0);
  await Promise.race([restricting, new Promise(resolve => setTimeout(resolve, 300))]);
  resume();
  await job;
  assert.equal((await restricting).headers.get('location'), collection);
  assert.equal((await fetch(nginx + url)).status, 404);
});

test('an identical subject from another issuer cannot access an attachment', async () => {
  assert.equal((await upload()).status, 303);
  const path = await link();
  const alternate = await login(listen, '127.0.0.3');
  const app = express();
  const partner = await listen('127.0.0.1', app);
  app.use(createApp(db, {
    SIGNPUDDLE_ORIGIN: partner, OIDC_ISSUER: alternate.issuer, OIDC_SITE: 'synthetic.test',
    OIDC_CLIENT_ID: 'synthetic', OIDC_CLIENT_SECRET: 'synthetic-secret', MEDIA_ROOT: root,
  }));
  const handle = await signIn(partner);
  const headers = { cookie: handle };
  const session = await fetch(partner + '/auth/session', { headers });
  assert.equal(session.status, 200);
  assert.equal((await fetch(partner + path, { headers })).status, 404);
  const csrf = /name="csrf" value="([^"]+)"/.exec(await session.text())[1];
  const result = await fetch(partner + path + '/delete', {
    method: 'POST', headers: { ...headers, origin: partner }, body: new URLSearchParams({ csrf, confirm: 'yes', revision: 2 }),
  });
  assert.equal(result.status, 404);
  assert.equal((await get(path)).status, 200);
});

test('nginx supports seeking and HEAD on a published MP4 linked from an anonymous Entry', async t => {
  const video = sample('mp4');
  await owner.query('UPDATE collections SET public_level=1 WHERE legacy_sgn=42');
  assert.equal((await upload(video, 'sample.mp4', 'video/mp4')).status, 303);
  const url = await link();
  assert.ok((await (await fetch(origin + entry)).text()).includes(url));
  const nginx = await proxy(t);
  const head = await fetch(nginx + url, { method: 'HEAD' });
  assert.equal(head.headers.get('content-type'), 'video/mp4');
  assert.equal(head.headers.get('content-length'), String(video.length));
  const seek = await fetch(nginx + url, { headers: { range: 'bytes=4-7' } });
  assert.equal(seek.status, 206);
  assert.equal(await seek.text(), 'ftyp');
  assert.equal((await policy(0)).headers.get('location'), collection);
  assert.equal((await fetch(nginx + url, { headers: { range: 'bytes=0-2' } })).status, 404);
});

async function duringUpload(path, change, bytes = png) {
  const { request } = await import('node:https');
  const { setTimeout: delay } = await import('node:timers/promises');
  const fields = await form();
  const stages = async () => readdir(join(root, 'stage')).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const original = await stages();
  const req = request(origin + path, {
    method: 'POST', headers: { origin, cookie, 'content-type': 'multipart/form-data; boundary=synthetic' },
  });
  req.on('error', () => {});
  for (const [name, value] of Object.entries(fields)) {
    req.write('--synthetic\r\nContent-Disposition: form-data; name="' + name + '"\r\n\r\n' + value + '\r\n');
  }
  req.write('--synthetic\r\nContent-Disposition: form-data; name="file"; filename="a.png"\r\nContent-Type: image/png\r\n\r\n');
  req.write(change ? bytes : Buffer.alloc(65536));
  let status;
  try {
    for (let n = 0; n < 100 && (await stages()).length === original.length; n++) await delay(20);
    const added = (await stages()).filter(key => !original.includes(key));
    assert.equal(added.length, 1);
    assert.equal((await stat(join(root, 'stage', added[0]))).mode & 0o077, 0);
    if (change) {
      await change();
      const response = await new Promise((resolve, reject) => {
        req.once('error', reject);
        req.once('response', resolve);
        req.end('\r\n--synthetic--\r\n');
      });
      status = response.statusCode;
      const body = await text(response);
      if (status === 404) assert.doesNotMatch(body, /flower\.png|multipart\/form-data|name="csrf"/);
    }
  } finally { req.destroy(); }
  for (let n = 0; n < 100 && (await stages()).length !== original.length; n++) await delay(20);
  assert.deepEqual(await stages(), original);
  return status;
}

test('an interrupted multipart request clears partial staging bytes', async () => {
  await duringUpload(entry + '/media');
  assert.equal(await link(), undefined);
});

test('a bad file cannot reopen a private upload form after access is revoked during streaming', async () => {
  assert.equal((await upload()).status, 303);
  const path = await link();
  const status = await duringUpload(path + '/replace', () => owner.query('DELETE FROM collection_grants'), png.subarray(0, 30));
  assert.equal(status, 404);
  assert.equal((await get(path)).status, 404);
  assert.deepEqual((await owner.query('SELECT filename, state FROM media')).rows, [{ filename: 'flower.png', state: 'ready' }]);
  assert.deepEqual((await owner.query('SELECT revision FROM entries')).rows, [{ revision: 2 }]);
});

test('an Entry edit during the creator’s initial upload conflicts before it can become a later attachment', async () => {
  await owner.query('UPDATE collection_grants SET level=2');
  await owner.query('UPDATE entries SET created_by=(SELECT principal_id FROM collection_grants)');
  const status = await duringUpload(entry + '/media', async () => {
    await owner.query('SELECT id FROM collections FOR UPDATE NOWAIT');
    await owner.query('SELECT id FROM entries FOR UPDATE NOWAIT');
    await owner.query('UPDATE entries SET revision=2');
  });
  assert.equal(status, 409);
  assert.deepEqual((await owner.query('SELECT revision FROM entries')).rows, [{ revision: 2 }]);
  assert.equal(await link(), undefined);
});

test('the initial attachment exception is checked again even without a revision change', async () => {
  await owner.query('UPDATE entries SET created_by=(SELECT principal_id FROM collection_grants)');
  assert.equal(await duringUpload(entry + '/media', () => owner.query('UPDATE entries SET created_by=NULL')), 409);
  assert.equal(await link(), undefined);
});

test('replacement rejects a changed attachment object even at the same Entry revision', async () => {
  assert.equal((await upload()).status, 303);
  const path = await link();
  const key = randomUUID();
  const status = await duringUpload(path + '/replace', () => owner.query('UPDATE media SET object_key=$1', [key]));
  assert.equal(status, 409);
  assert.deepEqual((await owner.query('SELECT object_key FROM media')).rows, [{ object_key: key }]);
  assert.equal((await form()).revision, '2');
});

test('private deletion revokes the attachment and prepared download and omits the Entry from a new download', async () => {
  assert.equal((await upload()).status, 303);
  const media = await link();
  const download = collection + '/exports/entries.json';
  const prepared = await post(download, { csrf: (await form()).csrf });
  assert.equal(prepared.status, 303);
  const job = prepared.headers.get('location');
  await owner.query('UPDATE collections SET published=false WHERE legacy_sgn=43');
  assert.equal(await exportWorker(db, root)(), true);
  assert.equal((await (await get(job)).json()).entries.length, 1);
  assert.equal((await get(media)).status, 200);
  assert.equal((await post(entry + '/delete', { action: 'delete', confirm: 'yes' })).status, 303);
  assert.equal((await get(media)).status, 404);
  assert.equal((await get(job)).status, 404);
  assert.deepEqual((await (await get(download)).json()).entries, []);
});

async function publishedAttachment(t) {
  await owner.query('UPDATE collections SET public_level=1 WHERE legacy_sgn=42');
  await owner.query('UPDATE collections SET published=false WHERE legacy_sgn=43');
  assert.equal((await upload()).status, 303);
  assert.equal(await exportWorker(db, root)(), true);
  const nginx = await proxy(t);
  const media = nginx + await link();
  const download = nginx + '/exports/' + cid + '/entries.csv';
  const csv = await (await fetch(download)).text();
  assert.match(csv, /flower.png/);
  return { media, download, csv };
}

test('Entry deletion restores media and the live export on failure and withdraws both before commit', async t => {
  const { media, download, csv } = await publishedAttachment(t);
  const path = entry + '/delete';
  const fields = { ...await form(path), action: 'delete', confirm: 'yes' };
  const remove = changes => get(path, {
    method: 'POST', redirect: 'manual', headers: { origin, cookie },
    body: new URLSearchParams({ ...fields, ...changes }),
  });
  const intact = async () => {
    assert.equal((await get(entry)).status, 200);
    assert.deepEqual(Buffer.from(await (await fetch(media)).arrayBuffer()), png);
    assert.equal(await (await fetch(download)).text(), csv);
    assert.equal((await form(path)).revision, '2');
    assert.equal((await owner.query("SELECT FROM audit_events WHERE action='entry-delete'")).rowCount, 0);
  };
  let withdrawn = 0;
  t.after(() => { withdrawing = undefined; });
  withdrawing = async () => {
    assert.equal((await fetch(media)).status, 404);
    assert.equal((await fetch(download)).status, 404);
    assert.equal((await owner.query('SELECT FROM public_entries')).rowCount, 1);
    if (++withdrawn === 1) throw Error('storage failure');
  };
  const large = await remove({ text: 'a'.repeat(132000) });
  assert.equal(large.status, 413);
  const error = await large.text();
  assert.ok(error.includes('href="' + path + '"'));
  assert.doesNotMatch(error, /Flower|Jardim|name="review"|aaaaa/);
  assert.equal((await remove({ revision: '1' })).status, 409);
  assert.equal(withdrawn, 0);
  await intact();
  assert.equal((await remove()).status, 503);
  assert.equal(withdrawn, 1);
  await intact();
  await owner.query('REVOKE INSERT ON audit_events FROM health_probe');
  try { assert.equal((await remove()).status, 503); }
  finally { await owner.query('GRANT INSERT ON audit_events TO health_probe'); }
  await intact();
  assert.equal((await remove()).status, 303);
  assert.equal(withdrawn, 3);
  assert.equal((await get(entry)).status, 404);
  assert.equal((await fetch(media)).status, 404);
  assert.equal((await fetch(download)).status, 404);
  assert.equal(await exportWorker(db, root)(), true);
  const rebuilt = await fetch(download);
  assert.equal(rebuilt.status, 200);
  assert.doesNotMatch(await rebuilt.text(), /Flower|flower.png/);
  assert.deepEqual(await readdir(join(root, 'export-withdrawn', cid)), []);
});

test('nginx serves the same attachment and export after removal rolls back, then withdraws both on retry', async t => {
  const { media, download, csv } = await publishedAttachment(t);
  const { rows: [original] } = await owner.query('SELECT id, state FROM media');
  const path = entry + '/media/' + original.id + '/delete';
  const fields = { ...await form(), confirm: 'yes' };
  await owner.query('REVOKE INSERT ON audit_events FROM health_probe');
  try { assert.equal((await post(path, fields)).status, 503); }
  finally { await owner.query('GRANT INSERT ON audit_events TO health_probe'); }
  assert.deepEqual((await owner.query('SELECT id, state FROM media')).rows, [original]);
  assert.equal((await form()).revision, '2');
  assert.deepEqual(Buffer.from(await (await fetch(media)).arrayBuffer()), png);
  assert.equal(await (await fetch(download)).text(), csv);
  assert.equal((await post(path, fields)).status, 303);
  assert.equal((await fetch(media)).status, 404);
  assert.equal((await fetch(download)).status, 404);
  assert.equal(await link(), undefined);
});

test('losing authorization during replacement leaves the public URL, object and export available', async t => {
  await owner.query('UPDATE collections SET public_level=1 WHERE legacy_sgn=42');
  assert.equal((await upload()).status, 303);
  const nginx = await proxy(t);
  const url = await link();
  const { rows: [original] } = await owner.query('SELECT id, object_key FROM media');
  const replace = entry + '/media/' + original.id + '/replace';
  const objects = join(root, 'objects', cid);
  const keys = await readdir(objects);
  await owner.query('UPDATE collections SET published=false WHERE legacy_sgn=43');
  assert.equal(await exportWorker(db, root)(), true);
  const { rows: [saved] } = await owner.query('SELECT generation FROM exports WHERE collection_id=$1 AND actor_id IS NULL', [cid]);
  const archive = join(root, 'exports/generations', cid, saved.generation, 'entries.csv');
  const live = join(root, 'exports/live', cid, 'entries.csv');
  const csv = await readFile(live);

  await owner.query('UPDATE collections SET require_site_grant=true WHERE legacy_sgn=42');
  const grant = { role: 'edit', scope: 'region', country: 'BR', region: 'BR-SP', site: '*' };
  provider.response.profile = { site_grants: [grant] };
  t.after(() => { delete provider.response.profile; });
  for (const [status, change] of [
    [403, () => { provider.response.profile.site_grants = [{ ...grant, role: 'add' }]; }],
    [409, () => owner.query("UPDATE collections SET region='BR-RJ' WHERE legacy_sgn=42")],
  ]) {
    provider.response.profile.site_grants = [grant];
    assert.equal(await duringUpload(replace, change), status);
    assert.equal(await link(), url);
    assert.equal((await form()).revision, '2');
    assert.deepEqual(await readdir(objects), keys);
    assert.deepEqual(await readFile(live), csv);
    assert.deepEqual(await readFile(archive), csv);
    assert.deepEqual(Buffer.from(await (await fetch(nginx + url)).arrayBuffer()), png);
  }

  provider.response.profile.site_grants = [{ ...grant, region: 'BR-RJ' }];
  assert.equal((await upload(sample('gif'), 'revised.gif', 'image/gif', replace)).status, 303);
  assert.equal((await fetch(nginx + url)).status, 404);
  assert.equal((await fetch(nginx + await link())).status, 200);
  await assert.rejects(readFile(join(objects, original.object_key)), { code: 'ENOENT' });
  await assert.rejects(readFile(live), { code: 'ENOENT' });
  await assert.rejects(readFile(archive), { code: 'ENOENT' });
});

test('a viewer gets 404 for a missing attachment and 403 for a forbidden change', async () => {
  assert.equal((await upload()).status, 303);
  const path = await link();
  const fields = { ...await form(), confirm: 'yes' };
  await owner.query('UPDATE collection_grants SET level=1');
  assert.equal((await post(entry + '/media/' + randomUUID() + '/delete', fields)).status, 404);
  assert.equal((await post(path + '/delete', fields)).status, 403);
  assert.equal((await get(path)).status, 200);
});

test('silent authorization and step-up return to the Entry without removing its attachment', async t => {
  const previous = cookie;
  cookie = await signIn(origin);
  t.after(() => { cookie = previous; });
  assert.equal((await upload()).status, 303);
  const file = await link();
  const fields = { ...await form(), confirm: 'yes', returnTo: collection + '/admin' };
  const remove = () => get(file + '/delete', {
    method: 'POST', redirect: 'manual', headers: { origin, cookie }, body: new URLSearchParams(fields),
  });
  const { rows: [session] } = await owner.query(`
    UPDATE partner_sessions SET access_expires_at=now()-interval '1 second', recent_auth_time=NULL
    WHERE handle_digest=sha256(convert_to($1, 'UTF8')) RETURNING id`, [cookie.split('=')[1]]);
  for (const silent of [true, false]) {
    const start = await remove();
    assert.equal(start.status, 303);
    const url = new URL(start.headers.get('location'));
    assert.equal(url.searchParams.get(silent ? 'prompt' : 'max_age'), silent ? 'none' : '900');
    const redirect = await fetch(url, { redirect: 'manual' });
    const { rows: [before] } = await owner.query(
      "UPDATE partner_sessions SET last_activity=now()-interval '1 minute' WHERE id=$1 RETURNING last_activity", [session.id]);
    const result = await fetch(redirect.headers.get('location'), { redirect: 'manual', headers: {
      cookie: cookie + '; ' + start.headers.get('set-cookie').split(';')[0],
    } });
    const path = result.headers.get('location');
    assert.equal(path, entry + (silent ? '?continued=1' : ''));
    assert.equal(await link(path), file);
    const { rows: [after] } = await owner.query('SELECT last_activity FROM partner_sessions WHERE id=$1', [session.id]);
    if (silent) assert.deepEqual(after.last_activity, before.last_activity);
    else assert.ok(after.last_activity > before.last_activity);
  }
  assert.equal((await remove()).headers.get('location'), entry);
  assert.equal(await link(), undefined);
  await owner.query("UPDATE partner_sessions SET last_activity=now()-interval '3 hours' WHERE id=$1", [session.id]);
  const expired = await remove();
  assert.equal(expired.status, 401);
  assert.ok((await expired.text()).includes('href="/auth/sign-in?returnTo=' + encodeURIComponent(entry) + '"'));
});

test('publication failure after commit leaves the new policy in force and reconciliation can safely finish', async t => {
  assert.equal((await upload()).status, 303);
  const { rows: [file] } = await owner.query('SELECT object_key FROM media WHERE entry_id=$1', [entry.split('/').at(-1)]);
  const original = join(root, 'objects', cid, file.object_key);
  const { rename } = await import('node:fs/promises');
  await rename(original, original + '.held');
  try {
    const result = await policy(1);
    assert.equal(result.status, 303);
    assert.equal(result.headers.get('location'), collection + '/admin');
    const notice = result.headers.get('set-cookie').split(';')[0];
    const page = await get(collection + '/admin', { headers: { cookie: cookie + '; ' + notice } });
    assert.equal(page.status, 200);
    assert.match(await page.text(), /Public access was saved.*media/s);
    assert.equal((await fetch(origin + entry)).status, 200);
    assert.equal((await owner.query("SELECT FROM audit_events WHERE action='policy'")).rowCount, 1);
  } finally {
    await rename(original + '.held', original);
  }
  const url = (await proxy(t)) + await link();
  assert.equal((await fetch(url)).status, 404);
  await reconcileMedia(db, new DiskMedia(root));
  assert.deepEqual(Buffer.from(await (await fetch(url)).arrayBuffer()), png);
});
