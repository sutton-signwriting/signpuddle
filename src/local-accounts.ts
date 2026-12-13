import { caseFold } from 'unicode-case-folding';
import { argon2id, hash } from 'argon2';

export function loginName(input: unknown) {
  if (typeof input !== 'string') return;
  const name = caseFold(input.normalize('NFKC').trim()).normalize('NFC');
  if (name && name.length <= 128 && !/\p{Cc}/u.test(name)) return name;
}

export const passwordHash = (password: string) => hash(password, { type: argon2id, parallelism: 1 });
