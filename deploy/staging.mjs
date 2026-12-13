import assert from 'node:assert/strict';
import { createInterface } from 'node:readline/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { browserSmoke } from './smoke.mjs';

const site = 'https://test.signpuddle.org';
const issuer = 'https://login-test.signwriting.org';
const discovery = issuer + '/.well-known/openid-configuration';
const logout = '/oidc/backchannel-logout';
let phase = 'anonymous Access checks';

async function gated(url) {
  const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(10000) });
  await response.body?.cancel();
  const target = new URL(response.headers.get('location') || '/', url);
  const challenge = target.protocol === 'https:' && (target.hostname.endsWith('.cloudflareaccess.com') ||
    (target.origin === new URL(url).origin && target.pathname.startsWith('/cdn-cgi/access/')));
  return [401, 403].includes(response.status) || ([301, 302, 303, 307, 308].includes(response.status) && challenge);
}

async function checkGate() {
  const checks = [discovery, issuer + '/healthz', ...['/', '/healthz', '/auth/sign-in', '/assets/browse.css',
    '/media/', '/exports/', logout].map(path => site + path)];
  let failed = false;
  for (const url of checks) {
    const allowed = await gated(url).catch(() => false);
    console.log(new URL(url).hostname + new URL(url).pathname, allowed ? 'gated' : 'gate unconfirmed');
    if (!allowed) failed = true;
  }
  assert.ok(!failed);
}

async function run(cid) {
  phase = 'interactive setup';
  assert.ok(process.stdin.isTTY && /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(cid));
  const browser = await chromium.launch({ headless: false });
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  async function prompt(message) {
    phase = message;
    await terminal.question(message + ' Press Enter when ready.\n');
  }
  try {
    const page = await browser.newPage({ locale: 'en', serviceWorkers: 'block' });
    async function check(url, status = 200, method = 'GET') {
      const response = await page.request.fetch(url, { method, maxRedirects: 0, timeout: 10000 });
      assert.equal(response.status(), status);
      const robots = response.headers()['x-robots-tag'] || '';
      assert.match(robots, /\bnoindex\b/i);
      if (url.startsWith(site + '/')) assert.match(robots, /\bnofollow\b/i);
      return response;
    }
    async function health(status) {
      phase = 'staging health ' + status;
      const response = await check(site + '/healthz', status);
      assert.match(response.headers()['cache-control'], /no-store/);
      assert.deepEqual(await response.json(), { status: status === 200 ? 'ok' : 'unavailable' });
      console.log(phase, 'passed');
    }
    for (const url of [discovery, site + '/healthz']) {
      await page.goto(url);
      await prompt('Complete Access in Chromium for ' + new URL(url).hostname + '.');
    }
    phase = 'gated issuer and proxy checks';
    const metadata = await (await check(discovery)).json();
    assert.equal(metadata.issuer, issuer);
    assert.equal(new URL(metadata.jwks_uri).origin, issuer);
    const keys = async () => (await (await check(metadata.jwks_uri)).json()).keys;
    const before = await keys();
    assert.ok(before.length);
    await health(200);
    await check(site + logout, 404, 'POST');
    await check(site + '/assets/browse.css');
    const media = await browserSmoke(page, site, cid, async step => {
      if (step === 'login') await prompt('Sign in with the synthetic English account and consent to renewal.');
      if (step === 'restart') {
        const deadline = Date.now() + 610000;
        await prompt('Restart staging web and worker. Prepublish one staging signing key and restart Login staging.');
        await health(200);
        const advertised = await keys();
        const incoming = advertised.filter(k => k.kid && !before.some(old => old.kid === k.kid));
        assert.equal(incoming.length, 1);
        assert.ok(before.every(old => advertised.some(k => k.kid === old.kid && k.n === old.n)));
        await prompt('Promote the new Login staging key, retaining the old keys. Restart Login staging.');
        const current = await keys();
        assert.ok(advertised.every(key => current.some(k => k.kid === key.kid && k.n === key.n)));
        console.log('Waiting for the original ten-minute access token to expire.');
        await delay(Math.max(0, deadline - Date.now()));
      }
      if (step === 'step-up') await prompt('Complete recent sign-in in Chromium.');
      if (step === 'logout') await prompt('Complete Login sign-out in Chromium.');
      phase = 'browser workflow after ' + step;
    });
    for (const path of [media, '/exports/' + cid + '/entries.json']) {
      assert.ok(await gated(site + path));
      await check(site + path);
    }
    try {
      await prompt('Stop only the isolated signpuddle-test PostgreSQL cluster.');
      await health(503);
    } finally {
      await prompt('Start the isolated signpuddle-test PostgreSQL cluster.');
      await health(200);
    }
    console.log('Browser and recovery checks passed. Verify the signer, telemetry and rollback separately.');
  } finally {
    terminal.close();
    await browser.close();
  }
}

try {
  await checkGate();
  if (process.argv[2] !== '--check-gate') await run(process.argv[2]);
} catch {
  console.error('Staging check failed during', phase);
  process.exitCode = 1;
}
