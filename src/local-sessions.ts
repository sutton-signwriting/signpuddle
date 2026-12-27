import { randomBytes } from 'node:crypto';
import { verify } from 'argon2';
import type { Request } from 'express';
import type { PoolClient } from 'pg';
import type { Locale } from './catalogs/v1/index.js';
import { defaultLimits } from './login.js';
import { lockAccount, loginName, passwordHash, validPassword } from './local-accounts.js';
import {
  SessionStore, ConfirmationRequired, SessionEnded, deadline, digest, handle, interactive, needsRecent, recent, seconds,
  type Activity, type Actor, type Change, type WriteCheck,
} from './session-store.js';

interface LocalRow {
  id: string;
  principal_id: string;
  locale: Locale;
  signed_in_at: Date;
  last_activity: Date;
  recent_auth_time: Date | null;
  authorization_revision: number;
  issuer: string;
  operator: boolean;
}

async function now(db: PoolClient) {
  const { rows: [clock] } = await db.query('SELECT clock_timestamp() AS time');
  return Math.max(seconds(clock.time), Math.floor(Date.now() / 1000));
}

export class LocalSessions extends SessionStore {
  async open(req: Request, username: unknown, password: unknown, locale: Locale) {
    if (!validPassword(password)) return;
    const name = loginName(username);
    const { rows: [account] } = await this.db.query(`
      SELECT principal_id, password_hash FROM local_accounts WHERE login=$1 AND enabled
    `, [name]);
    if (!name || !account) {
      // Spend the same Argon2id work for unknown and disabled accounts.
      await passwordHash(password);
      return;
    }
    if (!await verify(account.password_hash, password)) return;
    const value = randomBytes(32).toString('base64url');
    const previous = handle(req);
    return this.transaction(async db => {
      // Serialize with operator changes, then recheck the verified credential.
      await lockAccount(db, name);
      const at = await now(db);
      const opened = await db.query(`
        INSERT INTO local_sessions (handle_digest, principal_id, locale, signed_in_at, last_activity)
        SELECT $1, principal_id, $2, to_timestamp($3), to_timestamp($3)
        FROM local_accounts WHERE principal_id=$4 AND enabled AND password_hash=$5
      `, [digest(value), locale, at, account.principal_id, account.password_hash]);
      if (!opened.rowCount) return;
      await db.query(`DELETE FROM local_sessions WHERE handle_digest=$1
        OR signed_in_at <= to_timestamp($2) OR last_activity <= to_timestamp($3)`,
        [previous && digest(previous), at - defaultLimits.absolute, at - defaultLimits.idle]);
      return value;
    });
  }

  async close(req: Request) {
    const value = handle(req);
    if (value) await this.db.query('DELETE FROM local_sessions WHERE handle_digest=$1', [digest(value)]);
  }

  async use(req: Request, activity: Activity = interactive(req) ? 'user' : 'background') {
    const value = handle(req);
    if (!value) return;
    return this.transaction(async db => {
      const { rows: [row] } = await db.query<LocalRow & { login: string }>(`
        SELECT s.*, a.login FROM local_sessions s JOIN local_accounts a USING (principal_id)
        WHERE handle_digest=$1 AND a.enabled ${activity === 'poll' ? '' : 'FOR UPDATE OF s'}
      `, [digest(value)]);
      if (!row) return;
      const at = await now(db);
      if (at >= deadline(row)) {
        if (activity !== 'poll') await db.query('DELETE FROM local_sessions WHERE id=$1', [row.id]);
        return;
      }
      if (activity === 'user' && at > seconds(row.last_activity)) {
        await db.query('UPDATE local_sessions SET last_activity=to_timestamp($2) WHERE id=$1', [row.id, at]);
      }
      return {
        sessionId: row.id, id: row.principal_id, locale: row.locale, localLogin: row.login,
        authorizationRevision: row.authorization_revision, recent: recent(row.recent_auth_time, at),
      };
    });
  }

  async canCreateAndRecover(actor: Actor) {
    const result = await this.db.query('SELECT 1 FROM local_accounts WHERE principal_id=$1 AND enabled AND operator', [actor.id]);
    return !!result.rowCount;
  }

  private async lock(db: PoolClient, actor: Actor) {
    const { rows: [row] } = await db.query<LocalRow>(`
      SELECT s.*, p.issuer, a.operator FROM local_sessions s
      JOIN local_accounts a USING (principal_id)
      JOIN principals p ON p.id=s.principal_id JOIN local_installation i ON i.issuer=p.issuer
      WHERE s.id=$1 AND s.principal_id=$2 AND a.enabled FOR UPDATE OF s
    `, [actor.sessionId, actor.id]);
    return row;
  }

  async confirm(actor: Actor, password: unknown) {
    if (!validPassword(password)) return false;
    const { rows: [account] } = await this.db.query(
      'SELECT password_hash FROM local_accounts WHERE principal_id=$1 AND enabled', [actor.id]);
    if (!account || !await verify(account.password_hash, password)) return false;
    const verifiedAt = new Date(Date.now());
    // A concurrent reset or disable deletes this exact session.
    return this.transaction(async db => {
      const row = await this.lock(db, actor);
      const at = await now(db);
      if (!row || at >= deadline(row) || !recent(verifiedAt, at)) return false;
      await db.query(`UPDATE local_sessions SET recent_auth_time=$2, authorization_revision=authorization_revision+1
        WHERE id=$1`, [row.id, verifiedAt]);
      return true;
    });
  }

  async write<T>(actor: Actor, check: WriteCheck, change: Change<T>, client?: PoolClient) {
    return this.transaction(async db => {
      const row = await this.lock(db, actor);
      if (!row) throw new SessionEnded();
      const recheck = async () => {
        const at = await now(db);
        if (at >= deadline(row)) throw new SessionEnded();
        if (needsRecent(check) && !recent(row.recent_auth_time, at)) throw new ConfirmationRequired();
      };
      await recheck();
      const result = await change(db, {
        authorizationRevision: row.authorization_revision,
        mode: 'local', grants: [], canCreateAndRecover: row.operator, issuer: row.issuer,
      }, recheck);
      await recheck();
      return result;
    }, client);
  }
}
