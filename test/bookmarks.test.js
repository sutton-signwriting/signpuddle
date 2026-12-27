import express from 'express';
import { chromium } from 'playwright';
import { grantWebAccess, httpsFixture } from '../support/login.js';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { legacySnapshot } from '../support/legacy.js';
import { join } from 'node:path';
import { before, test } from 'node:test';
import { Pool } from 'pg';
import { createApp } from '../dist/app.js';
import { docker, startDatabase } from '../support/service.js';

let origin;
const cid = '00000000-0000-4000-8000-000000000001';
const eid = '10000000-0000-4000-8000-000000000001';
const collection = '/en/collections/' + cid;
let owner, db, base, canonical, root;

async function listen(t, server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  return 'http://127.0.0.1:' + server.address().port;
}

function app(status) {
  return createApp(db, { AUTH_MODE: 'local', SIGNPUDDLE_ORIGIN: origin,
    MEDIA_ROOT: root, LEGACY_REDIRECT_STATUS: status });
}

before(async t => {
  const { ownerUrl, webUrl } = await startDatabase(t);
  execFileSync(process.execPath, ['dist/migrate.js'], { env: { DATABASE_URL: ownerUrl } });
  owner = new Pool({ connectionString: ownerUrl });
  db = new Pool({ connectionString: webUrl });
  for (const pool of [db, owner]) pool.on('error', () => {});
  await grantWebAccess(owner);
  t.after(() => Promise.all([owner.end(), db.end()]));
  const snapshot = await legacySnapshot(t, ownerUrl, 47);
  root = snapshot.root;
  snapshot.source.exec("INSERT INTO messages VALUES (8,'pt-BR','media','Arquivos',1)");
  await snapshot.run('--apply');
  await snapshot.run('--reconcile');
  snapshot.source.exec(`INSERT INTO collections SELECT 48,name,description,kind,icon,language,country,region,
    public_level,registered_level FROM collections WHERE sgn=47;
    INSERT INTO entries SELECT 48,sid,'invalid',NULL,text,source,detail,attribution,created_at,updated_at FROM entries`);
  await snapshot.run('--apply', 48, 2);
  await owner.query(await readFile('db/demo.sql', 'utf8'));
  await owner.query('GRANT SELECT ON legacy_ui, legacy_entry_keys TO health_probe');
  await owner.query("INSERT INTO legacy_catalogs(ui,locale,messages) VALUES (10,'ar','{}')");
  await owner.query("INSERT INTO alphabet_mappings VALUES ($1,'f',1,$2)", [cid, eid]);
  const { exportWorker } = await import('../dist/export-worker.js');
  const work = exportWorker(db, root);
  while (await work()) { /* Drain the synthetic public export queue. */ }
  const https = await httpsFixture(t);
  const secureApp = express();
  origin = await https('127.0.0.1', secureApp);
  const handler = app();
  secureApp.use(handler);
  canonical = await listen(t, createServer(handler));
  base = await proxy(t, canonical);
});

test('a reconciled synthetic import resolves through its reviewed UI and scoped numbers', async () => {
  const response = await fetch(base + '/SignPuddle1.6/canvas.php?ui=8&sgn=47&sid=9', { redirect: 'manual' });
  const link = new URL(response.headers.get('location'));
  assert.equal(link.origin, origin);
  assert.match(link.pathname, /^\/pt-BR\/collections\/[a-f0-9-]+\/entries\/[a-f0-9-]+$/);
  assert.match(await (await fetch(canonical + link.pathname)).text(), /Flôr/);
});

test('a quarantined namesake prevents bare resolution and the canonical host ignores old paths', async () => {
  const get = url => fetch(url, { redirect: 'manual' });
  assert.equal((await get(base + '/sp20/doc.php?sid=9')).status, 404);
  assert.equal((await get(canonical + '/sp20/?sgn=42')).status, 404);
  assert.equal((await get(base + '/sp20/index.php?sgn=42&sid=1')).status, 404);
  assert.equal((await get(base + '/sp20/?sid=1')).status, 404);
});

test('a legacy UI selects the localized browse page on the configured origin', async () => {
  const response = await fetch(base + '/sp20/?ui=7', { redirect: 'manual' });
  assert.equal(response.status, 302);
  assert.equal(response.headers.get('location'), origin + '/pt-BR/');
  assert.equal(response.headers.get('cache-control'), 'no-store');
});

