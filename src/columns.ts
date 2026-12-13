import font from '@sutton-signwriting/font-db';
import type { Columns } from './display.js';

export function dimensions(svg: string) {
  const match = /^<svg [^>]*width="(\d+)" height="(\d+)"/.exec(svg);
  if (!match || !svg.includes('<path')) throw new RangeError();
  return { width: Number(match[1]), height: Number(match[2]) };
}

async function tokenSvg(token: string) {
  if (!token.startsWith('S')) return font.fsw.signSvg(token);
  // font-db derives punctuation bounds by reflecting its origin around 500,500.
  const centered = await font.fsw.symbolNormalize(token);
  return (await font.fsw.symbolSvg(centered)).replace(centered, token);
}

// Fill each column top to bottom, then advance right independently of UI direction.
export async function columnPages(value: string, { width, height, spacing }: Columns) {
  const pages: { value: string; image: string }[] = [];
  let x = 0;
  let y = 0;
  let overflow = false;
  let body = '';
  let tokens: string[] = [];
  function finishPage() {
    const w = x + width;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${height}" viewBox="0 0 ${w} ${height}">${body}</svg>`;
    pages.push({ value: tokens.join(' '), image: Buffer.from(svg).toString('base64') });
    tokens = [];
    body = '';
    x = 0;
  }

  for (const token of value.split(' ')) {
    const svg = await tokenSvg(token);
    const size = dimensions(svg);
    const lane = token.includes('L') ? -1 : token.includes('R') ? 1 : 0;
    // Leave room for a visible lane shift even when the sign spans the column.
    const available = lane ? width * 0.75 : width;
    const scale = Math.min(1, height / size.height, available / size.width);
    if (scale < 1) overflow = true;
    const h = size.height * scale;
    if (y && y + h > height) {
      if (x + 2 * width + spacing > 640) finishPage();
      else x += width + spacing;
      y = 0;
    }
    const inset = Math.max(0, (width - size.width * scale) / 2);
    const left = x + inset + lane * Math.min(width / 4, inset);
    body += `<g transform="translate(${left} ${y}) scale(${scale})">${svg}</g>`;
    tokens.push(token);
    y += h + spacing;
  }
  finishPage();
  return { pages, overflow };
}
