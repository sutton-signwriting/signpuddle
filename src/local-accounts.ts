import type { Client, PoolClient } from 'pg';
import { caseFold } from 'unicode-case-folding';
import { argon2id, hash } from 'argon2';

export function loginName(input: unknown) {
  if (typeof input !== 'string') return;
  const name = caseFold(input.normalize('NFKC').trim()).normalize('NFC');
  if (name && name.length <= 128 && !/\p{Cc}/u.test(name)) return name;
}

export const passwordHash = (password: string) => hash(password, { type: argon2id, parallelism: 1 });

export function validPassword(password: unknown): password is string {
  return typeof password === 'string' && password.length > 0 &&
    !/[\r\n\0]/.test(password) && Buffer.byteLength(password) <= 1024;
}

// A reset or disable must not miss a concurrent sign-in using the old password.
export async function lockAccount(db: Client | PoolClient, name: string) {
  await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [name]);
}
