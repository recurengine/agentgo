import type { TrayStatus } from './tray-status.js';

export type TrayBadgeTone = 'green' | 'yellow';

export interface TrayIconBadge {
  tone: TrayBadgeTone;
  label: string;
}

/**
 * What the tray image itself shows. Text-only differences (tooltip and menu)
 * and the macOS title are deliberately outside this description, so they do
 * not force the image to be redrawn.
 */
export type TrayIconVisual =
  | { kind: 'mac'; tone: 'normal' | 'offline' }
  | {
      kind: 'colored';
      base: 'brand' | 'offline';
      badge: TrayIconBadge | null;
    };

export interface TrayIconTarget {
  size: number;
  scale: 1 | 2;
}

const COMPACT_LIMIT = 99;

export function compactTrayCount(count: number): string | null {
  if (!Number.isFinite(count) || count <= 0) return null;
  if (count > COMPACT_LIMIT) return `${COMPACT_LIMIT}+`;
  return String(Math.trunc(count));
}

export function trayBadge(status: TrayStatus): TrayIconBadge | null {
  if (status.state === 'offline') return null;
  if (status.blocked > 0) {
    const label = compactTrayCount(status.blocked);
    return label === null ? null : { tone: 'yellow', label };
  }
  if (status.running > 0) {
    const label = compactTrayCount(status.running);
    return label === null ? null : { tone: 'green', label };
  }
  return null;
}

export function trayIconVisual(
  status: TrayStatus,
  platform: NodeJS.Platform,
): TrayIconVisual {
  if (platform === 'darwin') {
    return {
      kind: 'mac',
      tone: status.state === 'offline' ? 'offline' : 'normal',
    };
  }
  if (status.state === 'offline') {
    return { kind: 'colored', base: 'offline', badge: null };
  }
  return { kind: 'colored', base: 'brand', badge: trayBadge(status) };
}

/** macOS menu bar title; other platforms have no title. */
export function trayTitle(status: TrayStatus, platform: NodeJS.Platform): string | null {
  if (platform !== 'darwin') return null;
  if (status.state === 'offline') return '';
  if (status.blocked > 0) {
    const blocked = compactTrayCount(status.blocked);
    const active = compactTrayCount(status.blocked + status.running);
    if (blocked !== null && active !== null) return `${blocked}·${active}`;
  }
  return compactTrayCount(status.running) ?? '';
}

export function trayIconKey(visual: TrayIconVisual): string {
  if (visual.kind === 'mac') return `mac:${visual.tone}`;
  const badge = visual.badge === null ? '-' : `${visual.badge.tone}:${visual.badge.label}`;
  return `colored:${visual.base}:${badge}`;
}

/**
 * Electron stores one logical image with density variants, not several logical
 * sizes. Pick the platform's menu bar / tray slot size and let the OS scale it.
 */
export function trayIconSize(visual: TrayIconVisual, platform: NodeJS.Platform): number {
  if (visual.kind === 'mac') return 18;
  return platform === 'win32' ? 18 : 20;
}

export function trayIconTargets(
  visual: TrayIconVisual,
  platform: NodeJS.Platform,
): TrayIconTarget[] {
  const size = trayIconSize(visual, platform);
  return [
    { size, scale: 1 },
    { size, scale: 2 },
  ];
}
