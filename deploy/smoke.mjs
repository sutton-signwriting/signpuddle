import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { sample } from '../support/media.js';

async function eventually(check) {
  for (let attempt = 0; attempt < 60; attempt++) {
    if (await check()) return;
    await delay(1000);
  }
  throw Error('Worker result unavailable');
}

// The live operator completes Access and Login in Chromium. Tests supply a
// local issuer and advance the same workflow at the checkpoints below.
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
  await page.locator('#editor [value=save]').click();
  await page.getByText('Draft saved', { exact: true }).waitFor();
  await checkpoint('restart');
  // An expired token without renewal yields 401 here. Never follow a fresh login.
  assert.equal((await get(session)).status(), 200);
  await page.goto(session);
  await page.locator('form[action="/auth/step-up"] button').click();
  await checkpoint('step-up');
  await page.getByText('Recent sign-in confirmed.', { exact: true }).waitFor();
  assert.equal((await page.goto(create)).status(), 200);
  assert.equal(await page.locator('#editor [name=terms]').inputValue(), term);
  assert.equal(await page.locator('#editor [name=sign]').inputValue(), sign);
  await page.locator('#editor [value=publish]').click();
  await page.getByRole('heading', { name: term }).waitFor();

  const bytes = sample('png');
  const attach = page.locator('form[action$="/media"]');
  await attach.locator('input[type=file]').setInputFiles({ name: 'smoke.png', mimeType: 'image/png', buffer: bytes });
  await attach.locator('button').click();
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
  await page.locator('form[enctype] button').click();
  const path = await page.locator('main a[href*="/imports/"]').getAttribute('href');
  await checkpoint('preview');
  await eventually(async () => {
    await page.goto(origin + path);
    return page.locator('[value=approve]').isVisible();
  });
  await page.getByText(imported, { exact: true }).waitFor();
  await page.locator('[value=approve]').click();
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
    return entries.some(e => e.terms.includes(term) && e.media.length === 1) &&
      entries.some(e => e.terms.includes(imported));
  });
  await page.goto(session);
  await page.locator('form[action="/auth/sign-out"] button').click();
  await checkpoint('logout');
  await page.waitForURL(origin + '/en/');
  assert.equal((await get(session)).status(), 401);
  return media;
}
