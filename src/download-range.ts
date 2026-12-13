import type { Request, Response } from 'express';

function parseRange(header: string, size: number) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header);
  if (!match || (!match[1] && !match[2])) return;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  if (start <= end) return { start, end };
}

// Call only after authorizing the requested bytes. A null result means
// the caller must finish the 416 response without opening a stream.
export function downloadRange(req: Request, res: Response, size: number) {
  res.set('Accept-Ranges', 'bytes');
  const header = req.get('range');
  if (req.method !== 'GET' || header === undefined || req.get('if-range')) return;
  const range = parseRange(header, size);
  if (!range) {
    res.status(416).set('Content-Range', 'bytes */' + size);
    return null;
  }
  res.status(206).set('Content-Range', `bytes ${range.start}-${range.end}/${size}`);
  return range;
}
