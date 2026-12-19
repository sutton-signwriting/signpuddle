import { createClaimReceiver } from './account-claims.js';
import { failures, monitorFailures } from './monitor.js';
import { createApp } from './app.js';
import { Pool } from 'pg';

const host = '127.0.0.1';
const port = Number(process.env.PORT ?? '3000');
const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  console.error('DATABASE_URL is required');
  process.exit(1);
}
if (!Number.isInteger(port) || port < 0 || port > 65535 || process.env.PORT?.trim() === '') {
  console.error('PORT must be an integer from 0 to 65535');
  process.exit(1);
}

const claims = process.argv[2] === '--claims';
const db = new Pool({
  connectionString,
  connectionTimeoutMillis: 2_000,
  // A client-side timeout can leave a claim's lock wait running past
  // ROLLBACK. Have PostgreSQL cancel the statement before we reuse the client.
  ...(claims ? { statement_timeout: 2_000 } : { query_timeout: 2_000 }),
});
// pg discards failed idle clients. Handle the event so probes can reconnect.
db.on('error', () => {});
const app = claims ? createClaimReceiver(db, process.env, { reconcile: true }) : createApp(db, process.env);
const server = app.listen(port, host, (error) => {
  if (error) {
    console.error('SignPuddle could not start the HTTP listener');
    process.exit(1);
  }
  const address = server.address();
  if (address && typeof address !== 'string') {
    console.log(`SignPuddle listening on ${address.address}:${address.port}`);
  }
});
monitorFailures();
server.prependListener('request', (_request, response) => {
  response.once('finish', () => {
    if (response.statusCode === 403) failures.forbidden++;
    if (response.statusCode === 503) failures.unavailable++;
  });
});
