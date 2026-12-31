import { join } from 'node:path';
import {
  isTrayStatus,
  type TrayIconAsset,
  type TrayIconRepresentation,
  type TrayStatus,
} from '../shared/tray-status.js';
import { trayIconTargets, type TrayIconVisual } from '../shared/tray-visual.js';
import { trayOfflineIconFileName, trayPresentation } from './tray-presentation.js';

export interface TrayImageLike {
  setTemplateImage(value: boolean): void;
}

export interface TrayLike {
  setImage(image: TrayImageLike): void;
  setTitle(title: string): void;
  setToolTip(tooltip: string): void;
  setContextMenu(menu: unknown): void;
  on(event: 'click', listener: () => void): void;
  destroy(): void;
}

export interface TrayMenuTemplateItem {
  label?: string;
  enabled?: boolean;
  type?: 'separator';
  click?: () => void;
}

export interface TrayBackend {
  loadImage(path: string): TrayImageLike;
  loadIcon(representations: readonly TrayIconRepresentation[]): TrayImageLike;
  createTray(image: TrayImageLike): TrayLike;
  buildMenu(template: TrayMenuTemplateItem[]): unknown;
}

export interface TraySnapshot {
  status: TrayStatus;
  tooltip: string;
  iconKey: string;
  title: string | null;
}

export interface TrayHandle {
  setStatus(status: TrayStatus, icon?: TrayIconAsset): void;
  snapshot(): TraySnapshot;
  destroy(): void;
}

export interface CreateTrayOptions {
  assetsDir: string;
  backend: TrayBackend;
  onShow: () => void;
  onQuit: () => void;
  initialStatus?: TrayStatus;
  platform?: NodeJS.Platform;
}

const DEFAULT_STATUS: TrayStatus = {
  state: 'offline',
  running: 0,
  blocked: 0,
  language: 'zh-CN',
};

export function createTray(options: CreateTrayOptions): TrayHandle {
  const platform = options.platform ?? process.platform;
  const initialImage = options.backend.loadImage(
    join(options.assetsDir, trayOfflineIconFileName(platform)),
  );
  if (platform === 'darwin') initialImage.setTemplateImage(true);
  const tray = options.backend.createTray(initialImage);
  if (platform === 'darwin') tray.setTitle('');
  if (platform !== 'darwin') {
    tray.on('click', () => options.onShow());
  }
  let lastStatusKey = '';
  let lastIconKey = '';
  let lastTitle: string | null = platform === 'darwin' ? '' : null;
  let current: TrayStatus = options.initialStatus ?? DEFAULT_STATUS;

  const apply = (status: TrayStatus, icon?: TrayIconAsset): void => {
    current = status;
    const presentation = trayPresentation(status, platform);
    const statusKey = `${status.state}:${String(status.running)}:${String(status.blocked)}:${status.language}`;
    if (statusKey !== lastStatusKey) {
      lastStatusKey = statusKey;
      tray.setToolTip(presentation.tooltip);
      tray.setContextMenu(
        options.backend.buildMenu([
          { label: presentation.statusLabel, enabled: false },
          { type: 'separator' },
          { label: presentation.showLabel, click: () => options.onShow() },
          { label: presentation.quitLabel, click: () => options.onQuit() },
        ]),
      );
    }
    if (platform === 'darwin' && presentation.title !== lastTitle) {
      lastTitle = presentation.title;
      tray.setTitle(presentation.title ?? '');
    }
    const representations = matchingRepresentations(
      presentation.icon,
      presentation.iconKey,
      platform,
      icon,
    );
    if (representations !== null && lastIconKey !== presentation.iconKey) {
      const image = options.backend.loadIcon(representations);
      if (platform === 'darwin') image.setTemplateImage(true);
      tray.setImage(image);
      lastIconKey = presentation.iconKey;
    }
  };

  apply(options.initialStatus ?? DEFAULT_STATUS);

  return {
    setStatus(next: TrayStatus, icon?: TrayIconAsset): void {
      if (isTrayStatus(next)) apply(next, icon);
    },
    snapshot(): TraySnapshot {
      const presentation = trayPresentation(current, platform);
      return {
        status: current,
        tooltip: presentation.tooltip,
        iconKey: presentation.iconKey,
        title: presentation.title,
      };
    },
    destroy(): void {
      tray.destroy();
    },
  };
}

function matchingRepresentations(
  visual: TrayIconVisual,
  iconKey: string,
  platform: NodeJS.Platform,
  icon: TrayIconAsset | undefined,
): readonly TrayIconRepresentation[] | null {
  if (icon === undefined || icon.key !== iconKey) return null;
  const targets = trayIconTargets(visual, platform);
  if (icon.representations.length !== targets.length) return null;
  const seen = new Set<string>();
  for (const representation of icon.representations) {
    seen.add(`${String(representation.size)}@${String(representation.scale)}`);
  }
  for (const target of targets) {
    if (!seen.has(`${String(target.size)}@${String(target.scale)}`)) return null;
  }
  return icon.representations;
}
