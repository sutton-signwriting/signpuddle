import { fsw } from '@sutton-signwriting/core/core.js';

export type Style = {
  scale: number;
  padding: number;
  color: string;
  fill: string;
  background: string;
  match: boolean;
  transparent: boolean;
};

export function styleOptions(body: Record<string, unknown>) {
  const { scale = '1', padding = '0', color = '#000000', fill = '#ffffff', background = '#ffffff', match, transparent } = body;
  const hex = (value: unknown): value is string => typeof value === 'string' && /^#[\da-fA-F]{6}$/.test(value);
  function numberField(value: unknown) {
    if (typeof value !== 'string' || !/^-?(?:\d+|\d*\.\d+)(?:[eE][+-]?\d+)?$/.test(value)) return '';
    return Number.isFinite(+value) ? String(+value) : '';
  }
  const fields = {
    scale: numberField(scale), padding: numberField(padding),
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

export function columnOptions(body: Record<string, unknown>): Columns | undefined {
  const { width = '200', height = '800', spacing = '16' } = body;
  function bounded(value: unknown, min: number, max: number): value is string {
    return typeof value === 'string' && /^\d{1,3}$/.test(value) && +value >= min && +value <= max;
  }
  if (!bounded(width, 64, 640) || !bounded(height, 64, 880) || !bounded(spacing, 0, 64)) return;
  return { width: +width, height: +height, spacing: +spacing };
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
