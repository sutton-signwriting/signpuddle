import express from 'express';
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

const db = new Pool({
  connectionString,
  connectionTimeoutMillis: 2_000,
  query_timeout: 2_000,
});
// pg discards failed idle clients. Handle the event so probes can reconnect.
db.on('error', () => {});
const app = express();

app.set('trust proxy', host);
app.disable('etag');

app.get('/healthz', async (_request, response) => {
  response.set('Cache-Control', 'no-store');
  try {
    await db.query('SELECT 1');
  } catch {
    response.status(503).json({ status: 'unavailable' });
    return;
  }
  response.status(200).json({ status: 'ok' });
});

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
