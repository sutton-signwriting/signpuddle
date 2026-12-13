import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { test } from 'node:test';
import { docker } from '../support/service.js';

for (const frozen of [true, false]) test('Tunnel origins isolate projections, enforce Access and rewrite headers, freeze=' + frozen, async t => {
  const root = await mkdtemp('/tmp/nexus-nginx-');
  t.after(() => rm(root, { recursive: true }));
  const uuid = '00000000-0000-4000-8000-000000000001';
  const media = '/' + uuid + '/' + uuid + '/' + uuid + '.gif';
  const entry = '/' + uuid + '/entries.json';
  let config = '';
  for (const instance of ['production', 'staging']) {
    const options = frozen ? ['--freeze'] : [];
    const server = execFileSync('deploy/nginx/render', [instance, ...options], { encoding: 'utf8' });
    // Only Docker's network namespace gets a bridge listener for the test client.
    config += server.replace('listen 127.0.0.1:', 'set_real_ip_from 172.16.0.0/12; listen ');
    for (const path of ['/public' + media, '/exports/live' + entry]) {
      const file = root + '/' + instance + path;
      await mkdir(file.slice(0, file.lastIndexOf('/')), { recursive: true });
      await writeFile(file, instance);
    }
  }
  config += `server {
    listen 127.0.0.1:3100;
    listen 127.0.0.1:3101;
    return 200 "$server_port|$host|$http_x_forwarded_host|$http_x_forwarded_for|$http_x_forwarded_proto|$http_forwarded|$http_x_real_ip|$http_cf_access_client_id|$http_cf_access_client_secret|$http_cf_access_jwt_assertion|$http_cookie|$http_origin";
  }`;
  await writeFile(root + '/server.conf', config);
  const id = await docker('run', '-d', '-p', '127.0.0.1::3181', '-p', '127.0.0.1::3180',
    '-v', root + '/server.conf:/etc/nginx/conf.d/default.conf:ro',
    '-v', root + '/staging:/srv/signpuddle/staging:ro', '-v', root + '/production:/srv/signpuddle/production:ro',
    'nginx:1.28-alpine');
  t.after(() => docker('rm', '-f', id));
  await docker('exec', id, 'nginx', '-t');
  for (const stage of [true, false]) {
    const host = stage ? 'test.signpuddle.org' : 'signpuddle.org';
    const base = 'http://' + await docker('port', id, stage ? '3181' : '3180');
    const paths = ['/healthz', '/assets/example', '/media' + media, '/exports' + entry, '/oidc/backchannel-logout'];
    const headers = {
      'cf-connecting-ip': '192.0.2.33', 'cf-access-client-id': 'id', 'cf-access-client-secret': 'secret',
      'x-forwarded-host': 'wrong.test', 'x-forwarded-proto': 'http', 'x-forwarded-for': '192.0.2.1',
      forwarded: 'for=wrong', 'x-real-ip': 'wrong', origin: 'https://' + host,
      cookie: 'CF_Authorization=gate; __Host-signpuddle=abc; __Host-signpuddle-login=xyz',
    };
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const response = await fetch(base + '/en/collections/new', {
        method, headers: { ...headers, 'cf-access-jwt-assertion': 'synthetic' },
      });
      assert.equal(response.status, frozen ? 503 : 200);
      if (frozen) assert.equal(response.headers.get('cache-control'), 'no-store');
      if (stage) assert.equal(response.headers.get('x-robots-tag'), 'noindex, nofollow');
    }
    const logout = await fetch(base + '/auth/sign-out', {
      method: 'POST', headers: { ...headers, 'cf-access-jwt-assertion': 'synthetic' },
    });
    assert.equal(logout.status, 200);
    for (const path of paths) {
      if (stage) assert.equal((await fetch(base + path, { headers })).status, 403);
      const response = await fetch(base + path, {
        headers: { ...headers, 'cf-access-jwt-assertion': 'synthetic' },
        method: path.startsWith('/oidc') ? 'POST' : 'GET',
      });
      assert.equal(response.headers.get('x-robots-tag'), stage ? 'noindex, nofollow' : null);
      if (path.startsWith('/oidc')) assert.equal(response.status, 404);
      else if (path.includes(uuid)) assert.equal(await response.text(), stage ? 'staging' : 'production');
      else assert.equal(await response.text(), (stage ? '3101' : '3100') +
        '|' + host + '|' + host + '|192.0.2.33|https||||||__Host-signpuddle=abc; __Host-signpuddle-login=xyz|https://' + host);
    }
  }
});
