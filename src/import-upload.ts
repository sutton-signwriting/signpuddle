import { createHash, randomUUID } from 'node:crypto';
import type { Request } from 'express';
import type { Pool } from 'pg';
import { AdminError } from './administration.js';
import { isUuid } from './collections.js';
import { multipart } from './multipart.js';
import type { Actor } from './session-store.js';
import { transaction } from './transaction.js';

export function enqueue(db: Pool, req: Request, cid: string, actor: Actor, csrf: string) {
  return transaction(db, async client => {
    const id = randomUUID();
    const input = await multipart(req, ['csrf', 'key', 'mode', 'encoding', 'format'], async (fields, file) => {
      const { key, mode = 'create', encoding, format } = Object.fromEntries(fields);
      if (fields.get('csrf') !== csrf) throw new AdminError(403);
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
    });
    const { key, mode, encoding, format, digest } = input;
    const result = await client.query(`INSERT INTO jobs
      (id,collection_id,actor_id,session_id,request_key,mode,encoding,format,input_digest)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING`,
      [id, cid, actor.id, actor.sessionId, key, mode, encoding, format, digest]);
    if (result.rowCount) return id;
    const { rows: [prior] } = await client.query(`SELECT id FROM jobs WHERE kind='import' AND collection_id=$1
      AND actor_id=$2 AND request_key=$3 AND mode=$4 AND encoding=$5 AND format=$6 AND input_digest=$7`,
      [cid, actor.id, key, mode, encoding, format, digest]);
    if (!prior) throw new AdminError(409);
    await client.query('DELETE FROM import_inputs WHERE job_id=$1', [id]);
    return prior.id as string;
  });
}
