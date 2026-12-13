import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, relative } from 'node:path';
import { parseEnv } from 'node:util';
import type { Login } from './login.js';

export function secretFile(path: string) {
  if (!isAbsolute(path)) throw Error('Invalid secret key path');
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    const location = realpathSync('/proc/self/fd/' + fd);
    if (!stat.isFile() || (stat.mode & 0o7777) !== 0o600 || !relative('.', location).startsWith('../')) {
      throw Error('Invalid secret key file');
    }
    return readFileSync(fd, 'utf8');
  } finally {
    closeSync(fd);
  }
}

// systemd can supply PARTNER_TOKEN_KEY through EnvironmentFile. For direct
// loading, check the opened file itself before reading the dedicated setting.
export function partnerKey(env: NodeJS.ProcessEnv, required: boolean) {
  const path = env.PARTNER_TOKEN_KEY_FILE;
  let key = env.PARTNER_TOKEN_KEY;
  if (path) {
    if (key) throw Error('Invalid partner key configuration');
    key = parseEnv(secretFile(path)).PARTNER_TOKEN_KEY;
  }
  if (!required && !key && !path) return;
  const bytes = Buffer.from(key ?? '', 'base64url');
  if (bytes.length !== 32 || bytes.toString('base64url') !== key || key === env.OIDC_CLIENT_SECRET) {
    throw Error('Invalid partner token encryption key');
  }
  return bytes;
}

export function credentials(login: Login, id: string, sub: string) {
  const key = login.tokenKey;
  if (!key) throw Error('Missing partner token key');
  const binding = Buffer.from(JSON.stringify([id, login.issuer, login.clientId, sub]));
  // A 96-bit nonce and 128-bit authentication tag precede the ciphertext.
  return {
    seal(token: string) {
      const nonce = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, nonce);
      cipher.setAAD(binding);
      const encrypted = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
      return Buffer.concat([nonce, cipher.getAuthTag(), encrypted]);
    },
    open(value: Buffer) {
      const cipher = createDecipheriv('aes-256-gcm', key, value.subarray(0, 12));
      cipher.setAAD(binding);
      cipher.setAuthTag(value.subarray(12, 28));
      return Buffer.concat([cipher.update(value.subarray(28)), cipher.final()]).toString('utf8');
    },
  };
}
