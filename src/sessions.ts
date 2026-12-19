import { failures } from './monitor.js';
import { randomBytes, randomUUID } from 'node:crypto';
import { covers, siteGrants } from './policy.js';
import { fetchUserInfo, tokenRevocation, WWWAuthenticateChallengeError } from 'openid-client';
import {
  AuthorizationRequired, ConfirmationRequired, SessionEnded, SessionStore, deadline, digest, handle,
  interactive, needsRecent, recent, seconds, type Activity, type Actor, type Change, type PendingSave, type WriteCheck,
} from './session-store.js';
import type { Request } from 'express';
import type { Pool, PoolClient } from 'pg';
import { locales, type Locale } from './catalogs/v1/index.js';
import { credentials } from './credentials.js';
import { defaultLimits, rememberedLimits, renew, type exchange, type Login } from './login.js';

function preferredLocale(value = 'en') {
  const tag = value.toLowerCase();
  return locales.find(locale => locale.toLowerCase() === tag) ??
    locales.find(locale => locale === tag.split('-')[0]) ?? 'en';
}

const matchesSession = `
  s.handle_digest = $1 AND s.principal_id = p.id AND p.issuer = $2 AND s.client_id = $3
`;

type Authorization = Awaited<ReturnType<typeof exchange>>;
interface SessionRow {
  id: string;
  principal_id: string;
  subject: string;
  locale: Locale;
  sid: string;
  additional_sids: string[];
  signed_in_at: Date;
  remembered: boolean;
  recent_auth_time: Date | null;
  authorization_revision: number;
  last_activity: Date;
  first_activity: Date | null;
  access_token: string;
  access_expires_at: Date;
  refresh_ciphertext: Buffer | null;
  save_entry: string | null;
  save_path: string | null;
  save_confirmation: string | null;
  save_expires_at: Date | null;
}

async function liveTime(db: PoolClient, id: string, final = false) {
  const { rows: [clock] } = await db.query(
    `SELECT clock_timestamp() AS time FROM partner_session_status
     WHERE session_id=$1 AND closing_at IS NULL ${final ? 'FOR SHARE' : ''}`, [id]);
  if (!clock) return;
  return Math.max(seconds(clock.time), Math.floor(Date.now() / 1000));
}

// Take this lock before any session row lock. The next statement gets a
// fresh snapshot after a concurrent logout or authorization commits.
async function lockSid(db: PoolClient, sid: string) {
  await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [sid]);
}

type GrantCache = { site: string; subject: string; grants: ReturnType<typeof siteGrants>; expiresAt: number };

export class Sessions extends SessionStore {
  constructor(db: Pool, private login: Login) { super(db); }

  private async actorSession(actor: Actor, db?: PoolClient) {
    const { rows: [row] } = await (db ?? this.db).query<SessionRow & { grant_cache: GrantCache | null }>(`
      SELECT s.*, p.subject, st.grant_cache FROM partner_sessions s
      JOIN principals p ON s.principal_id=p.id JOIN partner_session_status st ON st.session_id=s.id
      WHERE s.id=$1 AND s.principal_id=$2 AND p.issuer=$3 AND s.client_id=$4 AND st.closing_at IS NULL
      ${db ? 'FOR UPDATE OF s' : ''}
    `, [actor.sessionId, actor.id, this.login.issuer, this.login.clientId]);
    if (!row || Math.floor(Date.now() / 1000) >= deadline(row)) throw new SessionEnded();
    if (Date.now() >= row.access_expires_at.getTime()) throw new AuthorizationRequired();
    return row;
  }

  private async currentGrants(row: SessionRow) {
    try {
      const configuration = await this.login.configuration();
      const profile = await fetchUserInfo(configuration, row.access_token, row.subject);
      return siteGrants(profile.site_grants, this.login.site);
    } catch (error) {
      failures.grantChecks++;
      if (error instanceof WWWAuthenticateChallengeError && error.status === 401 &&
          error.cause.some(c => c.scheme === 'bearer' && c.parameters.error === 'invalid_token')) {
        throw new AuthorizationRequired();
      }
      throw error;
    }
  }

  async canCreateAndRecover(actor: Actor) {
    return covers(await this.readSiteGrants(actor), 'admin');
  }

