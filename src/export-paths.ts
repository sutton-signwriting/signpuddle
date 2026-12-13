import { join } from 'node:path';

export const liveDirectory = (root: string) => join(root, 'exports/live');
export const generationDirectory = (root: string) => join(root, 'exports/generations');

export function exportPaths(root: string, cid: string) {
  const live = liveDirectory(root);
  const generations = join(generationDirectory(root), cid);
  return {
    live, generations, pointer: join(live, cid),
    directory: (generation: string) => join(generations, generation),
    target: (generation: string) => '../generations/' + cid + '/' + generation,
  };
}
