import logoSource from '../../../../../../logo.svg?raw';
import type { TrayIconAsset, TrayIconRepresentation } from '../../../shared/tray-status.js';
import {
  trayIconKey,
  trayIconTargets,
  type TrayIconVisual,
} from '../../../shared/tray-visual.js';

const TRAY_FONT =
  "'SF Pro Display', 'Segoe UI', 'Helvetica Neue', Arial, sans-serif";
const BADGE_COLORS = {
  green: { background: '#4ade80', foreground: '#063b24' },
  yellow: { background: '#ffb020', foreground: '#092c55' },
} as const;
const LOGO = parseLogoMark(logoSource);

interface LogoMark {
  path: string;
  fillRule: CanvasFillRule;
  color: string;
  viewBox: { x: number; y: number; width: number; height: number };
}

export interface TrayIconPainter {
  /** Returns a PNG data URL, or null when painting is unavailable. */
  paint(visual: TrayIconVisual, size: number, scale: 1 | 2): string | null;
}

export function createTrayIconCache(painter: TrayIconPainter): {
  get(visual: TrayIconVisual, platform: NodeJS.Platform): TrayIconAsset | null;
} {
  const cache = new Map<string, TrayIconAsset | null>();
  return {
    get(visual, platform): TrayIconAsset | null {
      const key = trayIconKey(visual);
      const cacheKey = `${platform}:${key}`;
      const cached = cache.get(cacheKey);
      if (cached !== undefined) return cached;
      const representations: TrayIconRepresentation[] = [];
      for (const target of trayIconTargets(visual, platform)) {
        const dataUrl = painter.paint(visual, target.size, target.scale);
        if (dataUrl === null) return null;
        representations.push({ ...target, dataUrl });
      }
      const asset = { key, representations };
      cache.set(cacheKey, asset);
      return asset;
    },
  };
}

/**
 * Paints the tray directly from the project logo. The window may be hidden;
 * the canvas never enters the DOM.
 */
export const trayIconPainter: TrayIconPainter = {
  paint(visual, size, scale): string | null {
    if (typeof OffscreenCanvas === 'undefined' || typeof Path2D === 'undefined') return null;
    try {
      const canvas = document.createElement('canvas');
      canvas.width = size * scale;
      canvas.height = size * scale;
      const context = canvas.getContext('2d');
      if (context === null) return null;
      context.scale((size * scale) / 20, (size * scale) / 20);
      paintTrayIcon(context, visual);
      return canvas.toDataURL('image/png');
    } catch {
      return null;
    }
  },
};

export function paintTrayIcon(
  context: CanvasRenderingContext2D,
  visual: TrayIconVisual,
): void {
  if (visual.kind === 'mac') {
    drawLogo(context, '#000000', visual.tone === 'offline' ? 0.45 : 1);
    return;
  }
  const offline = visual.base === 'offline';
  drawLogo(context, offline ? '#808080' : LOGO.color, 1);
  if (!offline && visual.badge !== null) {
    clearBadgeGap(context, visual.badge.label);
    drawBadge(context, visual.badge.tone, visual.badge.label);
  }
}

function drawLogo(
  context: CanvasRenderingContext2D,
  color: string,
  opacity: number,
): void {
  const { viewBox } = LOGO;
  const scale = Math.min(20 / viewBox.width, 20 / viewBox.height);
  context.save();
  context.globalAlpha = opacity;
  context.fillStyle = color;
  context.translate(
    (20 - viewBox.width * scale) / 2 - viewBox.x * scale,
    (20 - viewBox.height * scale) / 2 - viewBox.y * scale,
  );
  context.scale(scale, scale);
  context.fill(new Path2D(LOGO.path), LOGO.fillRule);
  context.restore();
}

function badgeGeometry(label: string): { x: number; y: number; width: number; height: number } {
  const centerY = 14.1;
  const rightEdge = 18.15;
  const height = 8.1;
  const width = label.length <= 1 ? 8.1 : 5.4 + label.length * 2.5;
  return { x: rightEdge - width, y: centerY - height / 2, width, height };
}

const BADGE_GAP = 1.1;

/**
 * The logo has a transparent background, so the separation around the badge
 * is cut out of the logo's own alpha instead of painted in a background color.
 */
function clearBadgeGap(context: CanvasRenderingContext2D, label: string): void {
  const badge = badgeGeometry(label);
  context.save();
  context.globalCompositeOperation = 'destination-out';
  context.fillStyle = '#000000';
  roundedRect(
    context,
    badge.x - BADGE_GAP,
    badge.y - BADGE_GAP,
    badge.width + BADGE_GAP * 2,
    badge.height + BADGE_GAP * 2,
    (badge.height + BADGE_GAP * 2) / 2,
  );
  context.fill();
  context.restore();
}

function drawBadge(
  context: CanvasRenderingContext2D,
  tone: 'green' | 'yellow',
  label: string,
): void {
  const colors = BADGE_COLORS[tone];
  const badge = badgeGeometry(label);
  context.save();
  context.fillStyle = colors.background;
  roundedRect(
    context,
    badge.x,
    badge.y,
    badge.width,
    badge.height,
    badge.height / 2,
  );
  context.fill();
  const fontSize = label.length <= 1 ? 5.55 : label.length === 2 ? 4.95 : 4.05;
  context.fillStyle = colors.foreground;
  context.font = `800 ${String(fontSize)}px ${TRAY_FONT}`;
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.fillText(label, badge.x + badge.width / 2, 14.1 + 0.15);
  context.restore();
}

function roundedRect(
  context: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): void {
  const r = Math.min(radius, width / 2, height / 2);
  context.beginPath();
  context.moveTo(x + r, y);
  context.arcTo(x + width, y, x + width, y + height, r);
  context.arcTo(x + width, y + height, x, y + height, r);
  context.arcTo(x, y + height, x, y, r);
  context.arcTo(x, y, x + width, y, r);
  context.closePath();
}

function parseLogoMark(source: string): LogoMark {
  const pathTag = source.match(/<path\b[^>]*>/s)?.[0] ?? '';
  const path = /\bd="([^"]+)"/.exec(pathTag)?.[1]?.trim() ?? '';
  const viewBoxMatch = /\bviewBox="([^"]+)"/.exec(source)?.[1]?.trim().split(/[\s,]+/);
  if (path.length === 0 || viewBoxMatch === undefined || viewBoxMatch.length !== 4) {
    throw new Error('logo.svg must contain one path and a four-value viewBox');
  }
  const [x = 0, y = 0, width = 0, height = 0] = viewBoxMatch.map(Number);
  if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) {
    throw new Error('logo.svg has an invalid viewBox');
  }
  return {
    path,
    fillRule: /\bfill-rule="evenodd"/.test(pathTag) ? 'evenodd' : 'nonzero',
    color: /\bfill="(#[0-9a-fA-F]{3,8})"/.exec(pathTag)?.[1] ?? '#0159c3',
    viewBox: { x, y, width, height },
  };
}

export const trayIconAssets = createTrayIconCache(trayIconPainter);
