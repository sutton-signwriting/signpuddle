import { columnPages, dimensions } from './columns.js';
import type { Style } from './display.js';
import font from '@sutton-signwriting/font-db';
import { Resvg } from '@resvg/resvg-js';
import { text } from 'node:stream/consumers';

async function passageSvg(value: string) {
  const height = 600;
  const columns = await font.fsw.columnsSvg(value, { dynamic: true, height });
  let width = 0;
  const body = columns.map(column => {
    const x = width;
    width += Number(/^<svg [^>]*width="(\d+)"/.exec(column)?.[1]);
    return column.replace('<svg ', `<svg x="${x}" `);
  }).join('');
  if (!width || width * height > 1_000_000) throw new RangeError();
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${body}</svg>`;
}

function customize(svg: string, { scale, padding, color, background }: Style) {
  const size = dimensions(svg);
  const w = size.width + 2 * padding;
  const h = size.height + 2 * padding;
  const width = Math.ceil(w * scale);
  const height = Math.ceil(h * scale);
  if (width * height > 1_000_000) throw new RangeError();
  const sign = svg.replace('<svg ', `<svg x="${padding}" y="${padding}" fill="${color}" `);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${w} ${h}">
    <rect width="100%" height="100%" fill="${background}"/>${sign}</svg>`;
}

// Input is canonical FSW only. A single sign spans at most 499 x 499.
const { fsw: value, options } = JSON.parse(await text(process.stdin));
if (options && 'width' in options) {
  process.stdout.write(JSON.stringify(await columnPages(value, options)));
} else {
  let svg = process.argv[2] === 'sign' ? await font.fsw.signSvg(value) : await passageSvg(value);
  if (!svg.includes('<path')) throw new Error();
  if (options) svg = customize(svg, options);
  process.stdout.write(process.argv[3] === 'png' ? new Resvg(svg).render().asPng() : svg);
}
