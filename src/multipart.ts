import busboy from 'busboy';
import type { Request } from 'express';
import { AdminError } from './administration.js';
import type { Readable } from 'node:stream';

// Controls must precede the single file so callers can authorize before staging.
export async function multipart<T>(req: Request, names: string[],
  stage: (fields: Map<string, string>, file: Readable, info: busboy.FileInfo) => Promise<T>,
  discard?: (value: T) => Promise<void>) {
  if (req.destroyed) throw new AdminError(422);
  let parser;
  try {
    parser = busboy({
      headers: req.headers, preservePath: true, defParamCharset: 'utf8',
      limits: { fields: names.length, files: 1, fieldSize: 128 },
    });
  } catch { throw new AdminError(422); }

  const fields = new Map<string, string>();
  let pending: Promise<void> | undefined;
  let staged: T | undefined;
  let failure: unknown;
  const fail = (error: unknown) => {
    // Destroying the multipart stream can emit AbortError before the
    // staging pipeline reports the actual file limit.
    if (!failure || (error instanceof AdminError && error.status === 413)) failure = error;
    req.unpipe(parser);
    req.resume();
    parser.destroy();
  };
  const invalid = () => fail(new AdminError(422));
  const closed = new Promise<void>(resolve => parser.once('close', resolve));
  parser.on('error', invalid).on('filesLimit', invalid).on('fieldsLimit', invalid);
  parser.on('field', (name, value, info) => {
    if (pending || info.valueTruncated || !names.includes(name) || fields.has(name)) return invalid();
    fields.set(name, value);
  });
  parser.on('file', (name, file, info) => {
    file.on('error', invalid);
    if (name !== 'file' || !info.filename) return invalid();
    pending = stage(fields, file, info).then(value => { staged = value; }, fail);
  });
  let total = 0;
  const count = (chunk: Buffer) => {
    total += chunk.length;
    if (total > 50_065_536) fail(new AdminError(413));
  };
  req.once('aborted', invalid);
  req.on('data', count);
  req.pipe(parser);
  await closed;
  req.off('data', count);
  req.off('aborted', invalid);
  await pending;
  if (failure || !staged) {
    if (staged) await discard?.(staged);
    throw failure ?? new AdminError(422);
  }
  return staged;
}
