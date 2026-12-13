import { setTimeout as delay } from 'node:timers/promises';
import { Pool } from 'pg';
import { importWorker } from './import-worker.js';

if (!process.env.DATABASE_URL) throw Error('DATABASE_URL is required');
const db = new Pool({ connectionString: process.env.DATABASE_URL, max: 3, connectionTimeoutMillis: 5000 });
db.on('error', () => {});
const once = process.argv.includes('--once');
let stopping = false;
process.on('SIGTERM', () => { stopping = true; });
process.on('SIGINT', () => { stopping = true; });
try {
  const work = importWorker(db, process.env);
  do {
    if (!await work() && !once) await delay(1000);
  } while (!once && !stopping);
} catch {
  console.error('Import worker unavailable');
  process.exitCode = 1;
} finally {
  await db.end();
}
