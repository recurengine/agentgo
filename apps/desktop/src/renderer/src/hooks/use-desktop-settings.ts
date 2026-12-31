import { useCallback, useEffect, useState } from 'react';
import { resolveDesktopDefaultServerUrl } from '../lib/build-info.js';
import {
  normalizeServerUrl,
  readSettings,
  resolveInitialServerUrl,
  resolveTheme,
  writeSettings,
  type DesktopSettings,
} from '../lib/settings.js';

export interface UseDesktopSettingsOptions {
  initialSettings?: DesktopSettings | undefined;
  storage: Pick<Storage, 'getItem' | 'setItem'>;
  serverUrlOverride?: string | null | undefined;
}

export interface DesktopSettingsController {
  settings: DesktopSettings;
  updateSettings: (next: DesktopSettings) => void;
  updateRuntimeServerUrl: (serverUrl: string) => void;
  updateSidebarWidth: (width: number | null) => void;
  serverUrl: string;
  devServerUrlOverride: string | null;
}

/**
 * Owns persisted desktop settings, the runtime server URL and the theme
 * side effect. The server address is never persisted locally; it lives in
 * memory and is fed by the Daemon.
 */
export function useDesktopSettings({
  initialSettings,
  storage,
  serverUrlOverride,
}: UseDesktopSettingsOptions): DesktopSettingsController {
  const [settings, setSettings] = useState<DesktopSettings>(
    () => initialSettings ?? readSettings(storage),
  );
  const devServerUrlOverride = normalizeServerUrl(serverUrlOverride);
  const [serverUrl, setServerUrl] = useState<string>(() =>
    resolveInitialServerUrl({
      devOverride: devServerUrlOverride,
      buildDefaultUrl: resolveDesktopDefaultServerUrl(),
    }),
  );

  const updateSettings = (next: DesktopSettings): void => {
    setSettings(next);
    writeSettings(storage, next);
  };

  const updateRuntimeServerUrl = useCallback((next: string): void => {
    const normalized = normalizeServerUrl(next);
    if (normalized !== null) setServerUrl(normalized);
  }, []);

  const updateSidebarWidth = (width: number | null): void => {
    setSettings((previous) => {
      if (previous.sidebarWidth === width) return previous;
      const next = { ...previous, sidebarWidth: width };
      writeSettings(storage, next);
      return next;
    });
  };

  useEffect(() => {
    const request = window.agentgo?.setKeepAwake?.(settings.keepAwake);
    void request?.catch(() => undefined);
  }, [settings.keepAwake]);

  useEffect(() => {
    document.documentElement.lang = settings.language;
    document.documentElement.dataset.language = settings.language;
  }, [settings.language]);

  useEffect(() => {
    const media = window.matchMedia?.('(prefers-color-scheme: dark)') ?? null;
    const resolved = resolveTheme(settings.theme, media?.matches ?? false);
    document.documentElement.dataset.theme = resolved;
    if (media === null) return;
    const onChange = (): void => {
      if (settings.theme === 'system') {
        document.documentElement.dataset.theme = resolveTheme('system', media.matches);
      }
    };
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, [settings.theme]);

  return {
    settings,
    updateSettings,
    updateRuntimeServerUrl,
    updateSidebarWidth,
    serverUrl,
    devServerUrlOverride,
  };
}
