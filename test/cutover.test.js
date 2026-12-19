import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdir, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { createApp } from '../dist/app.js';
import { alternatives } from '../public/signmaker-feeds.js';
import { sample } from '../support/media.js';
import { httpsFixture, login } from '../support/login.js';
import { docker } from '../support/service.js';
import { exportWorker } from '../dist/export-worker.js';
import { legacySnapshot } from '../support/legacy.js';
import { release } from '../support/release.js';

async function rehearsal(t) {
  const copy = await release(t);
  await copy.sql('-c', "CREATE ROLE signpuddle_import LOGIN PASSWORD 'synthetic'");
  await copy.owner.query('GRANT CONNECT ON DATABASE signpuddle_test TO signpuddle_import');
  await copy.owner.query(await readFile('db/import-grants.sql', 'utf8'));
  const url = new URL(copy.url('owner'));
  url.username = 'signpuddle_import';
  const snapshot = await legacySnapshot(t, url.href, 91, 92);
  snapshot.source.exec('UPDATE collections SET public_level=0,registered_level=0 WHERE sgn=92');
  return { ...copy, ...snapshot, publish: exportWorker(copy.worker, snapshot.root) };
}

function reconcile({ url, root }) {
  execFileSync(process.execPath, ['dist/reconcile-media.js'], { env: {
    PATH: process.env.PATH, DATABASE_URL: url('web'), MEDIA_ROOT: root,
  } });
}

test('cutover requires a full reconciled snapshot and current, intact public exports only', async t => {
  const copy = await rehearsal(t);
  const { run, root, publish } = copy;
  reconcile(copy);
  await run('--apply');
  await run('--cutover', 91, 1);
  const queued = await run('--cutover', undefined, 2);
  assert.deepEqual(queued.publication, { expected: 1, verified: 0, unexpected: 0 });

  assert.equal(await publish(), true);
  assert.deepEqual((await run('--cutover')).publication, { expected: 1, verified: 1, unexpected: 0 });
  const marker = join(root, '.installation');
  const installation = await readFile(marker);
  await writeFile(marker, '00000000-0000-4000-8000-000000000009');
  await run('--cutover', undefined, 1);
  await writeFile(marker, installation);
  const live = join(root, 'exports/live');
  const [cid] = await readdir(live);
  const file = join(live, cid, 'entries.json');
  const original = await readFile(file);
  await writeFile(file, Buffer.alloc(original.length));
  assert.equal((await run('--cutover', undefined, 2)).publication.verified, 0);
  await writeFile(file, original);
  const pointer = join(live, cid);
  await rename(pointer, join(root, 'saved'));
  await writeFile(pointer, 'wrong type');
  assert.equal((await run('--cutover', undefined, 2)).publication.verified, 0);
  await rm(pointer);
  await rename(join(root, 'saved'), pointer);
  await symlink(cid, join(live, '00000000-0000-4000-8000-000000000009'));
  assert.equal((await run('--cutover', undefined, 2)).publication.unexpected, 1);
  await rm(join(live, '00000000-0000-4000-8000-000000000009'));
  await copy.owner.query(`INSERT INTO collections(name,kind,icon,language,country,published)
    VALUES ('Extra','dictionary','📘','Libras','BR',true)`);
  assert.equal((await run('--cutover', undefined, 2)).additionalCollections, 1);
});

const origin = 'https://puddle.example';
const spml = '/signpuddle2.0/data/spml/sgn91.spml';
const frozen = '<spml><entry id="9">Daisy</entry></spml>';
const request = (url, options) => fetch(url, { redirect: 'manual', ...options, headers: { connection: 'close', ...options?.headers } });

async function listen(t, server = createServer()) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  return '127.0.0.1:' + server.address().port;
}

