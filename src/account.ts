import { Client } from 'pg';
import { levels } from './policy.js';
import { localOrigin } from './login.js';
import { lockAccount, loginName, passwordHash, validPassword } from './local-accounts.js';

async function readPassword() {
  if (process.stdin.isTTY) throw Error();
  let input = '';
  for await (const chunk of process.stdin.setEncoding('utf8')) {
    input += chunk;
    if (input.length > 1026) throw Error();
  }
  const password = input.replace(/\r?\n$/, '');
  if (!validPassword(password)) throw Error();
  return passwordHash(password);
}

async function main() {
  const [action, input, flag] = process.argv.slice(2);
  const name = loginName(input);
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString || !localOrigin(process.env) || !name || !['create', 'reset', 'disable'].includes(action) ||
      process.argv.length > 5 || (flag !== undefined && (action !== 'create' || flag !== '--operator'))) throw Error();
  const hash = action === 'disable' ? null : await readPassword();
  const db = new Client({ connectionString });
  await db.connect();
  try {
    await db.query('BEGIN');
    let changed;
    if (action === 'create') {
      changed = await db.query(`
        WITH principal AS (
          INSERT INTO principals (issuer, subject) SELECT issuer, gen_random_uuid() FROM local_installation RETURNING id
        )
        INSERT INTO local_accounts (principal_id, login, password_hash, operator)
        SELECT id, $1, $2, $3 FROM principal RETURNING principal_id, revision
      `, [name, hash, flag === '--operator']);
    } else {
      await lockAccount(db, name);
      changed = await db.query(`
        UPDATE local_accounts SET ${hash ? 'password_hash=$2' : 'enabled=false'}, revision=revision+1
        WHERE login=$1 RETURNING principal_id, revision
      `, hash ? [name, hash] : [name]);
    }
    if (!changed.rowCount) throw Error();
    const { principal_id, revision } = changed.rows[0];
    if (action !== 'create') await db.query('DELETE FROM local_sessions WHERE principal_id=$1', [principal_id]);
    await db.query('INSERT INTO local_account_events (principal_id, revision, action) VALUES ($1,$2,$3)',
      [principal_id, revision, flag === '--operator' ? 'create-operator' : action]);
    // Keep emergency disable available, even for the only administrator.
    const recovery = action === 'disable' && await db.query(`
      SELECT 1 FROM collection_grants g WHERE principal_id=$1 AND level=$2 AND NOT EXISTS (
        SELECT 1 FROM collection_grants other JOIN local_accounts a USING (principal_id)
        WHERE other.collection_id=g.collection_id AND other.level=$2 AND a.enabled
      ) LIMIT 1
    `, [principal_id, levels.admin]);
    await db.query('COMMIT');
    if (recovery && recovery.rowCount) {
      console.error('Account disabled. A Collection has no enabled admin. Use operator recovery to restore administration.');
    }
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  } finally {
    await db.end();
  }
}

main().catch(() => {
  console.error('Local account operation failed. Check mode, account, database permissions and protected input.');
  process.exitCode = 1;
});
