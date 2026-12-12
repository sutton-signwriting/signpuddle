import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

const exec = promisify(execFile);

async function docker(...args) {
  const { stdout } = await exec('docker', args, { timeout: 60_000 });
  return stdout.trim();
}

async function waitForPostgres(container) {
  for (let attempt = 0; attempt < 40; attempt++) {
    try {
      await docker('exec', container, 'pg_isready', '-h', '127.0.0.1');
      return;
    } catch {
      await delay(250);
    }
  }
  assert.fail('Disposable PostgreSQL did not become ready');
}

test('GET /healthz reports PostgreSQL health over loopback', { timeout: 120_000 }, async (t) => {
  // Docker can reassign a dynamically published port when a container restarts.
  const reservation = createServer().listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const { port: dbPort } = reservation.address();
  await promisify(reservation.close.bind(reservation))();

  const container = await docker(
    'run', '--detach', '--publish', `127.0.0.1:${dbPort}:5432`,
    '--env', 'POSTGRES_DB=health_test',
    '--env', 'POSTGRES_PASSWORD=synthetic-admin-password',
    'postgres:17',
  );
  t.after(() => docker('rm', '--force', '--volumes', container));
  await waitForPostgres(container);
  await docker(
    'exec', container, 'psql', '-X', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'health_test',
    '-c', "CREATE ROLE health_probe LOGIN PASSWORD 'synthetic-probe-password'",
    '-c', 'REVOKE CONNECT ON DATABASE health_test FROM PUBLIC',
    '-c', 'GRANT CONNECT ON DATABASE health_test TO health_probe',
  );

  const service = spawn(process.execPath, ['dist/server.js'], {
    env: {
      PORT: '0',
      DATABASE_URL: `postgres://health_probe:synthetic-probe-password@127.0.0.1:${dbPort}/health_test`,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const closed = once(service, 'close');
  t.after(async () => {
    service.kill();
    await closed;
  });
  let diagnostics = '';
  service.stderr.setEncoding('utf8').on('data', (chunk) => { diagnostics += chunk; });

  const lines = createInterface({ input: service.stdout });
  const { value: startup } = await lines[Symbol.asyncIterator]().next();
  const address = /^SignPuddle listening on 127\.0\.0\.1:(\d+)$/.exec(startup ?? '');
  assert.ok(address, 'Expected the service to listen on IPv4 loopback');

  async function expectHealth(status, body) {
    const response = await fetch(`http://127.0.0.1:${address[1]}/healthz`, {
      signal: AbortSignal.timeout(10_000),
    });
    assert.equal(response.status, status);
    assert.equal(await response.text(), body);
  }

  await expectHealth(200, '{"status":"ok"}');
  await assert.rejects(
    fetch(`http://127.0.0.2:${address[1]}/healthz`, { signal: AbortSignal.timeout(2_000) }),
    (error) => error.cause?.code === 'ECONNREFUSED',
  );

  await docker('stop', '--time', '2', container);
  await expectHealth(503, '{"status":"unavailable"}');

  await docker('start', container);
  await waitForPostgres(container);
  await expectHealth(200, '{"status":"ok"}');

  service.kill();
  await closed;
  assert.ok(diagnostics.length === 0, 'Health checks should emit no connection details');
});
