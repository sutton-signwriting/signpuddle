import type { Request } from 'express';
import { AdminError } from './administration.js';
import type { MediaStorage } from './media-storage.js';
import { multipart } from './multipart.js';

export async function upload(req: Request, store: MediaStorage, csrf: string, revision: number) {
  return multipart(req, ['csrf', 'revision'], async (fields, file, info) => {
    if (fields.get('csrf') !== csrf) throw new AdminError(403);
    if (fields.get('revision') !== String(revision)) throw new AdminError(409);
    return store.stage(file, info.filename!, info.mimeType);
  }, staged => store.discard(staged.key));
}
