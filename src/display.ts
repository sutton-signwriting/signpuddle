import { fsw } from '@sutton-signwriting/core/core.js';

export type Style = { scale: number; padding: number; color: string; background: string };

export function styleOptions(body: Record<string, unknown>): Style | undefined {
  const { scale = '1', padding = '0', color = '#000000', background = '#ffffff' } = body;
  const hex = (value: unknown): value is string => typeof value === 'string' && /^#[\da-fA-F]{6}$/.test(value);
  if (typeof scale !== 'string' || !/^\d(\.\d{1,2})?$/.test(scale) || +scale < 0.25 || +scale > 4 ||
      typeof padding !== 'string' || !/^\d{1,2}$/.test(padding) || +padding > 64 ||
      !hex(color) || !hex(background)) return;
  return { scale: +scale, padding: +padding, color, background };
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
