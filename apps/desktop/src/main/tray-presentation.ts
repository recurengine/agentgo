import { fillTemplate, resolveMessages } from '@agentgo/i18n';
import type { TrayStatus } from '../shared/tray-status.js';
import {
  trayIconKey,
  trayIconVisual,
  trayTitle,
  type TrayIconVisual,
} from '../shared/tray-visual.js';

export interface TrayPresentation {
  icon: TrayIconVisual;
  iconKey: string;
  /** macOS menu bar title; null on platforms without a tray title. */
  title: string | null;
  tooltip: string;
  statusLabel: string;
  showLabel: string;
  quitLabel: string;
}

export function trayPresentation(status: TrayStatus, platform: NodeJS.Platform): TrayPresentation {
  const copy = resolveMessages(status.language).desktop.tray;
  const icon = trayIconVisual(status, platform);
  const detail = stateDetail(status, copy);
  return {
    icon,
    iconKey: trayIconKey(icon),
    title: trayTitle(status, platform),
    tooltip: fillTemplate(copy.tooltip, { detail }),
    statusLabel: fillTemplate(copy.statusLine, { detail }),
    showLabel: copy.show,
    quitLabel: copy.quit,
  };
}

export function trayOfflineIconFileName(platform: NodeJS.Platform): string {
  return platform === 'darwin' ? 'trayOfflineTemplate.png' : 'tray-offline.png';
}

function stateDetail(
  status: TrayStatus,
  copy: ReturnType<typeof resolveMessages>['desktop']['tray'],
): string {
  if (status.state === 'offline') return copy.offline;
  if (status.state === 'idle') return copy.idle;
  if (status.state === 'blocked') {
    const blocked = fillTemplate(copy.blocked, { count: status.blocked });
    if (status.running === 0) return blocked;
    return fillTemplate(copy.blockedAndRunning, {
      blocked,
      running: fillTemplate(copy.running, { count: status.running }),
    });
  }
  return fillTemplate(copy.running, { count: status.running });
}
