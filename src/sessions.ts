import { createHash, randomBytes } from 'node:crypto';
import { parseCookie } from 'cookie';
import type { Request } from 'express';
import type { Pool } from 'pg';
import { locales, type Locale } from './catalogs/v1/index.js';
import type { exchange, Login } from './login.js';

export const sessionName = '__Host-signpuddle';
export const digest = (value: string) => createHash('sha256').update(value).digest();

function handle(req: Request) {
  const value = parseCookie(req.headers.cookie ?? '')[sessionName];
  return value && /^[\w-]{43}$/.test(value) ? value : undefined;
}

function preferredLocale(value = 'en') {
  const tag = value.toLowerCase();
  return locales.find(locale => locale.toLowerCase() === tag) ??
    locales.find(locale => locale === tag.split('-')[0]) ?? 'en';
}

function interactive(req: Request) {
  if (req.method === 'HEAD') return false;
  return !['purpose', 'sec-purpose', 'x-moz'].some(header => req.get(header)?.includes('prefetch'));
}

const matchesSession = `
  s.handle_digest = $1 AND s.principal_id = p.id AND p.issuer = $2 AND s.client_id = $3
`;

export class Sessions {
  constructor(private db: Pool, private login: Login) {}

  async open(req: Request, authorization: Awaited<ReturnType<typeof exchange>>) {
    const { sub, sid, authTime, accessToken, expiresAt } = authorization;
    const locale = preferredLocale(authorization.locale);
    const previous = handle(req);
    const value = randomBytes(32).toString('base64url');
    const result = await this.db.query(`
      WITH principal AS (
        INSERT INTO principals (issuer, subject, locale) VALUES ($1, $2, $3)
        ON CONFLICT (issuer, subject) DO UPDATE SET locale = excluded.locale RETURNING id
      ), retired AS (
        DELETE FROM partner_sessions WHERE handle_digest = $4 OR access_expires_at <= $5
      )
      INSERT INTO partner_sessions
        (handle_digest, principal_id, client_id, sid, signed_in_at, last_activity, access_token, access_expires_at)
      SELECT $6, id, $7, $8, to_timestamp($9), $5, $10, to_timestamp($11) FROM principal
      WHERE clock_timestamp() < least(to_timestamp($11), to_timestamp($9) + interval '8 hours')
    `, [this.login.issuer, sub, locale, previous && digest(previous), new Date(Date.now()),
      digest(value), this.login.clientId, sid, authTime, accessToken, expiresAt]);
    if (!result.rowCount) throw Error('Expired Login authorization');
    return { value, locale };
  }

  logoutToken(req: Request) {
    const value = handle(req);
    return value && digest('sign-out:' + value).toString('base64url');
  }

  private binding(value: string) {
    return [digest(value), this.login.issuer, this.login.clientId];
  }

  async close(req: Request) {
    const value = handle(req);
    if (!value) return;
    await this.db.query(`
      DELETE FROM partner_sessions s USING principals p WHERE ${matchesSession}
    `, this.binding(value));
  }

  async use(req: Request) {
    const value = handle(req);
    if (!value) return;
    const touch = interactive(req);
    // Materialize the locked row before sampling the database clock. Either
    // the application or database clock can disallow an expired session.
    const { rows } = await this.db.query<{ id: string; locale: Locale }>(`
      WITH selected AS MATERIALIZED (
        SELECT s.id, s.principal_id, p.locale,
          least(s.access_expires_at, s.signed_in_at + interval '8 hours',
            s.last_activity + interval '2 hours') AS deadline
        FROM partner_sessions s, principals p
        WHERE ${matchesSession}
        ${touch ? 'FOR UPDATE OF s' : ''}
      ), live AS (
        SELECT * FROM selected WHERE greatest(clock_timestamp(), $4::timestamptz) < deadline
      )
      ${touch ? `UPDATE partner_sessions s SET last_activity = greatest(last_activity, clock_timestamp(), $4)
        FROM live WHERE s.id = live.id RETURNING live.principal_id AS id, live.locale`
        : 'SELECT principal_id AS id, locale FROM live'}
    `, [...this.binding(value), new Date(Date.now())]);
    return rows[0];
  }
}
