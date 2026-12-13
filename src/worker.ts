import { monitorFailures } from './monitor.js';
import { setTimeout as delay } from 'node:timers/promises';
import { Pool } from 'pg';
import { exportWorker } from './export-worker.js';
import { importWorker } from './import-worker.js';

if (!process.env.DATABASE_URL) throw Error('DATABASE_URL is required');
const db = new Pool({ connectionString: process.env.DATABASE_URL, max: 3, connectionTimeoutMillis: 5000 });
db.on('error', () => {});
const once = process.argv.includes('--once');
if (!once) monitorFailures();
let stopping = false;
process.on('SIGTERM', () => { stopping = true; });
process.on('SIGINT', () => { stopping = true; });
try {
  const work = importWorker(db, process.env);
  const publish = process.env.MEDIA_ROOT && exportWorker(db, process.env.MEDIA_ROOT);
  do {
    const imported = await work();
    const exported = publish && await publish();
    if (!imported && !exported && !once) await delay(1000);
  } while (!once && !stopping);
} catch {
  console.error('Worker unavailable');
  process.exitCode = 1;
} finally {
  await db.end();
}