test('only an unambiguous live public Entry resolves', async () => {
  const get = path => fetch(base + '/sp20/' + path, { redirect: 'manual' });
  const entry = origin + collection + '/entries/' + eid;
  assert.equal((await get('doc.php?sid=1')).headers.get('location'), entry);
  const collision = await owner.query(`INSERT INTO entries(collection_id, legacy_sid, sign)
    SELECT id,1,'AS10011L520x520S10000490x490' FROM collections WHERE legacy_sgn=44 RETURNING id`);
  try {
    assert.equal((await get('canvas.php?sgn=42&sid=1')).headers.get('location'), entry);
    let missing;
    for (const path of ['doc.php?sid=999', 'doc.php?sid=1', 'canvas.php?sgn=44&sid=1',
      'doc.php?sgn=43&sid=1', 'canvas.php?sgn=42', '?sgn=44', '?sgn=45', '?sgn=46',
      '?sgn=42&sgn=42', '?ui=7&ui=7', '?sgn=0', '?sgn=042', '?sgn=2147483648', '?ui=-2',
      '?sgn=42&action=delete', 'save.php?sgn=42', 'index.php?url=https://example.org']) {
      const response = await get(path);
      assert.equal(response.status, 404, path);
      const html = await response.text();
      const head = await fetch(response.url, { method: 'HEAD', redirect: 'manual' });
      assert.equal(head.status, 404, path);
      assert.equal(head.headers.get('content-length'), response.headers.get('content-length'));
      assert.equal(head.headers.get('cache-control'), 'no-store');
      assert.equal(await head.text(), '');
      missing ??= html;
      assert.equal(html, missing);
    }
    assert.ok(missing.includes('<header><a href="' + origin + '/en/"'));
    assert.ok(missing.includes(origin + '/auth/sign-in') && missing.includes(origin + '/en/'));
    assert.match(await (await get('?ui=7&sgn=44')).text(), /lang="pt-BR"/);
  } finally {
    await owner.query('DELETE FROM entries WHERE id=$1', [collision.rows[0].id]);
  }
});

test('search bookmarks preserve validated terms and reject conflicting filters', async () => {
  const get = path => fetch(base + '/sp20/search' + path, { redirect: 'manual' });
  const spaced = await get('word.php?sgn=42&word=%C2%85Flor');
  assert.equal(spaced.headers.get('location'), origin + collection + '/search?q=%C2%85Flor&mode=exact');
  const word = await get('word.php?sgn=42&word=Flor+%26+Sol&mode=prefix');
  assert.equal(word.headers.get('location'), origin + collection + '/search?q=Flor+%26+Sol&mode=prefix');
  for (const [path, query] of [
    ['word.php?ui=1&sgn=42&sTrm=Flor&type=any', 'q=Flor&mode=contains'],
    ['word.php?sgn=42&sTrm=Flor&type=start', 'q=Flor&mode=prefix'],
    ['word.php?sgn=42&sTrm=Flor&type=exact', 'q=Flor&mode=exact'],
    ['word.php?sgn=42&sTrm=Flor', 'q=Flor&mode=exact'],
    ['query.php?sgn=42&qsearch=QS100uu', 'type=query&q=QS100uu'],
  ]) {
    const response = await get(path);
    assert.equal(response.status, 302, path);
    assert.equal(response.headers.get('location'), origin + collection + '/search?' + query, path);
  }
  for (const path of ['word.php?sgn=42&word=a&q=b', 'word.php?sgn=42&word=a&mode=bad',
    'word.php?sgn=42&sTrm=a&type=prefix', 'word.php?sgn=42&type=any',
    'word.php?sgn=42&sTrm=a&mode=exact&type=exact', 'word.php?sgn=42&sTrm=a&q=b',
    'query.php?sgn=42&qsearch=QS100uu&query=QS100uu',
    'word.php?sgn=42&word=%FF', 'query.php?sgn=42&query=bad', 'word.php?sgn=42&sid=1',
    'word.php?word=Flor', 'word.php?sgn=42&q=one&q=two']) {
    assert.equal((await get(path)).status, 404, path);
  }
});

