import { Client } from 'pg';
import { localOrigin } from './login.js';
import { loginName, passwordHash } from './local-accounts.js';

async function readPassword() {
  if (process.stdin.isTTY) throw Error();
  let input = '';
  for await (const chunk of process.stdin.setEncoding('utf8')) {
    input += chunk;
    if (input.length > 1026) throw Error();
  }
  const password = input.replace(/\r?\n$/, '');
  if (!password || /[\r\n\0]/.test(password) || Buffer.byteLength(password) > 1024) throw Error();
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
    if (action !== 'create') {
      await db.query('BEGIN');
      await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [name]);
      const changed = hash
        ? await db.query('UPDATE local_accounts SET password_hash=$2 WHERE login=$1 RETURNING principal_id', [name, hash])
        : await db.query('UPDATE local_accounts SET enabled=false WHERE login=$1 RETURNING principal_id', [name]);
      if (!changed.rowCount) throw Error();
      await db.query('DELETE FROM local_sessions WHERE principal_id=$1', [changed.rows[0].principal_id]);
      await db.query('COMMIT');
      return;
    }
    const created = await db.query(`
      WITH principal AS (
        INSERT INTO principals (issuer, subject) SELECT issuer, gen_random_uuid() FROM local_installation RETURNING id
      )
      INSERT INTO local_accounts (principal_id, login, password_hash, operator)
      SELECT id, $1, $2, $3 FROM principal
    `, [name, hash, flag === '--operator']);
    if (!created.rowCount) throw Error();
  } finally {
    await db.end();
  }
}

main().catch(() => {
  console.error('Local account operation failed. Check mode, account, database permissions and protected input.');
  process.exitCode = 1;
});
