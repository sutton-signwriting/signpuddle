import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { Pool } from 'pg';
import { docker, startDatabase } from './service.js';

export const releaseRoles = ['owner', 'web', 'worker', 'activity', 'claims'];

export async function release(t) {
  const pools = [];
  t.after(() => Promise.all(pools.map(db => db.end())));
  const { ownerUrl, container } = await startDatabase(t);
  const sql = (...args) => docker('exec', container, 'psql', '-X', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', ...args);
  for (const role of releaseRoles) {
    await sql('-c', `CREATE ROLE signpuddle_test_${role} LOGIN PASSWORD 'synthetic'`);
  }
  await sql('-c', 'CREATE DATABASE signpuddle_test OWNER signpuddle_test_owner');
  const url = role => `postgres://signpuddle_test_${role}:synthetic@127.0.0.1:${new URL(ownerUrl).port}/signpuddle_test`;
  await docker('exec', container, 'mkdir', '/tmp/deploy', '/tmp/db');
  await docker('cp', 'deploy/runtime.sql', container + ':/tmp/deploy/runtime.sql');
  await docker('cp', 'db/claim-grants.sql', container + ':/tmp/db/claim-grants.sql');
  for (let i = 0; i < 2; i++) {
    execFileSync(process.execPath, ['dist/migrate.js'], { env: { DATABASE_URL: url('owner') } });
    await sql('-d', 'signpuddle_test', '-c', 'SET ROLE signpuddle_test_owner', '-f', '/tmp/deploy/runtime.sql');
  }
  const pool = role => {
    const db = new Pool({ connectionString: url(role) });
    pools.push(db);
    return db;
  };
  const root = await mkdtemp('/tmp/puddle-release-');
  t.after(() => rm(root, { recursive: true }));
  return { owner: pool('owner'), web: pool('web'), worker: pool('worker'), activity: pool('activity'), claims: pool('claims'), root, container, sql, url };
}
