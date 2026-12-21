import { fsw } from '@sutton-signwriting/core/core.js';

export const passageHeight = 600;

export type Style = {
  scale: number;
  padding: number;
  color: string;
  fill: string;
  background: string;
  match: boolean;
  transparent: boolean;
};

function numberField(value: unknown) {
  if (typeof value !== 'string' || !/^-?(?:\d+|\d*\.\d+)(?:[eE][+-]?\d+)?$/.test(value)) return '';
  return Number.isFinite(+value) ? value : '';
}

export function styleOptions(body: Record<string, unknown>) {
  const { scale = '1', padding = '0', color = '#000000', fill = '#ffffff', background = '#ffffff', match, transparent } = body;
  const hex = (value: unknown): value is string => typeof value === 'string' && /^#[\da-fA-F]{6}$/.test(value);
  function normalized(value: unknown) {
    const field = numberField(value);
    return field && String(+field);
  }
  const fields = {
    scale: normalized(scale), padding: normalized(padding),
    color: hex(color) ? color : '#000000', fill: hex(fill) ? fill : '#ffffff',
    background: hex(background) ? background : '#ffffff',
    match: match === 'on', transparent: transparent === 'on',
  };
  if (!/^\d(\.\d{1,2})?$/.test(fields.scale) || +fields.scale < 0.25 || +fields.scale > 4 ||
      !/^\d{1,2}$/.test(fields.padding) || +fields.padding > 64 ||
      !hex(color) || !hex(fill) || !hex(background) ||
      (match !== undefined && match !== 'on') || (transparent !== undefined && transparent !== 'on')) return { fields };
  return { fields, options: { ...fields, scale: +fields.scale, padding: +fields.padding } };
}

export type Columns = { width: number; height: number; spacing: number };

export const columnControls = [
  { name: 'width', label: 'columnWidth', min: 64, max: 640 },
  { name: 'height', label: 'columnHeight', min: 64, max: 880 },
  { name: 'spacing', label: 'spacing', min: 0, max: 64 },
] as const;

export function columnOptions(body: Record<string, unknown>) {
  const { width = '200', height = '800', spacing = '16' } = body;
  const fields = { width: numberField(width), height: numberField(height), spacing: numberField(spacing) };
  for (const { name, min, max } of columnControls) {
    const value = fields[name];
    if (!/^\d+(?:\.0+)?$/.test(value) || +value < min || +value > max) return { fields };
  }
  return { fields, options: { width: +fields.width, height: +fields.height, spacing: +fields.spacing } };
}

export function imageSize(size: { width: number; height: number }, { scale, padding }: Style) {
  const w = size.width + 2 * padding;
  const h = size.height + 2 * padding;
  const width = Math.ceil(w * scale);
  const height = Math.ceil(h * scale);
  if (width * height <= 1_000_000) return { width, height, w, h };
}

// Check the canonical sign's ink bounds before starting a rasterizer.
export function fitsImage(value: string, style: Style) {
  const { max, spatials } = fsw.parse.sign(value);
  if (!max || !spatials) return false;
  const width = max[0] - Math.min(...spatials.map(s => s.coord[0]));
  const height = max[1] - Math.min(...spatials.map(s => s.coord[1]));
  return !!imageSize({ width, height }, style);
}