test('a tool bookmark opens the selected Entry in the public preview form', async () => {
  for (const [tool, value] of [['signmaker', 'AS10011L520x520S10000490x490'], ['signtext', 'L520x520S10000490x490 R520x520S10011490x490 S38700463x496']]) {
    const response = await fetch(base + '/sp20/' + tool + '.php?sid=1', { redirect: 'manual' });
    const path = collection + '/tools/' + tool + '?entry=' + eid;
    assert.equal(response.headers.get('location'), origin + path);
    const html = await (await fetch(canonical + path)).text();
    assert.ok(html.includes('>' + value + '</textarea>'));
    assert.ok(html.includes('/pt-BR/' + path.slice(4)));
    assert.equal((await fetch(canonical + path.replace(cid, cid.slice(0,-1) + '2'))).status, 404);
  }
});

test('only published feeds redirect', async () => {
  const feed = name => fetch(base + '/sp20/' + name + '.php?sgn=42', { redirect: 'manual' });
  assert.equal((await fetch(base + '/sp20/dictionary.php?sgn=43', { redirect: 'manual' })).status, 404);
  for (const name of ['dictionary', 'alphabet']) {
    assert.equal((await feed(name)).headers.get('location'), origin + '/exports/' + cid + '/' + name + '.json');
  }
});

async function proxy(t, upstream) {
  const reservation = createServer();
  const address = await listen(t, reservation);
  reservation.close();
  const conf = join(root, new URL(address).port + '.conf');
  await writeFile(conf, `upstream signpuddle_bookmarks { server ${new URL(upstream).host}; }
    server {
      listen ${new URL(address).host};
      include /etc/nginx/puddle/bookmarks.conf;
      include /etc/nginx/puddle/exports.conf;
      location / { return 418; }
    }`);
  const id = await docker('run', '-d', '--network=host',
    '-v', conf + ':/etc/nginx/conf.d/default.conf:ro',
    '-v', join(process.cwd(), 'deploy/nginx') + ':/etc/nginx/puddle:ro',
    '-v', join(root, 'exports') + ':/var/lib/signpuddle/exports:ro', 'nginx:1.28-alpine');
  t.after(() => docker('rm', '-f', id));
  await docker('exec', id, 'nginx', '-t');
  return address;
}

for (const status of [302, 301]) test('nginx bookmark matrix with ' + status, async t => {
  const upstream = await listen(t, createServer(app(String(status))));
  const edge = await proxy(t, upstream);
  const entry = collection + '/entries/' + eid;
  const links = [
    ['', '/en/'], ['index.php?sgn=42&ui=999', collection],
    ['canvas.php?ui=7&sgn=42&sid=1', '/pt-BR' + entry.slice(3)], ['doc.php?sid=1', entry],
    ['searchword.php?sgn=42&search=Flor', collection + '/search?q=Flor&mode=exact'],
    ['searchquery.php?sgn=42&query=QS100uu', collection + '/search?type=query&q=QS100uu'],
    ['signmaker.php?sgn=42', collection + '/tools/signmaker'],
    ['signtext.php?sgn=42&sid=1', collection + '/tools/signtext?entry=' + eid],
    ['dictionary.php?sgn=42', '/exports/' + cid + '/dictionary.json'],
    ['alphabet.php?sgn=42', '/exports/' + cid + '/alphabet.json'],
  ];
  for (const prefix of ['sp20', 'signpuddle2.0', 'SignPuddle2.0', 'signpuddle1.6', 'SignPuddle1.6']) {
    for (const [link, path] of links) {
      for (const method of ['GET', 'HEAD']) {
        const response = await fetch(edge + '/' + prefix + '/' + link, {
          method, redirect: 'manual', headers: { 'X-Forwarded-Host': 'foreign.example' },
        });
        assert.equal(response.status, status, link);
        assert.equal(response.headers.get('location'), origin + path);
        assert.equal(response.headers.get('cache-control'), status === 302 ? 'no-store' : null);
        if (method === 'HEAD') assert.equal(await response.text(), '');
      }
      const target = await fetch((path.startsWith('/exports/') ? edge : upstream) + path, { redirect: 'manual' });
      assert.equal(target.status, 200, path);
      await target.text();
    }
  }
  for (const path of ['/sp20', '/Sp20/', '/signPuddle2.0/', '/sp20x/', '/other/']) {
    assert.equal((await fetch(edge + path)).status, 418);
  }
  const collision = await owner.query(`INSERT INTO entries(collection_id, legacy_sid, sign)
    SELECT id,1,'AS10011L520x520S10000490x490' FROM collections WHERE legacy_sgn=43 RETURNING id`);
  try {
    const get = query => fetch(edge + '/sp20/doc.php?' + query, { redirect: 'manual' });
    assert.equal((await get('sid=1')).status, 404);
    assert.equal((await get('sid=1&sgn=42')).status, status);
    await owner.query('UPDATE entries SET deleted_at=now() WHERE id=$1', [collision.rows[0].id]);
    assert.equal((await get('sid=1')).status, 404);
    assert.equal((await get('sid=1&sgn=43')).status, 404);
  } finally {
    await owner.query('DELETE FROM entries WHERE id=$1', [collision.rows[0].id]);
  }
  assert.equal((await fetch(edge + '/sp20/', { method: 'POST' })).status, 405);
  for (const path of ['?sgn=44', 'doc.php?sid=1&sid=1', 'Canvas.php?sid=1', 'delete.php?sid=1']) {
    assert.equal((await fetch(edge + '/sp20/' + path)).status, 404);
  }
});

