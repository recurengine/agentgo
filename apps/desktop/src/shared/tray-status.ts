export type TrayLanguage = 'zh-CN' | 'en';
export type TrayState = 'offline' | 'idle' | 'running' | 'blocked';

export interface TrayStatus {
  state: TrayState;
  running: number;
  blocked: number;
  language: TrayLanguage;
}

export interface TraySummary {
  running: number;
  pending: number;
}

export interface TrayIconRepresentation {
  /** Logical tray size in pixels. */
  size: number;
  scale: 1 | 2;
  dataUrl: string;
}

export interface TrayIconAsset {
  /** Description the image was painted for. */
  key: string;
  representations: readonly TrayIconRepresentation[];
}

export interface TrayReport {
  status: TrayStatus;
  icon?: TrayIconAsset;
}

const MAX_COUNT = 9_999;

export const TRAY_STATES: readonly TrayState[] = ['offline', 'idle', 'running', 'blocked'];
export const TRAY_STATUS_CHANNEL = 'tray:status';

/** A live summary drives the tray; absence means the summary stream is not connected. */
export function trayStatusFromSummary(
  summary: TraySummary | null,
  language: TrayLanguage,
): TrayStatus {
  if (summary === null) {
    return { state: 'offline', running: 0, blocked: 0, language };
  }
  const running = summary.running;
  const blocked = summary.pending;
  const state: TrayState = blocked > 0 ? 'blocked' : running > 0 ? 'running' : 'idle';
  return { state, running, blocked, language };
}

export function isTrayReport(value: unknown): value is TrayReport {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  if (!isTrayStatus(candidate.status)) return false;
  if (candidate.icon === undefined) return true;
  return isTrayIconAsset(candidate.icon);
}

function isTrayIconAsset(value: unknown): value is TrayIconAsset {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  if (typeof candidate.key !== 'string' || candidate.key.length === 0) return false;
  if (!Array.isArray(candidate.representations)) return false;
  return (
    candidate.representations.length > 0 &&
    candidate.representations.length <= 16 &&
    candidate.representations.every(isTrayIconRepresentation)
  );
}

function isTrayIconRepresentation(value: unknown): value is TrayIconRepresentation {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.size === 'number' &&
    Number.isInteger(candidate.size) &&
    candidate.size >= 8 &&
    candidate.size <= 64 &&
    (candidate.scale === 1 || candidate.scale === 2) &&
    typeof candidate.dataUrl === 'string' &&
    candidate.dataUrl.startsWith('data:image/png;base64,') &&
    candidate.dataUrl.length <= 256_000
  );
}

export function isTrayStatus(value: unknown): value is TrayStatus {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    TRAY_STATES.includes(candidate.state as TrayState) &&
    isCount(candidate.running) &&
    isCount(candidate.blocked) &&
    (candidate.language === 'zh-CN' || candidate.language === 'en')
  );
}

function isCount(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= MAX_COUNT
  );
}
