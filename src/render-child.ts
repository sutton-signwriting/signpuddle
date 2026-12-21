import { columnPages, dimensions } from './columns.js';
import { imageSize, passageHeight, type Style } from './display.js';
import font from '@sutton-signwriting/font-db';
import { Resvg } from '@resvg/resvg-js';
import { text } from 'node:stream/consumers';

async function passageSvg(value: string) {
  const height = passageHeight;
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

function customize(svg: string, style: Style) {
  const size = imageSize(dimensions(svg), style);
  if (!size) throw new RangeError();
  const { w, h, width, height } = size;
  const { padding, color, background, match, transparent } = style;
  const knockout = match && transparent;
  const fill = knockout ? '#000000' : match ? background : style.fill;
  const sign = svg.replaceAll('class="sym-fill" fill="#ffffff"', `class="sym-fill" fill="${fill}"`)
    .replace('<svg ', `<svg x="${padding}" y="${padding}" fill="${knockout ? '#ffffff' : color}" `);
  const paper = transparent ? '' : `<rect width="${width}" height="${height}" fill="${background}"/>`;
  // In paint order, black fills erase previous ink and white strokes restore it.
  const ink = knockout
    ? `<mask id="ink">${sign}</mask><rect width="${w}" height="${h}" fill="${color}" mask="url(#ink)"/>`
    : sign;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
    ${paper}<g transform="scale(${style.scale})">${ink}</g></svg>`;
}

// Input is canonical FSW only. A single sign spans at most 499 x 499.
const { fsw: value, options } = JSON.parse(await text(process.stdin));
if (process.argv[3] === 'pages') {
  process.stdout.write(JSON.stringify(await columnPages(value, options)));
} else {
  let svg = process.argv[2] === 'sign' ? await font.fsw.signSvg(value) : await passageSvg(value);
  if (!svg.includes('<path')) throw new Error();
  if (options) svg = customize(svg, options);
  process.stdout.write(process.argv[3] === 'png' ? new Resvg(svg).render().asPng() : svg);
}
