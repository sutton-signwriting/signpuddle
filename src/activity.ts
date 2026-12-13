import { secretFile } from './credentials.js';
import { activityDestination } from './login.js';
import { transaction } from './transaction.js';
import type { Pool } from 'pg';

type Report = { date: string; geographicCode: string; site: string; metric: 'new_signs'; count: number };
type Registration = { issuer: string; site: string; token: string; access?: { id: string; secret: string } };

export async function reportActivity(pool: Pool, registration: Registration, clock = () => new Date()) {
  const { site } = registration;
  const now = clock();
  const today = now.toISOString().slice(0, 10);
  const missingGeography = await transaction(pool, async db => {
    // Serialize rebuilds so an older snapshot cannot overwrite a correction.
    await db.query("SELECT pg_advisory_xact_lock(hashtext('activity rebuild'), hashtext($1))", [site]);
    await db.query(`WITH contributions AS (
      SELECT date, code, metric, 1 AS amount FROM activity_events
      CROSS JOIN LATERAL (VALUES (country), (region)) AS places(code)
      WHERE date < $2 AND code IS NOT NULL
      UNION ALL
      -- Keep previously reported keys even when the last event disappears.
      SELECT date, geographic_code, metric, 0 FROM activity_reports WHERE site=$1 AND date<$2
    )
    INSERT INTO activity_reports AS r (date, geographic_code, site, metric, count)
    SELECT date, code, $1, metric, sum(amount) FROM contributions GROUP BY date, code, metric
    ON CONFLICT (date, geographic_code, site, metric) DO UPDATE SET
      count=excluded.count, generation=r.generation+1, status='pending', attempts=0, next_attempt=now()
      WHERE r.count<>excluded.count`, [site, today]);
    const { rows } = await db.query('SELECT count(*) FROM activity_events WHERE country IS NULL AND date<$1', [today]);
    return Number(rows[0].count);
  });
  const { rows } = await pool.query<Omit<Report, 'count'>>(`SELECT to_char(date,'YYYY-MM-DD') AS date, geographic_code AS "geographicCode",
    site, metric FROM activity_reports
    WHERE site=$1 AND date<$2 AND (status='pending' OR next_attempt<=$3)
    ORDER BY date, geographic_code`, [site, today, now]);
  for (const key of rows) {
    await transaction(pool, async db => {
      // Keep the delivery lock across HTTPS, while allowing a rebuild to advance generation.
      const lock = await db.query('SELECT pg_try_advisory_xact_lock(hashtextextended($1,0)) AS acquired',
        [JSON.stringify(key)]);
      if (!lock.rows[0].acquired) return;
      const values = [site, key.date, key.geographicCode, key.metric];
      const { rows: [current] } = await db.query(`SELECT count::float8, generation, attempts FROM activity_reports
        WHERE site=$1 AND date=$2 AND geographic_code=$3 AND metric=$4 AND (status='pending' OR next_attempt<=$5)`,
        [...values, now]);
      if (!current) return;
      const status = await send(registration, { ...key, count: current.count });
      const delay = Math.min(1440, 2 ** current.attempts) * 60000;
      const retry = status === 'retry' ? new Date(clock().getTime() + delay) : null;
      await db.query(`UPDATE activity_reports SET status=$6, next_attempt=$7, attempts=attempts+1
        WHERE site=$1 AND date=$2 AND geographic_code=$3 AND metric=$4 AND generation=$5`,
        [...values, current.generation, status, retry]);
    });
  }
  const failures = await pool.query(`SELECT status, count(*)::float8 AS total FROM activity_reports
    WHERE site=$1 AND status NOT IN ('delivered','pending') GROUP BY status`, [site]);
  return { missingGeography, failures: Object.fromEntries(failures.rows.map(row => [row.status, row.total])) };
}

async function send({ issuer, token, access }: Registration, report: Report) {
  const { date, geographicCode, site, metric, count } = report;
  const body = JSON.stringify({ date, geographicCode, site, metric, count });
  if (Buffer.byteLength(body) > 4096) return 'request';
  const headers = new Headers({ Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' });
  if (access) {
    headers.set('CF-Access-Client-Id', access.id);
    headers.set('CF-Access-Client-Secret', access.secret);
  }
  try {
    const response = await fetch(issuer + '/api/activity-telemetry', {
      method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(10000),
      headers,
      body,
    });
    await response.body?.cancel();
    if (response.status === 204) return 'delivered';
    if (response.status === 401) return 'credentials';
    if (response.status === 403) return 'site';
    if (response.status === 422) return 'invalid';
    if (response.status === 408 || response.status === 429 || response.status >= 500) return 'retry';
    return 'request';
  } catch {
    return 'retry';
  }
}

export function activityRegistration(env: NodeJS.ProcessEnv) {
  if (env.AUTH_MODE === 'local') return;
  if ((env.AUTH_MODE ?? 'oidc') !== 'oidc' || !env.ACTIVITY_TOKEN_FILE) throw Error('Invalid activity configuration');
  const destination = activityDestination(env);
  const token = secretFile(env.ACTIVITY_TOKEN_FILE).replace(/\r?\n$/, '');
  if (!/^[0-9a-f]{64}$/.test(token) || token === env.OIDC_CLIENT_SECRET) throw Error('Invalid activity token');
  const { CF_ACCESS_CLIENT_ID: id, CF_ACCESS_CLIENT_SECRET: secret } = env;
  if (id === undefined && secret === undefined) return { ...destination, token };
  if (destination.site !== 'test.signpuddle.org' || !id?.trim() || !secret?.trim()) {
    throw Error('Invalid staging Access configuration');
  }
  return { ...destination, token, access: { id, secret } };
}