// Use the same two public listeners across reloads. The old batch job gets
// its own loopback origin that never includes the bookmark resolver.
async function routing(t, { web, root, dir, source }) {
  const legacyApp = await listen(t, createServer((req, res) => {
    if (req.method === 'POST') {
      source.exec("UPDATE terms SET term=CASE WHEN term='Flower' THEN 'Daisy' ELSE 'Unexpected' END WHERE sgn=91 AND ordinal=2");
      res.writeHead(204).end();
      return;
    }
    res.end(source.prepare('SELECT term FROM terms WHERE sgn=91 AND ordinal=2').get().term);
  }));
  const provider = await login(await httpsFixture(t), '127.0.0.2');
  const app = createApp(web, { SIGNPUDDLE_ORIGIN: origin, MEDIA_ROOT: root,
    OIDC_ISSUER: provider.issuer, OIDC_CLIENT_ID: 'synthetic', OIDC_CLIENT_SECRET: 'synthetic-secret' });
  const upstream = await listen(t, createServer(app));
  const reservations = [createServer(), createServer(), createServer()];
  const [canonical, legacy, batch] = await Promise.all(reservations.map(server => listen(t, server)));
  const path = join(dir, 'edge.conf');
  const resolver = await readFile('deploy/nginx/bookmarks.conf', 'utf8');
  let container;
  async function switchRoutes(phase) {
    const redirect = phase === 'burn' || phase === 'open';
    const freeze = phase !== 'open';
    const args = freeze ? ['production', '--freeze'] : ['production'];
    const server = execFileSync('deploy/nginx/render', args, { encoding: 'utf8' })
      .replace('$http_host != signpuddle.org', '$http_host != ' + canonical)
      .replace('127.0.0.1:3280', canonical).replace('127.0.0.1:3200', upstream);
    const files = `location /signpuddle2.0/data/ { return 200 '${frozen}'; }`;
    const old = `${phase === 'initial' ? '' : 'if ($request_method !~ ^(GET|HEAD)$) { return 503; }'}
      location / { proxy_pass http://${legacyApp}; }
      ${files}`;
    await writeFile(path, `${server}
      upstream signpuddle_bookmarks { server ${upstream}; }
      server {
        listen ${legacy};
        access_log off;
        location = /phase { return 200 '${phase}'; }
        ${redirect ? resolver : old}
      }
      server { listen ${batch}; access_log off; ${files} }`);
    if (!container) {
      for (const server of reservations) server.close();
      container = await docker('run', '-d', '--network=host',
        '-v', path + ':/etc/nginx/conf.d/default.conf:ro',
        '-v', root + '/public:/var/lib/svc-signpuddle/media/public:ro',
        '-v', root + '/exports:/var/lib/svc-signpuddle/exports:ro', 'nginx:1.28-alpine');
      t.after(() => docker('rm', '-f', container));
      await docker('exec', container, 'nginx', '-t');
      return;
    }
    await docker('exec', container, 'nginx', '-t');
    await docker('exec', container, 'nginx', '-s', 'reload');
    for (let n = 0; n < 80; n++) {
      await delay(25);
      if (await (await request('http://' + legacy + '/phase')).text() === phase) return;
    }
    assert.fail('nginx reload did not take effect');
  }
  await switchRoutes('initial');
  return { site: 'http://' + canonical, old: 'http://' + legacy, job: 'http://' + batch, switchRoutes };
}

async function writer(site, collection) {
  const start = await request(site + '/auth/sign-in');
  const redirect = await request(start.headers.get('location'));
  const callback = new URL(redirect.headers.get('location'));
  assert.equal(callback.origin, origin);
  const end = await request(site + callback.pathname + callback.search, {
    headers: { cookie: start.headers.get('set-cookie').split(';')[0] },
  });
  assert.equal(end.status, 303);
  const cookie = end.headers.getSetCookie().find(item => item.startsWith('__Host-signpuddle=')).split(';')[0];
  const path = site + collection + '/entries/new';
  const form = await (await request(path, { headers: { cookie } })).text();
  const value = name => new RegExp('name="' + name + '" value="([^"]+)"').exec(form)[1];
  return () => request(path, { method: 'POST', headers: { cookie, origin }, body: new URLSearchParams({
    action: 'publish', csrf: value('csrf'), binding: value('binding'), sign: 'L520x520S10000490x490', terms: 'Sunrise',
  }) });
}

