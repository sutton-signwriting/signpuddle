import type { Style, Columns } from './display.js';
import { setTimeout as delay } from 'node:timers/promises';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { canonical, type Field } from './signwriting.js';

const worker = fileURLToPath(new URL('./render-child.js', import.meta.url));
const concurrency = 4;
let available = concurrency;
let windowStart = 0;
let requests = 0;

// A page can request both a sign and a passage for each of twelve Cards.
// Queue before the route reads the session and Entry so waiting never extends access.
const waiting: (() => void)[] = [];
async function withWorker<T>(work: () => Promise<T>, queue = false) {
  if (available) available--;
  else {
    if (!queue || waiting.length >= 24 - concurrency) return null;
    await new Promise<void>(resolve => waiting.push(resolve));
  }
  try {
    while (requests >= 20 && Date.now() - windowStart < 1000) {
      if (!queue) return null;
      await delay(windowStart + 1000 - Date.now());
    }
    if (Date.now() - windowStart >= 1000) {
      requests = 0;
      windowStart = Date.now();
    }
    requests++;
    return await work();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else available++;
  }
}

async function runWorker(field: Field, value: string, format: 'svg' | 'png' | 'pages', options?: Style | Columns) {
  try {
    const fsw = canonical(field, value);
    return await new Promise<Buffer | null>(resolve => {
      const child = execFile(process.execPath, [worker, field, format], {
        encoding: 'buffer', timeout: 2000, killSignal: 'SIGKILL', maxBuffer: 4_000_000, env: {},
      }, (error, bytes) => resolve(error ? null : bytes));
      child.stdin?.on('error', () => resolve(null)).end(JSON.stringify({ fsw, options }));
    });
  } catch {
    return null;
  }
}

export function render(field: Field, value: string, format: 'svg' | 'png') {
  return withWorker(() => runWorker(field, value, format));
}

export function renderEntryImage(field: Field, format: 'svg' | 'png', read: () => Promise<string | null | undefined>) {
  return withWorker(async () => {
    const value = await read();
    if (!value) return;
    return { value, bytes: await runWorker(field, value, format) };
  }, true);
}

type DisplayOutput = {
  pages?: { image: string; value: string }[];
  overflow?: boolean;
  download?: Buffer;
};

export async function renderDisplay(value: string, options: Style | Columns, action: string): Promise<DisplayOutput | null> {
  if ('width' in options) {
    const bytes = await withWorker(() => runWorker('signtext', value, 'pages', options));
    return bytes && JSON.parse(bytes.toString());
  }
  const bytes = await withWorker(() => runWorker('sign', value, action === 'png' ? 'png' : 'svg', options));
  if (!bytes) return null;
  if (action === 'svg' || action === 'png') return { download: bytes };
  return { pages: [{ image: bytes.toString('base64'), value }] };
}