  private async readSiteGrants(actor: Actor) {
    const row = await this.actorSession(actor);
    const { site } = this.login;
    const { subject, grant_cache: cache } = row;
    const at = Math.floor(Date.now() / 1000);
    if (cache?.subject === subject && cache.site === site && at < cache.expiresAt) return cache.grants;
    const expiresAt = Math.min(at + 45, deadline(row), seconds(row.access_expires_at));
    const grants = await this.currentGrants(row);
    return this.transaction(async db => {
      const live = await this.actorSession(actor, db);
      if (live.access_token !== row.access_token || live.subject !== subject) throw new SessionEnded();
      const saved = await db.query(`UPDATE partner_session_status SET grant_cache=$2
        WHERE session_id=$1 AND closing_at IS NULL`, [row.id, { site, subject, grants, expiresAt }]);
      if (!saved.rowCount || Date.now() >= expiresAt * 1000) throw new SessionEnded();
      return grants;
    });
  }

  async write<T>(actor: Actor, check: WriteCheck, change: Change<T>, client?: PoolClient) {
    if (client && check !== 'ordinary') throw new Error('External checks must precede the transaction');
    const checked = await this.actorSession(actor, client);
    if (needsRecent(check) && !recent(checked.recent_auth_time, Math.floor(Date.now() / 1000))) throw new ConfirmationRequired();
    // UserInfo must not hold session or Collection locks. Bind its result to
    // the very same identity and credential when we reacquire the session.
    const grants = check === 'site' || check === 'privileged' ? await this.currentGrants(checked) : [];
    return this.transaction(async db => {
      const live = client ? checked : await this.actorSession(actor, db);
      if (live.subject !== checked.subject || live.access_token !== checked.access_token) throw new SessionEnded();
      async function confirm(final: boolean) {
        const at = await liveTime(db, live.id, final);
        if (at === undefined || at >= deadline(live)) throw new SessionEnded();
        if (at >= seconds(live.access_expires_at)) throw new AuthorizationRequired();
        if (needsRecent(check) && !recent(live.recent_auth_time, at)) throw new ConfirmationRequired();
      }
      await confirm(false);
      const result = await change(db, {
        authorizationRevision: live.authorization_revision,
        lookup: needsRecent(check) ? this.login.lookup?.(live.access_token) : undefined,
        mode: 'oidc', grants, canCreateAndRecover: covers(grants, 'admin'), issuer: this.login.issuer,
      }, () => confirm(false));
      await confirm(true);
      return result;
    }, client);
  }

  private sidBinding(sub: string, sid: string) {
    return [this.login.issuer, this.login.clientId, sub, sid];
  }

  private async lockAndCheckSid(db: PoolClient, { sub, sid }: Authorization) {
    await lockSid(db, sid);
    const ended = await db.query(`
      SELECT 1 FROM partner_ended_sessions
      WHERE issuer=$1 AND client_id=$2 AND subject=$3 AND sid=$4 AND expires_at > clock_timestamp()
    `, this.sidBinding(sub, sid));
    return !ended.rowCount;
  }

  async signInInitiator(req: Request, path: string, save: boolean) {
    const value = handle(req);
    const current = value && await this.liveSnapshot(value);
    const sessionId = current ? current.row.id : undefined;
    const actor = current && current.at < seconds(current.row.access_expires_at) ? current.row.principal_id : undefined;
    return { actor, sessionId, binding: digest(JSON.stringify(save ? [value, sessionId, path, 'save'] : [value, sessionId, path])) };
  }

