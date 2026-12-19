import http from 'node:http';
import { once } from 'node:events';
import { pairedServices, production } from '../support/claims.js';
import { createClaimReceiver } from '../dist/account-claims.js';
import { createApp } from '../dist/app.js';
import { release } from '../support/release.js';
import assert from 'node:assert/strict';
import { createInterface } from 'node:readline';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { test } from 'node:test';
import { docker } from '../support/service.js';

const forwarded = [
  '__Host-signpuddle=abc', '__Host-signpuddle-login=xyz', '__Host-signpuddle-visit=visit',
  '__Host-signpuddle-reader=reader', '__Host-signpuddle-window=attempt', '__Host-signpuddle-focus=focus',
  '__Host-signpuddle-media=' + 'a'.repeat(43), '__Host-signpuddle-deleted=' + 'b'.repeat(43),
  '__Host-signpuddle-grant=' + 'c'.repeat(43), '__Host-signpuddle-publication=' + 'd'.repeat(43),
  '__Host-signpuddle-reassigned=12.' + 'e'.repeat(43),
];
const standalone = ['__Host-signpuddle-local=local'];

test('each SignPuddle cookie has a forwarding or filtering case in the nginx test', async () => {
  const covered = new Set([...forwarded, ...standalone].map(pair => pair.split('=')[0]));
  for (const file of await readdir('src', { recursive: true })) {
    if (!file.endsWith('.ts')) continue;
    const source = await readFile('src/' + file, 'utf8');
    for (const [, name] of source.matchAll(/['"`](__Host-signpuddle[\w-]*)['"`]/g)) {
      assert.ok(covered.has(name), `Add an nginx case for ${name} from ${file}`);
    }
  }
});

for (const [frozen, access] of [[false, 'off'], [true, 'off'], [false, 'env'], [true, 'flag']]) {
  test(`nginx isolates projections and rewrites headers, freeze=${frozen}, Access=${access}`, t => exerciseOrigin(t, frozen, access));
}

async function exerciseOrigin(t, frozen, access) {
  const root = await mkdtemp('/tmp/nexus-nginx-');
  t.after(() => rm(root, { recursive: true }));
  const uuid = '00000000-0000-4000-8000-000000000001';
  const media = '/' + uuid + '/' + uuid + '/' + uuid + '.gif';
  const entry = '/' + uuid + '/entries.json';
  let config = '';
  for (const instance of ['production', 'staging']) {
    const options = frozen ? ['--freeze'] : [];
    if (instance === 'staging' && access !== 'off') options.push('--claims');
    if (access === 'flag') options.push('--cf-access');
    const env = access === 'env' ? { CF_ACCESS_REQUIRED: '1' } : {};
    const server = execFileSync('deploy/nginx/render', [instance, ...options], { encoding: 'utf8', env });
    // Only Docker's network namespace gets a bridge listener for the test client.
    config += server.replace('listen 127.0.0.1:', 'set_real_ip_from 172.16.0.0/12; listen ');
    for (const path of ['/media/public' + media, '/exports/live' + entry]) {
      const file = root + '/' + instance + path;
      await mkdir(file.slice(0, file.lastIndexOf('/')), { recursive: true });
      await writeFile(file, instance);
    }
  }
  config += `server {
    listen 127.0.0.1:3211;
    listen 127.0.0.1:3200;
    listen 127.0.0.1:3201;
    return 200 "$server_port|$host|$http_x_forwarded_host|$http_x_forwarded_for|$http_x_forwarded_proto|$http_forwarded|$http_x_real_ip|$http_cf_access_client_id|$http_cf_access_client_secret|$http_cf_access_jwt_assertion|$http_cookie|$http_x_login_window|$http_origin";
  }`;
  await writeFile(root + '/server.conf', config);
  const id = await docker('run', '-d', '-p', '127.0.0.1::3281', '-p', '127.0.0.1::3280',
    '-v', root + '/server.conf:/etc/nginx/conf.d/default.conf:ro',
    '-v', root + '/staging:/var/lib/svc-signpuddle-test:ro', '-v', root + '/production:/var/lib/svc-signpuddle:ro',
    'nginx:1.28-alpine');
  t.after(() => docker('rm', '-f', id));
  await docker('exec', id, 'nginx', '-t');
  for (const stage of [true, false]) {
    const host = stage ? 'test.signpuddle.org' : 'signpuddle.org';
    const base = 'http://' + await docker('port', id, stage ? '3281' : '3280');
    const send = (path, { headers, method }) => request(base, host, path, method, headers);
    const paths = ['/healthz', '/assets/example', '/media' + media, '/exports' + entry, '/oidc/backchannel-logout'];
    const headers = {
      'cf-connecting-ip': '192.0.2.33', 'cf-access-client-id': 'id', 'cf-access-client-secret': 'secret',
      'x-forwarded-host': 'wrong.test', 'x-forwarded-proto': 'http', 'x-forwarded-for': '192.0.2.1',
      forwarded: 'for=wrong', 'x-real-ip': 'wrong', origin: 'https://' + host,
      'x-login-window': 'attempt',
      cookie: ['CF_Authorization=gate', ...standalone, ...forwarded].join('; '),
    };
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const response = await send('/en/collections/new', {
        method, headers: { ...headers, 'cf-access-jwt-assertion': 'synthetic' },
      });
      assert.equal(response.status, frozen ? 503 : 200);
      if (frozen) assert.equal(response.headers.get('cache-control'), 'no-store');
      if (stage) assert.equal(response.headers.get('x-robots-tag'), 'noindex, nofollow');
    }
    if (stage && access !== 'off') {
      const delivery = await send('/account-claims', { method: 'POST', headers: { ...headers, 'content-type': 'application/jwt' } });
      assert.equal(delivery.status, frozen ? 503 : 200);
      assert.equal(delivery.headers.get('x-robots-tag'), 'noindex, nofollow');
      if (!frozen) assert.equal(delivery.body, '3211|test.signpuddle.org|||https||||||||');
      for (const [path, method] of [['/account-claims', 'GET'], ['/account-claims?x', 'POST'],
        ['/account-claims/', 'POST'], ['/en/account-claims', 'POST'], ['/ACCOUNT-CLAIMS', 'POST']]) {
        assert.equal((await send(path, { method })).status, 403);
      }
    } else {
      const disabled = await send('/account-claims', {
        method: 'POST', headers: { ...headers, 'cf-access-jwt-assertion': 'synthetic' },
      });
      assert.equal(disabled.status, 404);
    }
    const logout = await send('/auth/sign-out', {
      method: 'POST', headers: { ...headers, 'cf-access-jwt-assertion': 'synthetic' },
    });
    assert.equal(logout.status, 200);
    const malformed = await send('/healthz', { headers: {
      ...headers, 'cf-access-jwt-assertion': 'synthetic',
      cookie: '__Host-signpuddle-publication=short; __Host-signpuddle-reassigned=12x' + 'e'.repeat(43),
    } });
    assert.equal(malformed.status, 200);
    assert.doesNotMatch(malformed.body, /__Host-signpuddle/);
    for (const path of paths) {
      const anonymous = await send(path, { headers });
      assert.equal(anonymous.status, stage && access !== 'off' ? 403 : path.startsWith('/oidc') ? 404 : 200);
      if (stage) assert.equal(anonymous.headers.get('x-robots-tag'), 'noindex, nofollow');
      const response = await send(path, {
        headers: { ...headers, 'cf-access-jwt-assertion': 'synthetic' },
        method: path.startsWith('/oidc') ? 'POST' : 'GET',
      });
      assert.equal(response.headers.get('x-robots-tag'), stage ? 'noindex, nofollow' : null);
      if (path.startsWith('/oidc')) assert.equal(response.status, 404);
      else if (path.includes(uuid)) assert.equal(response.body, stage ? 'staging' : 'production');
      else assert.equal(response.body, (stage ? '3201' : '3200') +
        '|' + host + '|' + host + '|192.0.2.33|https||||||' + forwarded.join('; ') + '|attempt|https://' + host);
    }
  }
}

async function request(base, host, path, method = 'GET', headers = {}, body) {
  const req = http.request(base + path, { method, headers: { ...headers, host } });
  req.end(body);
  const [response] = await once(req, 'response');
  const chunks = [];
  for await (const chunk of response) chunks.push(chunk);
  return { status: response.statusCode, headers: new Headers(response.headers), body: Buffer.concat(chunks).toString() };
}

async function availablePort() {
  const reservation = http.createServer().listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const port = reservation.address().port;
  await reservation[Symbol.asyncDispose]();
  return port;
}

test('the claims launcher starts a service-only listener with silent proof rejection', async t => {
  const { root, url } = await release(t);
  await writeFile(root + '/id', '#!/bin/sh\necho svc-signpuddle-test-claims', { mode: 0o755 });
  const port = await availablePort();
  const child = spawn('deploy/start', ['staging', 'claims'], { env: {
    PATH: root + ':' + process.env.PATH, PGPORT: new URL(url('claims')).port,
    PGPASSWORD: 'synthetic', OIDC_CLIENT_SECRET: 'synthetic-service-only-client-secret', SIGNPUDDLE_CLAIMS_PORT: String(port),
  } });
  const closed = once(child, 'close');
  t.after(async () => {
    child.kill();
    await closed;
  });
  let diagnostics = '';
  child.stderr.on('data', data => { diagnostics += data; });
  const lines = createInterface({ input: child.stdout });
  const output = [];
  lines.on('line', line => output.push(line));
  const { value: startup } = await lines[Symbol.asyncIterator]().next();
  assert.equal(startup, 'SignPuddle listening on 127.0.0.1:' + port);
  const base = 'http://127.0.0.1:' + port;
  const headers = { 'x-forwarded-proto': 'https', 'content-type': 'application/jwt', cookie: '__Host-signpuddle=synthetic' };
  for (const [path, method, status] of [['/account-claims', 'POST', 400], ['/auth/sign-in', 'GET', 404]]) {
    const response = await request(base, 'test.signpuddle.org', path, method, headers, method === 'POST' ? 'invalid-proof' : undefined);
    assert.equal(response.status, status);
    assert.equal(response.body, '');
    for (const header of ['set-cookie', 'location', 'signpuddle-claim-receipt']) assert.equal(response.headers.get(header), null);
  }
  child.kill();
  await closed;
  assert.deepEqual(output, [startup]);
  assert.equal(diagnostics.length, 0);
});

test('paired nginx keeps apex reading links anonymous and isolates the www service', async t => {
  const { web, owner, claims, root } = await release(t);
  const { live } = await pairedServices(t, claims);
  const receiver = createClaimReceiver(claims, live.env).listen(0, '127.0.0.1');
  await once(receiver, 'listening');
  t.after(() => receiver.close());
  await owner.query(await readFile('db/demo.sql', 'utf8'));
  const origin = 'https://www.signpuddle.org';
  const env = { SIGNPUDDLE_ORIGIN: origin, OIDC_CLIENT_SECRET: 'synthetic' };
  const seen = [];
  const app = createApp(web, { ...env, MEDIA_ROOT: root });
  const server = http.createServer((req, res) => {
    seen.push(req.headers);
    app(req, res);
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const port = await availablePort();
  const conf = root + '/server.conf';
  await writeFile(conf, execFileSync('deploy/nginx/render', ['production', '--claims'], {
    env: { SIGNPUDDLE_ORIGIN: origin, SIGNPUDDLE_PORT: server.address().port,
      SIGNPUDDLE_CLAIMS_PORT: receiver.address().port, SIGNPUDDLE_ORIGIN_PORT: port },
  }));
  const id = await docker('run', '-d', '--network=host', '-v', conf + ':/etc/nginx/conf.d/default.conf:ro', 'nginx:1.28-alpine');
  t.after(() => docker('rm', '-f', id));
  await docker('exec', id, 'nginx', '-t');
  const base = 'http://127.0.0.1:' + port;
  const apex = (path, method) => request(base, 'signpuddle.org', path, method, {
    cookie: '__Host-signpuddle=abc; __Host-signpuddle-login=xyz; __Host-signpuddle-visit=visit; __Host-signpuddle-reader=reader; __Host-signpuddle-window=attempt; __Host-signpuddle-focus=focus', authorization: 'Bearer private',
    'cf-access-client-secret': 'private', 'x-forwarded-host': 'wrong.test', 'x-login-window': 'attempt',
  });
  const collection = '/pt-BR/collections/00000000-0000-4000-8000-000000000001';
  const entry = collection + '/entries/10000000-0000-4000-8000-000000000001';
  for (const [target, action, message] of [
    [entry, '/media', 'O arquivo é muito grande'],
    [entry.replace('/pt-BR/', '/ar/'), '/media/20000000-0000-4000-8000-000000000001/replace', 'الملف كبير جدًا'],
  ]) {
    const rejected = await request(base, 'www.signpuddle.org', target + action, 'POST', {
      'content-length': '55000000', cookie: '__Host-signpuddle=private',
    });
    assert.equal(rejected.status, 413);
    assert.ok(rejected.body.includes(message));
    assert.match(rejected.body, /PNG.*GIF.*JPEG.*10.*MP4.*50/);
    assert.ok(rejected.body.includes('href="' + target + '"'));
    assert.equal(rejected.headers.get('cache-control'), 'private, no-store');
    assert.match(rejected.headers.get('content-security-policy'), /default-src 'self'/);
    assert.equal(seen.at(-1).cookie, undefined);
    assert.equal(seen.at(-1)['content-length'], undefined);
  }
  for (const path of ['/', '/ar/?country=BR', collection, collection + '/search?q=Flor&mode=exact', entry]) {
    for (const method of ['GET', 'HEAD']) {
      const response = await apex(path, method);
      assert.equal(response.status, 302, path);
      assert.equal(response.headers.get('location'), origin + path);
      assert.equal(response.headers.get('set-cookie'), null);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.equal(seen.at(-1).cookie, undefined);
      assert.equal(seen.at(-1)['x-login-window'], undefined);
      assert.equal(seen.at(-1).authorization, undefined);
      assert.equal(seen.at(-1)['cf-access-client-secret'], undefined);
    }
  }
  for (const path of ['/auth/callback?code=private', '/auth/sign-in', '/signed-out?state=x', '/account-claims',
    '/oidc/backchannel-logout', '/en/drafts', collection + '/entries/new', collection + '/tools/signmaker', entry + '/edit', '/?%63ode=x', '//wrong.test/']) {
    const response = await apex(path);
    assert.equal(response.status, 404, path);
    assert.equal(response.headers.get('location'), null);
  }
  const localized = await apex('/?ui=7');
  assert.equal(localized.headers.get('location'), origin + '/pt-BR/');
  const oldEntry = await apex(entry.slice('/pt-BR'.length) + '?ui=7');
  assert.equal(oldEntry.headers.get('location'), origin + entry);
  assert.equal((await apex('/en/?ui=7')).status, 404);
  for (const query of ['ui=7&ui=8', 'ui=7&code=x', 'ui=bad', 'language=%FF', 'ui=7&language=%FF', 'ui=7&language=%']) {
    const invalid = await apex('/?' + query);
    assert.equal(invalid.status, 404, query);
    assert.equal(invalid.headers.get('location'), null);
  }
  const before = seen.length;
  for (const path of [entry, '/auth/callback', '/auth/sign-out', '/account-claims', '/oidc/backchannel-logout']) {
    const response = await apex(path, 'POST');
    assert.equal(response.status, 405);
    assert.equal(response.headers.get('location'), null);
  }
  for (const host of ['test.signpuddle.org', 'wrong.test', 'www.signpuddle.org:8443']) {
    assert.equal((await request(base, host, '/healthz')).status, 421);
  }
  assert.equal((await request(base, 'www.signpuddle.org', '/oidc/backchannel-logout', 'POST')).status, 404);
  assert.equal(seen.length, before);
  const token = live.sign({
    sub: 'aaaaaaaa-0000-4000-8000-000000000018', claim_id: 'bbbbbbbb-0000-4000-8000-000000000018',
    legacy_username: 'Claim through nginx',
  });
  const post = url => request(url, production.host, '/account-claims', 'POST', { 'content-type': 'application/jwt' }, token);
  const plaintext = await post('http://127.0.0.1:' + receiver.address().port);
  assert.equal(plaintext.status, 404);
  assert.equal(plaintext.headers.get('signpuddle-claim-receipt'), null);
  assert.equal((await owner.query('SELECT FROM claim_bindings')).rowCount, 0);
  const delivery = await post(base);
  assert.equal(delivery.status, 204);
  assert.match(delivery.headers.get('signpuddle-claim-receipt'), /^[A-Za-z0-9_-]{43}$/);
  assert.equal((await owner.query('SELECT FROM claim_bindings')).rowCount, 1);
  assert.equal(seen.length, before);
  const first = await request(base, 'www.signpuddle.org', entry);
  assert.equal(first.status, 200);
  const visit = first.headers.get('set-cookie').split(';')[0];
  assert.match(visit, /^__Host-signpuddle-visit=/);
  const reader = first.headers.get('set-cookie').match(/__Host-signpuddle-reader=[\w-]{43}/)[0];
  const next = await request(base, 'www.signpuddle.org', entry, 'GET', { cookie: visit + '; ' + reader });
  assert.equal(next.status, 200);
  assert.equal(next.headers.get('set-cookie'), null);
  assert.equal(seen.at(-1).host, 'www.signpuddle.org');
  const upstream = 'http://127.0.0.1:' + server.address().port;
  // A stale proxy for another instance must not serve sessions or consume callbacks.
  for (const path of ['/auth/session', '/auth/callback?code=x', '/signed-out', entry]) {
    const stale = await request(upstream, 'test.signpuddle.org', path);
    assert.equal(stale.status, 421);
    assert.equal(stale.headers.get('location'), null);
    assert.equal(stale.headers.get('set-cookie'), null);
  }
  const legacy = await request(upstream, 'signbank.org', '/sp20/canvas.php?ui=7&sgn=42&sid=1');
  assert.equal(legacy.headers.get('location'), origin + entry);
});
