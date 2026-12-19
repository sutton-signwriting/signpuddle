import { createHmac } from 'node:crypto';
import { bookmarkDestination } from './browse-paths.js';

export function bookmarkToken(key: Buffer, action: string, change: string, path: string) {
  return createHmac('sha256', key).update(JSON.stringify([action, change, path])).digest('base64url');
}

export function bookmarkForms(scope: 'visit' | 'account', key: Buffer, page: string, entries: string[]) {
  const saved = new Set(entries);
  return {
    saved,
    form(entry: string, id: string, preview: boolean) {
      const action = entry + (scope === 'account' ? '/save' : '/bookmark');
      const change = saved.has(id) ? 'remove' : 'add';
      const path = bookmarkDestination(page, id, change === 'remove', preview, scope);
      return { action, change, path, csrf: bookmarkToken(key, action, change, path) };
    },
  };
}
