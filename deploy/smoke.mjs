import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { sample } from '../support/media.js';
import { clickAndNavigate } from '../support/navigation.js';

export function stagingAccessRequired(env, argument) {
  return env.CF_ACCESS_REQUIRED === '1' || argument === '--check-gate';
}

export function accessChallenge(url, response) {
  const target = new URL(response.headers.get('location') || '/', url);
  const challenge = target.protocol === 'https:' && (target.hostname.endsWith('.cloudflareaccess.com') ||
    (target.origin === new URL(url).origin && target.pathname.startsWith('/cdn-cgi/access/')));
  return [301, 302, 303, 307, 308].includes(response.status) && challenge;
}

async function eventually(check) {
  for (let attempt = 0; attempt < 60; attempt++) {
    if (await check()) return;
    await delay(1000);
  }
  throw Error('Worker result unavailable');
}

// The operator completes Login in Chromium. Tests supply a local issuer
// and advance the same workflow at the checkpoints below.
export async function browserSmoke(page, origin, cid, checkpoint) {
  const collection = origin + '/en/collections/' + cid;
  const create = collection + '/entries/new';
  const session = origin + '/auth/session';
  const term = 'Synthetic ' + randomUUID();
  const sign = 'L520x520S10000490x490';
  const get = url => page.request.get(url, { maxRedirects: 0, timeout: 10000 });
  await page.goto(origin + '/auth/sign-in?returnTo=/en/');
  await checkpoint('login');
  await page.waitForURL(origin + '/en/');
  assert.equal((await get(session)).status(), 200);
  assert.equal((await page.goto(create)).status(), 200);
  assert.equal(await page.locator('#discard [name=draft]').inputValue(), '');
  await page.locator('#editor [name=terms]').fill(term);
  await page.locator('#editor [name=sign]').fill(sign);
  await clickAndNavigate(page.locator('#editor [value=save]'));
  await page.getByText('Draft saved', { exact: true }).waitFor();
  await checkpoint('restart');
  // An expired token without renewal yields 401 here. Never follow a fresh login.
  assert.equal((await get(session)).status(), 200);
  async function signOut(tab) {
    await tab.goto(session);
    await tab.locator('form[action="/auth/sign-out"] button').click();
    await checkpoint('logout');
    await tab.waitForURL(origin + '/en/');
    assert.equal((await get(session)).status(), 401);
  }

  // End the session in a second tab, then deposit the still-open form.
  const other = await page.context().newPage();
  await signOut(other);
  await other.close();
  const late = 'Recovered ' + randomUUID();
  await page.locator('#editor [name=text]').fill(late);
  await clickAndNavigate(page.locator('#editor [value=publish]'));
  assert.ok(!(await page.content()).includes(late));
  await page.locator('a[href^="/auth/sign-in"]').click();
  await checkpoint('login');
  await page.waitForURL(create);
  assert.equal(await page.locator('#editor [name=text]').inputValue(), '');
  await page.getByText(late, { exact: true }).waitFor();
  await clickAndNavigate(page.locator('[value=restore]'));
  assert.equal(await page.locator('#editor [name=text]').inputValue(), late);
  await page.goto(session);
  await page.getByText('Technical details', { exact: true }).click();
  await page.locator('form[action="/auth/step-up"] button').click();
  await checkpoint('step-up');
  await page.getByText('Recent sign-in confirmed.', { exact: true }).waitFor();
  assert.equal((await page.goto(create)).status(), 200);
  assert.equal(await page.locator('#editor [name=terms]').inputValue(), term);
  assert.equal(await page.locator('#editor [name=sign]').inputValue(), sign);
  await clickAndNavigate(page.locator('#editor [value=publish]'));
  await page.getByRole('heading', { name: term }).waitFor();

  const bytes = sample('png');
  const attach = page.locator('form[action$="/media"]');
  await attach.locator('input[type=file]').setInputFiles({ name: 'smoke.png', mimeType: 'image/png', buffer: bytes });
  await clickAndNavigate(attach.locator('button'));
  const media = await page.locator('figure a[href^="/media/"]').getAttribute('href');
  const response = await get(origin + media);
  assert.equal(response.status(), 200);
  assert.ok(bytes.equals(await response.body()));

  const imported = term + ' imported';
  const upload = JSON.stringify({ version: 1, collection: cid, encoding: 'FSW', entries: [{ sign, terms: [imported] }] });
  await page.goto(collection + '/imports');
  await page.locator('[name=format]').selectOption('json');
  await page.locator('[name=file]').setInputFiles({
    name: 'smoke.json', mimeType: 'application/json', buffer: Buffer.from(upload),
  });
  await clickAndNavigate(page.locator('form[enctype] button'));
  const path = await page.locator('main a[href*="/imports/"]').getAttribute('href');
  await checkpoint('preview');
  await eventually(async () => {
    await page.goto(origin + path);
    return page.locator('[value=approve]').isVisible();
  });
  await page.getByText(imported, { exact: true }).waitFor();
  await clickAndNavigate(page.locator('[value=approve]'));
  await checkpoint('apply');
  await eventually(async () => {
    await page.goto(origin + path);
    return page.getByText('Import complete', { exact: true }).isVisible();
  });
  const base = origin + '/exports/' + cid + '/';
  await eventually(async () => {
    const manifest = await get(base + 'manifest.json');
    if (manifest.status() === 404) return false;
    const expected = (await manifest.json()).files['entries.json'].sha256;
    const json = await get(base + 'entries.json');
    if (createHash('sha256').update(await json.body()).digest('hex') !== expected) return false;
    const entries = (await json.json()).entries;
    return entries.some(e => e.terms.includes(term) && e.text === late && e.media.length === 1) &&
      entries.some(e => e.terms.includes(imported));
  });
  await signOut(page);
  return media;
}
