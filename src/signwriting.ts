import { convert, fsw } from '@sutton-signwriting/core/core.js';
import font from '@sutton-signwriting/font-db';

export type Field = 'sign' | 'signtext';
function positionLimit(field: Field) {
  return field === 'sign' ? 1 : 64;
}

export function matchAnchor(value: unknown) {
  if (typeof value !== 'string') return;
  const match = /^(sign|signtext)-([1-9]\d*)$/.exec(value);
  if (match && Number(match[2]) <= positionLimit(match[1] as Field)) return value;
}

export const asSwu = convert.fsw2swu;
export const inventory = await font.db.query('SELECT symkey, width, height FROM symbol');
const glyphs = new Map(inventory.map(row => [row.symkey, row]));

function invalid(): never {
  throw new RangeError('Invalid SignWriting');
}

export function isEncoding(value: unknown) {
  return value === 'FSW' || value === 'SWU';
}

export function canonical(field: Field, input: string, encoding = 'FSW') {
  if (!input || input.length > 4096 || !isEncoding(encoding)) invalid();
  const value = encoding === 'SWU' ? convert.swu2fsw(input) : input;
  if (encoding === 'SWU' && asSwu(value) !== input) invalid();
  const parts = value.split(' ');
  if (parts.length > positionLimit(field)) invalid();
  const symbols = value.match(/S[0-9a-f]{5}/g) ?? [];
  if (symbols.length > 128 || symbols.some(key => key !== 'S00000' && !glyphs.has(key))) invalid();
  for (const [pair] of value.matchAll(new RegExp(fsw.re.coord, 'g'))) {
    if (convert.fsw2coord(pair).some(n => n < 250 || n > 749)) invalid();
  }
  for (const part of parts) {
    if (field === 'signtext' && part.startsWith('S')) {
      const p = fsw.parse.symbol(part);
      if (!p.coord || p.style || !fsw.isType(part, 'punctuation') || fsw.compose.symbol(p) !== part) invalid();
    } else {
      const sign = fsw.parse.sign(part);
      const max = sign.max;
      if (!max || sign.style || !sign.spatials?.length || fsw.compose.sign(sign) !== part ||
          sign.spatials.some(({ symbol, coord }) => {
            const glyph = glyphs.get(symbol);
            return !glyph || coord[0] + glyph.width > max[0] || coord[1] + glyph.height > max[1];
          })) invalid();
    }
  }
  return value;
}
