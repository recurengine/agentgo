export const MIN_MEDIA_SCALE = 1;
export const MAX_MEDIA_SCALE = 4;
export const DOUBLE_TAP_MEDIA_SCALE = 2;

export function clampMediaScale(scale: number): number {
  if (!Number.isFinite(scale)) return MIN_MEDIA_SCALE;
  return Math.min(MAX_MEDIA_SCALE, Math.max(MIN_MEDIA_SCALE, scale));
}

/** Keep a translated media item inside the scaled content bounds. */
export function clampMediaTranslation(
  value: number,
  scale: number,
  extent: number,
): number {
  if (!Number.isFinite(value) || !Number.isFinite(extent) || extent <= 0) return 0;
  const limit = Math.max(0, (extent * (clampMediaScale(scale) - 1)) / 2);
  return Math.min(limit, Math.max(-limit, value));
}

/** Scale ratio for a two-finger pinch relative to the gesture start. */
export function pinchScale(
  startScale: number,
  startDistance: number,
  distance: number,
): number {
  if (!Number.isFinite(startDistance) || startDistance <= 0 || !Number.isFinite(distance)) {
    return clampMediaScale(startScale);
  }
  return clampMediaScale(startScale * (distance / startDistance));
}

/**
 * Translation that keeps the content point under `focal` (relative to the
 * container center) fixed while scaling from `startScale` to `nextScale`.
 */
export function focalOffset(
  focal: number,
  startTranslation: number,
  startScale: number,
  nextScale: number,
): number {
  if (!Number.isFinite(startScale) || startScale <= 0) return 0;
  return focal - (nextScale / startScale) * (focal - startTranslation);
}