  async open(req: Request, authorization: Authorization, expires: Date, sessionId?: string, pending?: PendingSave,
    windowState?: Buffer) {
    const { sub, sid, authTime, accessToken, expiresAt, remembered, absolute } = authorization;
    const locale = preferredLocale(authorization.locale);
    const id = randomUUID();
    const ciphertext = authorization.refreshToken && credentials(this.login, id, sub).seal(authorization.refreshToken);
    const previous = handle(req);
    const value = randomBytes(32).toString('base64url');
    return this.transaction(async db => {
      if (!await this.lockAndCheckSid(db, authorization)) return;
      // Logout or another sign-in can win while the issuer is answering UserInfo.
      if (sessionId && (!previous || (await this.liveSnapshot(previous, db))?.row.id !== sessionId)) return;
      // Dismissal or a competing window may have won during exchange.
      if (windowState && !(await db.query(`DELETE FROM login_windows
        WHERE state_digest=$1 AND expires_at > clock_timestamp()`, [windowState])).rowCount) return;
      const result = await db.query(`
        WITH principal AS (
          INSERT INTO principals (issuer, subject, locale) VALUES ($1, $2, $3)
          ON CONFLICT (issuer, subject) DO UPDATE SET locale = excluded.locale RETURNING id
        ), retired AS (
          UPDATE partner_session_status st SET closing_at = clock_timestamp()
          FROM partner_sessions s, principals p WHERE s.handle_digest = $4 AND s.id = st.session_id
            AND p.id = s.principal_id AND p.issuer = $1 AND s.client_id = $7 AND st.closing_at IS NULL
        ), opened AS (
          INSERT INTO partner_sessions
            (handle_digest, principal_id, client_id, sid, signed_in_at, last_activity,
              access_token, access_expires_at, remembered, id, refresh_ciphertext,
              save_entry, save_path, save_confirmation, save_expires_at)
          SELECT $6, id, $7, $8, to_timestamp($9), $5, $10, to_timestamp($11), $12, $14, $15,
            $17, $18, $19, $20 FROM principal
          WHERE clock_timestamp() < least(to_timestamp($11), to_timestamp($13), $16::timestamptz) RETURNING id
        )
        INSERT INTO partner_session_status (session_id) SELECT id FROM opened
      `, [this.login.issuer, sub, locale, previous && digest(previous), new Date(Date.now()),
        digest(value), this.login.clientId, sid, authTime, accessToken, expiresAt, remembered, absolute, id, ciphertext, expires,
        pending?.entry, pending?.path, pending && randomUUID(), pending?.expires]);
      if (!result.rowCount || (expires && Date.now() >= expires.getTime())) throw new AuthorizationRequired();
      return { value, locale, maxAge: remembered ? absolute * 1000 - Date.now() : undefined };
    });
  }

  private binding(value: string) {
    return [digest(value), this.login.issuer, this.login.clientId];
  }

  async end(sub: string, sid: string) {
    const binding = this.sidBinding(sub, sid);
    await this.transaction(async db => {
      await lockSid(db, sid);
      await db.query(`
        DELETE FROM partner_sessions s USING principals p
        WHERE s.principal_id=p.id AND p.issuer=$1 AND s.client_id=$2 AND p.subject=$3
          AND (s.sid=$4 OR $4=ANY(s.additional_sids))
      `, binding);
      await db.query(`
        INSERT INTO partner_ended_sessions (issuer, client_id, subject, sid, expires_at)
        VALUES ($1, $2, $3, $4, clock_timestamp() + interval '10 minutes')
        ON CONFLICT (issuer, client_id, subject, sid) DO UPDATE SET expires_at=excluded.expires_at
      `, binding);
    });
  }

  async close(req: Request) {
    const value = handle(req);
    if (!value) return;
    const { rows: [closing] } = await this.db.query(`
      UPDATE partner_session_status st SET closing_at = clock_timestamp()
      FROM partner_sessions s, principals p WHERE ${matchesSession} AND st.session_id = s.id
      RETURNING st.session_id
    `, this.binding(value));
    if (closing) await this.revoke(closing.session_id);
  }

  private async revoke(id: string) {
    await this.transaction(async db => {
      const { rows: [row] } = await db.query<SessionRow>(`
        SELECT s.id, s.refresh_ciphertext, p.subject
        FROM partner_sessions s JOIN principals p ON s.principal_id=p.id
        JOIN partner_session_status st ON st.session_id=s.id
        WHERE s.id=$1 AND p.issuer=$2 AND s.client_id=$3 AND st.closing_at IS NOT NULL
        FOR UPDATE OF s SKIP LOCKED
      `, [id, this.login.issuer, this.login.clientId]);
      if (!row) return;
      if (row.refresh_ciphertext) {
        try {
          const token = credentials(this.login, id, row.subject).open(row.refresh_ciphertext);
          await tokenRevocation(await this.login.configuration(), token, { token_type_hint: 'refresh_token' });
        } catch {
          // Retain the disabled credential and move it behind other pending attempts.
          await db.query('UPDATE partner_session_status SET closing_at=clock_timestamp() WHERE session_id=$1', [id]);
          return;
        }
      }
      await db.query('DELETE FROM partner_sessions WHERE id=$1', [id]);
    });
  }