test('freeze, reject an incomplete delta, burn in at 302 and roll back with a new Entry intact', async t => {
  const copy = await rehearsal(t);
  const { source, dir, run, publish } = copy;
  const media = join(dir, 'media/sgn91/9');
  await mkdir(media, { recursive: true });
  const png = sample('png');
  await writeFile(join(media, 'sample.png'), png);
  source.exec(`INSERT INTO attachments VALUES (91,9,'a','sample.png','image/png');
    INSERT INTO messages VALUES (8,'pt-BR','media','Arquivos',1);
    INSERT INTO puddleuser VALUES ('sgn92','synthetic',1)`);
  await run('--apply');
  assert.equal(await publish(), true);
  const { site, old, job, switchRoutes } = await routing(t, copy);
  const bookmark = '/sp20/canvas.php?sgn=91&sid=9&ui=8';
  assert.equal(await (await request(old + spml)).text(), frozen);
  assert.equal(await (await request(job + spml)).text(), frozen);
  assert.equal((await request(site + '/en/collections/new', { method: 'POST' })).status, 503);

  const saveLegacy = () => request(old + '/sp20/save.php', { method: 'POST' });
  assert.equal((await saveLegacy()).status, 204);
  await switchRoutes('frozen');
  assert.equal((await saveLegacy()).status, 503);
  assert.equal((await run('--cutover', undefined, 2)).entries.rejected, 1);
  assert.equal(await (await request(old + bookmark)).text(), 'Daisy');
  assert.equal((await run('--dry-run')).entries.accepted, 1);
  assert.equal((await run('--apply')).entries.accepted, 1);
  assert.equal((await run('--resume')).entries.skipped, 2);
  const seed = (sgn, mappings) => execFileSync(process.execPath, ['deploy/seed-alphabet.mjs'], {
    env: copy.env, input: JSON.stringify({ sgn, mappings: Object.entries(mappings) }), encoding: 'utf8', stdio: 'pipe',
  });
  assert.throws(() => seed(92, { d: [9] }));
  assert.throws(() => seed(91, { D: [9], x: [404] }));
  assert.throws(() => seed(91, { D: [9], d: [9] }));
  assert.deepEqual(JSON.parse(seed(91, { D: [9] })), { alphabetKeys: 1 });
  assert.throws(() => seed(91, { f: [9] }));
  assert.equal(await publish(), true);
  assert.equal(await publish(), false);
  reconcile(copy);
  const report = await run('--cutover');
  for (const [type, count] of Object.entries({ collections: 2, entries: 2, terms: 4, attachments: 1, catalogs: 1, grants: 1 })) {
    assert.equal(report[type].skipped, count);
  }
  assert.equal(report.pending, 1);
  assert.equal(report.verified, 1);
  assert.equal(report.publication.verified, 1);
  assert.equal((await request(site + '/healthz')).status, 200);

  await switchRoutes('burn');
  const entry = await request(old + bookmark);
  assert.equal(entry.status, 302);
  assert.equal(entry.headers.get('cache-control'), 'no-store');
  const target = new URL(entry.headers.get('location'));
  assert.equal(target.origin, origin);
  const [, cid] = /^\/pt-BR\/collections\/([a-f0-9-]+)\/entries\/[a-f0-9-]+$/.exec(target.pathname);
  const html = await (await request(site + target.pathname)).text();
  assert.match(html, /Daisy/);
  const attachment = html.match(/\/media\/[a-f0-9/-]+\.png/)[0];
  assert.deepEqual(Buffer.from(await (await request(site + attachment)).arrayBuffer()), png);
  const exports = site + '/exports/' + cid + '/';
  const feed = await (await request(exports + 'dictionary.json')).json();
  assert.deepEqual(alternatives(feed, cid, 'daisy'), ['AS10011L520x520S10000490x490']);
  const alphabet = await (await request(exports + 'alphabet.json')).json();
  assert.deepEqual(alternatives(alphabet, cid, 'd'), ['AS10011L520x520S10000490x490']);
  assert.equal((await request(old + '/sp20/doc.php?sgn=92&sid=9')).status, 404);
  assert.equal((await request(old + '/sp20/doc.php?sid=9')).status, 404);
  assert.equal((await request(old + spml)).status, 404);
  assert.equal(await (await request(job + spml)).text(), frozen);

  const submit = await writer(site, '/en/collections/' + cid);
  assert.equal((await submit()).status, 503);
  await switchRoutes('open');
  const accepted = await submit();
  assert.equal(accepted.status, 303);
  const created = accepted.headers.get('location');
  await switchRoutes('rollback');
  assert.equal((await saveLegacy()).status, 503);
  assert.equal((await submit()).status, 503);
  assert.equal(await (await request(old + spml)).text(), frozen);
  assert.equal(await (await request(old + bookmark)).text(), 'Daisy');
  assert.match(await (await request(site + target.pathname)).text(), /Daisy/);
  assert.match(await (await request(site + created)).text(), /Sunrise/);
  assert.equal(await publish(), true);
  const after = await (await request(exports + 'entries.json')).json();
  assert.equal(after.entries.length, 2);
  assert.deepEqual(after.entries.find(row => created.endsWith(row.id)).terms, ['Sunrise']);
  assert.equal((await run('--cutover', undefined, 2)).additionalEntries, 1);
});

test('alphabet seeding accepts only production and staging import sessions', async t => {
  const copy = await rehearsal(t);
  await copy.sql('-c', "CREATE ROLE signpuddle_test_import LOGIN PASSWORD 'synthetic'",
    '-c', 'GRANT signpuddle_import TO signpuddle_test_import, signpuddle_test_web');
  copy.source.exec('UPDATE collections SET public_level=1, registered_level=2 WHERE sgn=92');
  await copy.run('--apply');
  const seed = (url, sgn) => execFileSync(process.execPath, ['deploy/seed-alphabet.mjs'], {
    env: { ...copy.env, DATABASE_URL: url }, input: JSON.stringify({ sgn, mappings: [['d', [9]]] }),
    encoding: 'utf8', stdio: 'pipe',
  });
  assert.throws(() => seed(copy.url('web'), 91));
  assert.equal((await copy.owner.query('SELECT * FROM alphabet_mappings')).rowCount, 0);
  assert.deepEqual(JSON.parse(seed(copy.url('import'), 91)), { alphabetKeys: 1 });
  assert.deepEqual(JSON.parse(seed(copy.env.DATABASE_URL, 92)), { alphabetKeys: 1 });
});
