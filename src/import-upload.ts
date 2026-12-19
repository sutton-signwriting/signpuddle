import { createHash, randomUUID } from 'node:crypto';
import type { Request } from 'express';
import type { Pool } from 'pg';
import { AdminError, type CollectionPolicySnapshot } from './administration.js';
import { isUuid } from './collections.js';
import { multipart } from './multipart.js';
import type { Actor, SessionStore } from './session-store.js';
import { transaction } from './transaction.js';
import { writeCollection } from './write-auth.js';

export class UploadError extends AdminError {
  constructor(status: number, readonly choices: Record<string, string>) { super(status); }
}

export function enqueue(db: Pool, sessions: SessionStore, req: Request,
  previous: CollectionPolicySnapshot, actor: Actor, csrf: string) {
  return transaction(db, async client => {
    const id = randomUUID();
    let choices = {};
    const input = await multipart(req, ['csrf', 'key', 'mode', 'encoding', 'format'], async (fields, file) => {
      const { key, mode, encoding, format } = Object.fromEntries(fields);
      if (fields.get('csrf') !== csrf) throw new AdminError(403);
      choices = { mode, encoding, format };
      if (!key || !isUuid(key) || !['create','update'].includes(mode) ||
          !['FSW','SWU'].includes(encoding) || !['csv','json'].includes(format)) throw new AdminError(422);
      const hash = createHash('sha256');
      let size = 0, ordinal = 0;
      for await (const chunk of file) {
        size += chunk.length;
        if (size > 50_000_000) throw new AdminError(413);
        hash.update(chunk);
        for (let i = 0; i < chunk.length; i += 262144) {
          await client.query('INSERT INTO import_inputs VALUES ($1,$2,$3)', [id, ordinal++, chunk.subarray(i, i + 262144)]);
        }
      }
      if (!size) throw new AdminError(422);
      return { key, mode, encoding, format, digest: hash.digest('hex') };
    }).catch(error => {
      if (error instanceof AdminError && (error.status === 413 || error.status === 422)) {
        throw new UploadError(error.status, choices);
      }
      throw error;
    });
    const { key, mode, encoding, format, digest } = input;
    return writeCollection(sessions, actor, {
      role: 'admin', upload: true, previous, client,
      async prepare({ db, item }) {
        // The Collection lock serializes uploads across modes. Older receipts
        // can share a key across create and update, so prefer an exact match.
        const { rows: [prior] } = await db.query<{ id: string; matches: boolean }>(`
          SELECT id, actor_id=$3 AND mode=$4 AND encoding=$5 AND format=$6 AND input_digest=$7 AS matches
          FROM jobs WHERE kind='import' AND collection_id=$1 AND request_key=$2
          ORDER BY matches DESC LIMIT 1`, [item.id, key, actor.id, mode, encoding, format, digest]);
        if (prior && !prior.matches) throw new AdminError(409);
        return prior?.id;
      },
      async commit({ db, item, prepared: receipt }) {
        if (receipt) {
          await db.query('DELETE FROM import_inputs WHERE job_id=$1', [id]);
          return receipt;
        }
        await db.query(`INSERT INTO jobs
          (id,collection_id,actor_id,session_id,request_key,mode,encoding,format,input_digest)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
          [id, item.id, actor.id, actor.sessionId, key, mode, encoding, format, digest]);
        return id;
      },
    });
  });
}