  async retryClosures() {
    if (this.db.ending || this.db.ended) return;
    try {
      if (this.login.lookup) await this.db.query('DELETE FROM partner_choices WHERE expires_at <= now()');
      await this.db.query('DELETE FROM partner_ended_sessions WHERE expires_at <= now()');
      await this.db.query(`
        WITH expired AS (
          SELECT s.id FROM partner_sessions s JOIN principals p ON s.principal_id=p.id
          JOIN partner_session_status st ON st.session_id=s.id
          WHERE p.issuer=$1 AND s.client_id=$2 AND st.closing_at IS NULL
            AND least(s.signed_in_at + make_interval(secs => CASE WHEN remembered THEN $3::int ELSE $4::int END),
              s.last_activity + make_interval(secs => CASE WHEN remembered THEN $5::int ELSE $6::int END)) <= now()
          LIMIT 50 FOR UPDATE OF s SKIP LOCKED
        )
        UPDATE partner_session_status SET closing_at=clock_timestamp() FROM expired WHERE session_id=expired.id
      `, [this.login.issuer, this.login.clientId, rememberedLimits.absolute, defaultLimits.absolute,
        rememberedLimits.idle, defaultLimits.idle]);
      const { rows } = await this.db.query(`
        SELECT st.session_id FROM partner_session_status st
        JOIN partner_sessions s ON s.id=st.session_id JOIN principals p ON s.principal_id=p.id
        WHERE st.closing_at IS NOT NULL AND p.issuer=$1 AND s.client_id=$2
        ORDER BY st.closing_at LIMIT 50
      `, [this.login.issuer, this.login.clientId]);
      for (const row of rows) await this.revoke(row.session_id);
    } catch {
      console.error('Session cleanup unavailable');
    }
    setTimeout(() => this.retryClosures(), 60_000).unref();
  }

  private async liveSnapshot(value: string, lock?: PoolClient) {
    const { rows: [row] } = await (lock ?? this.db).query<SessionRow & { at: Date }>(`
      SELECT s.id, s.principal_id, p.locale, s.signed_in_at, s.remembered, s.last_activity,
        s.access_expires_at, s.recent_auth_time, s.authorization_revision, clock_timestamp() AS at
      FROM partner_sessions s JOIN partner_session_status st ON st.session_id=s.id, principals p
      WHERE ${matchesSession} AND st.closing_at IS NULL
      ${lock ? 'FOR UPDATE OF st' : ''}
    `, this.binding(value));
    if (!row) return;
    const at = Math.max(seconds(row.at), Math.floor(Date.now() / 1000));
    if (at >= deadline(row)) return;
    return { row, at };
  }

  // An issuer error must not rotate or retire the browser's current credentials.
  async isCurrent(req: Request, sessionId: string) {
    const value = handle(req);
    return !!value && (await this.liveSnapshot(value))?.row.id === sessionId;
  }

  async use(req: Request, activity: Activity = interactive(req) ? 'user' : 'background',
    continuation?: { sessionId: string; authorization: Authorization }) {
    const value = handle(req);
    if (!value) return;
    // During a long privileged write a status read can use the committed
    // session snapshot. Credential rotation still takes the normal lock.
    if (activity === 'poll' && !continuation) {
      const snapshot = await this.liveSnapshot(value);
      if (!snapshot) return;
      const { row, at } = snapshot;
      if (at < seconds(row.access_expires_at)) {
        return {
          sessionId: row.id, id: row.principal_id, locale: row.locale,
          authorizationRevision: row.authorization_revision, recent: recent(row.recent_auth_time, at),
        };
      }
    }
    const result = await this.transaction(async db => {
      if (continuation && !await this.lockAndCheckSid(db, continuation.authorization)) return;
      const { rows: [row] } = await db.query<SessionRow>(`
        SELECT s.*, p.locale, p.subject FROM partner_sessions s
        JOIN partner_session_status st ON st.session_id=s.id, principals p
        WHERE ${matchesSession} AND st.closing_at IS NULL FOR UPDATE OF s
      `, this.binding(value));
      if (!row || (continuation && continuation.sessionId !== row.id)) return;
      return this.prepare(db, row, activity === 'user', continuation?.authorization);
    });
    if (result?.closing !== undefined) {
      await this.revoke(result.closing);
      return;
    }
    return result;
  }

