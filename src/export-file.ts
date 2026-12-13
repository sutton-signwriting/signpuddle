import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { lstat } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';

export type FileInfo = { size: number; sha256: string };

export async function verify(path: string, expected: FileInfo) {
  const info = await lstat(path);
  if (!info.isFile() || info.size !== expected.size) return false;
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex') === expected.sha256;
}

export async function write(path: string, source: AsyncIterable<string> | string[], signal: AbortSignal): Promise<FileInfo> {
  const hash = createHash('sha256');
  let size = 0;
  await pipeline(source, async function* (chunks) {
    for await (const chunk of chunks) {
      signal.throwIfAborted();
      hash.update(chunk);
      size += Buffer.byteLength(chunk);
      yield chunk;
    }
  }, createWriteStream(path, { flags: 'wx', flush: true }));
  const sha256 = hash.digest('hex');
  return { size, sha256 };
}
