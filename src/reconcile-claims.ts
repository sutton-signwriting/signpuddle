import { Pool } from 'pg';
import { claimRegistration } from './account-claims.js';
import { backfill } from './legacy-claims.js';

try {
  const { login } = claimRegistration(process.env);
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString || process.argv.length !== 2) throw Error();
  const pool = new Pool({ connectionString, max: 1, connectionTimeoutMillis: 5000 });
  pool.on('error', () => {});
  try {
    console.log(JSON.stringify(await backfill(pool, login.issuer)));
  } finally {
    await pool.end();
  }
} catch {
  console.error('Account Claim reconciliation unavailable');
  process.exitCode = 1;
}