  private async disable(db: PoolClient, id: string) {
    await db.query('UPDATE partner_session_status SET closing_at=clock_timestamp() WHERE session_id=$1', [id]);
    return { closing: id };
  }

  private async prepare(db: PoolClient, row: SessionRow, touch: boolean, authorization?: Authorization) {
    const at = await liveTime(db, row.id);
    if (at === undefined) return { closing: row.id };
    const limit = deadline(row);
    if (at >= limit) return this.disable(db, row.id);
    const session = { sessionId: row.id, locale: row.locale };
    const credential = this.login.allowRenewal && row.refresh_ciphertext;
    if (authorization) {
      if (authorization.sub !== row.subject || authorization.expiresAt <= at) return;
      if (row.sid !== authorization.sid && !row.additional_sids.includes(authorization.sid)) {
        row.additional_sids.push(authorization.sid);
      }
      if (authorization.intent === 'step-up') {
        row.recent_auth_time = new Date(authorization.authTime * 1000);
        if (!recent(row.recent_auth_time, at)) return;
      }
      if (!credential || authorization.intent === 'continue') {
        row.access_token = authorization.accessToken;
        row.access_expires_at = new Date(authorization.expiresAt * 1000);
      }
    }
    if (at >= seconds(row.access_expires_at)) {
      if (!credential) return { ...session, id: undefined, recent: false };
      const vault = credentials(this.login, row.id, row.subject);
      const token = vault.open(credential);
      const next = await renew(this.login, token, {
        ...(row.first_activity && { first_activity: String(seconds(row.first_activity)) }),
        last_activity: String(seconds(row.last_activity)), user_active: touch ? '1' : '0',
      });
      if (!next || next.sub !== row.subject || next.sid !== row.sid || next.authTime !== seconds(row.signed_in_at)) {
        return this.disable(db, row.id);
      }
      row.access_token = next.accessToken;
      row.access_expires_at = new Date(next.expiresAt * 1000);
      row.refresh_ciphertext = vault.seal(next.refreshToken);
      row.first_activity = null;
    } else if (touch && row.refresh_ciphertext) {
      row.first_activity ??= new Date(at * 1000);
    }
    if (authorization) {
      await db.query('UPDATE partner_session_status SET grant_cache=NULL WHERE session_id=$1', [row.id]);
    }
    const beforeSave = await liveTime(db, row.id, true);
    if (touch && beforeSave !== undefined && beforeSave < limit && at > seconds(row.last_activity)) {
      row.last_activity = new Date(at * 1000);
    }
    const { rows: [updated] } = await db.query(`UPDATE partner_sessions SET access_token=$2, access_expires_at=$3,
      refresh_ciphertext=$4, first_activity=$5, last_activity=$6, additional_sids=$7, recent_auth_time=$8,
      authorization_revision=authorization_revision+$9 WHERE id=$1
      RETURNING authorization_revision, save_expires_at <= clock_timestamp() AS save_expired`,
      [row.id, row.access_token, row.access_expires_at, row.refresh_ciphertext,
        row.first_activity, row.last_activity, row.additional_sids, row.recent_auth_time, authorization ? 1 : 0]);
    // Even if logout won, commit the successor so it can be revoked.
    if (beforeSave === undefined) return { closing: row.id };
    const checkedAt = Math.max(beforeSave, Math.floor(Date.now() / 1000));
    if (checkedAt >= Math.min(limit, seconds(row.access_expires_at))) return;
    const confirmed = recent(row.recent_auth_time, checkedAt);
    if (authorization?.intent === 'step-up' && !confirmed) return;
    const pendingSave = row.save_entry && row.save_confirmation && row.save_path && row.save_expires_at
      ? { entry: row.save_entry, confirmation: row.save_confirmation, path: row.save_path,
          expired: updated.save_expired || Date.now() >= row.save_expires_at.getTime() }
      : undefined;
    return {
      ...session, id: row.principal_id, subject: row.subject, recent: confirmed,
      authorizationRevision: updated.authorization_revision, pendingSave,
    };
  }
}
