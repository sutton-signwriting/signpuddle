import type { Style, Columns } from './display.js';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { canonical, type Field } from './signwriting.js';

const worker = fileURLToPath(new URL('./render-child.js', import.meta.url));
let running = 0;
let windowStart = 0;
let requests = 0;

// Bound native rasterization with a process deadline and a service-wide budget.
export async function render(field: Field, value: string, format: 'svg' | 'png', options?: Style | Columns) {
  if (Date.now() - windowStart >= 1000) {
    requests = 0;
    windowStart = Date.now();
  }
  if (running >= 4 || ++requests > 20) return null;
  running++;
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
  } finally {
    running--;
  }
}
