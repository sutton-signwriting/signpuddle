import { readdir } from 'node:fs/promises';
import { join } from 'node:path';

export const liveDirectory = (root: string) => join(root, 'exports/live');
export const withdrawnDirectory = (root: string) => join(root, 'export-withdrawn');
export const generationDirectory = (root: string) => join(root, 'exports/generations');

export const exportTarget = (cid: string, generation: string) => '../generations/' + cid + '/' + generation;

export function exportPaths(root: string, cid: string) {
  const live = liveDirectory(root);
  const generations = join(generationDirectory(root), cid);
  return {
    live, generations, pointer: join(live, cid),
    directory: (generation: string) => join(generations, generation),
    target: (generation: string) => exportTarget(cid, generation),
  };
}

export async function inventory(path: string) {
  try { return await readdir(path); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}
