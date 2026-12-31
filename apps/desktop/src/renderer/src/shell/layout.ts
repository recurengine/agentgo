import { SIDEBAR_MAX_WIDTH, SIDEBAR_MIN_WIDTH } from '../lib/settings.js';

export { SIDEBAR_MAX_WIDTH, SIDEBAR_MIN_WIDTH };

export const DEFAULT_SIDEBAR_WIDTH = 288;
export const MIN_CONTENT_WIDTH = 420;
export const DEFAULT_RAIL_WIDTH = 60;
export const isMacPlatform = document.documentElement.dataset.platform === 'mac';

export function isWindowsPlatform(): boolean {
  return document.documentElement.dataset.platform === 'windows';
}

export function sidebarWidthBounds(): { min: number; max: number } {
  const railWidth =
    Number.parseFloat(
      getComputedStyle(document.documentElement).getPropertyValue('--rail-w'),
    ) || DEFAULT_RAIL_WIDTH;
  return {
    min: SIDEBAR_MIN_WIDTH,
    max: Math.max(
      SIDEBAR_MIN_WIDTH,
      Math.min(SIDEBAR_MAX_WIDTH, window.innerWidth - railWidth - MIN_CONTENT_WIDTH),
    ),
  };
}

export function clampSidebarWidth(width: number): number {
  const { min, max } = sidebarWidthBounds();
  return Math.min(max, Math.max(min, Math.round(width)));
}
