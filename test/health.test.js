import assert from 'node:assert/strict';
import { test } from 'node:test';
import { docker, startService, waitForPostgres } from '../support/service.js';

test('GET /healthz reports PostgreSQL health over loopback', { timeout: 120_000 }, async (t) => {
  const { container, origin, stop } = await startService(t);

  async function expectHealth(status, body) {
    const response = await fetch(`${origin}/healthz`, {
      signal: AbortSignal.timeout(10_000),
    });
    assert.equal(response.status, status);
    assert.equal(await response.text(), body);
  }

  await expectHealth(200, '{"status":"ok"}');
  await assert.rejects(
    fetch(`${origin.replace('127.0.0.1', '127.0.0.2')}/healthz`, { signal: AbortSignal.timeout(2_000) }),
    (error) => error.cause?.code === 'ECONNREFUSED',
  );

  await docker('stop', '--time', '2', container);
  await expectHealth(503, '{"status":"unavailable"}');

  await docker('start', container);
  await waitForPostgres(container);
  await expectHealth(200, '{"status":"ok"}');

  await stop();
});