test('Chromium follows a localized legacy destination and recovers from a missing bookmark', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const javaScriptEnabled of [false, true]) {
    for (const [width, height] of [[390, 844], [768, 1024], [1440, 900]]) {
      const page = await browser.newPage({ javaScriptEnabled, viewport: { width, height },
        hasTouch: width < 1000, ignoreHTTPSErrors: true });
      page.setDefaultTimeout(5000);
      try {
        const entry = await page.goto(base + '/SignPuddle1.6/canvas.php?ui=8&sgn=47&sid=9');
        assert.equal(entry.status(), 200);
        assert.equal(new URL(page.url()).origin, origin);
        assert.equal(await page.locator('html').getAttribute('lang'), 'pt-BR');
        assert.match(await page.getByRole('heading', { level: 1 }).innerText(), /Flôr/);
        for (const [ui, dir, message, signIn, locale] of [
          [7, 'ltr', /Este link não está disponível/, 'Entrar', 'ar'],
          [10, 'rtl', /هذا الرابط غير متاح/, 'تسجيل الدخول', 'pt-BR'],
        ]) {
          const missing = await page.goto(base + '/sp20/?ui=' + ui + '&sgn=44&next=https://foreign.example');
          assert.equal(missing.status(), 404);
          assert.equal(await page.locator('html').getAttribute('dir'), dir);
          const signInLink = page.getByRole('link', { name: signIn, exact: true });
          assert.equal(await signInLink.getAttribute('href'), origin + '/auth/sign-in');
          assert.match(await page.locator(':focus').innerText(), message);
          await page.keyboard.press('Tab');
          assert.equal(await page.locator(':focus').innerText(), signIn);
          assert.ok(await page.evaluate(async () => (await document.fonts.load('700 16px Manrope')).length > 0));
          assert.equal(await page.getByRole('main').evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(255, 255, 255)');
          assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
          await page.locator('header summary').click();
          const switchLanguage = page.locator('[hreflang="' + locale + '"]');
          await Promise.all([
            page.waitForURL(origin + '/' + locale + '/'),
            width < 1000 ? switchLanguage.tap() : switchLanguage.click(),
          ]);
        }
      } finally {
        await page.close();
      }
    }
  }
});

test('a Legacy Redirect lookup outage keeps localized recovery without caching the error', async () => {
  await owner.query('REVOKE SELECT ON legacy_entry_keys FROM health_probe');
  try {
    const url = base + '/sp20/doc.php?ui=8&sgn=47&sid=9';
    const response = await fetch(url, { redirect: 'manual' });
    assert.equal(response.status, 503);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
    const html = await response.text();
    assert.match(html, /Serviço indisponível/);
    assert.ok(html.includes('href="' + origin + '/pt-BR/">Explorar coleções'));
    assert.doesNotMatch(html, /legacy_entry_keys|sgn=47|sid=9/);
    const head = await fetch(url, { method: 'HEAD', redirect: 'manual' });
    assert.equal(head.status, 503);
    assert.equal(head.headers.get('content-length'), response.headers.get('content-length'));
    assert.equal(await head.text(), '');
  } finally {
    await owner.query('GRANT SELECT ON legacy_entry_keys TO health_probe');
  }
});
