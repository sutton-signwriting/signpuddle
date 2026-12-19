import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

const exec = promisify(execFile);

export async function docker(...args) {
  const { stdout } = await exec('docker', args, { timeout: 60_000 });
  return stdout.trim();
}

export async function waitForPostgres(container) {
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

export async function startDatabase(t) {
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

  const ownerUrl = `postgres://postgres:synthetic-admin-password@127.0.0.1:${dbPort}/health_test`;
  const webUrl = `postgres://health_probe:synthetic-probe-password@127.0.0.1:${dbPort}/health_test`;
  return { ownerUrl, container, webUrl };
}

export async function grantVisits(owner) {
  await owner.query('GRANT SELECT, INSERT, DELETE, UPDATE (entries) ON visit_bookmarks TO health_probe');
}

export async function startService(t) {
  const { container, ownerUrl, webUrl } = await startDatabase(t);
  const service = spawn(process.execPath, ['dist/server.js'], {
    env: {
      PORT: '0',
      DATABASE_URL: webUrl,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const closed = once(service, 'close');
  async function shutdown() {
    if (!service.killed) service.kill();
    await closed;
  }
  t.after(shutdown);
  let diagnostics = '';
  service.stderr.setEncoding('utf8').on('data', (chunk) => { diagnostics += chunk; });

  const lines = createInterface({ input: service.stdout });
  const { value: startup } = await lines[Symbol.asyncIterator]().next();
  const address = /^SignPuddle listening on 127\.0\.0\.1:(\d+)$/.exec(startup ?? '');
  assert.ok(address, 'Expected the service to listen on IPv4 loopback');

  return {
    container, ownerUrl, origin: `http://127.0.0.1:${address[1]}`,
    async stop() {
      await shutdown();
      assert.equal(diagnostics.length, 0, 'Service should emit no connection details');
    },
  };
}
