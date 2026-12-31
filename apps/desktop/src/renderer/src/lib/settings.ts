import { DEFAULT_SERVER_URL, normalizeServerUrl } from '@agentgo/core/server-url';
import type { Language } from '@agentgo/i18n';

export { normalizeServerUrl };

export type ThemeChoice = 'system' | 'light' | 'dark';

export type { Language };

export const SIDEBAR_MIN_WIDTH = 200;
export const SIDEBAR_MAX_WIDTH = 560;

export interface DesktopSettings {
  theme: ThemeChoice;
  language: Language;
  /** 列表栏宽度（px）；null 表示使用响应式默认宽度。 */
  sidebarWidth: number | null;
  /** 显示工具调用块；false（默认）时将命令/编辑等折叠进过程组摘要。 */
  showToolCallBlocks: boolean;
  /** 应用运行期间保持电脑唤醒；默认关闭。 */
  keepAwake: boolean;
}

const key = 'agentgo.desktop.settings';

export const defaultSettings: DesktopSettings = {
  theme: 'system',
  language: 'zh-CN',
  sidebarWidth: null,
  showToolCallBlocks: false,
  keepAwake: false,
};

export function readSettings(storage: Pick<Storage, 'getItem'>): DesktopSettings {
  try {
    const raw = storage.getItem(key);
    if (raw === null) return { ...defaultSettings };
    const parsed = JSON.parse(raw) as Partial<DesktopSettings>;
    return {
      theme:
        parsed.theme === 'light' || parsed.theme === 'dark' || parsed.theme === 'system'
          ? parsed.theme
          : 'system',
      language: parsed.language === 'en' ? 'en' : 'zh-CN',
      sidebarWidth:
        typeof parsed.sidebarWidth === 'number' &&
        Number.isFinite(parsed.sidebarWidth) &&
        parsed.sidebarWidth > 0
          ? Math.min(
              SIDEBAR_MAX_WIDTH,
              Math.max(SIDEBAR_MIN_WIDTH, Math.round(parsed.sidebarWidth)),
            )
          : null,
      showToolCallBlocks: parsed.showToolCallBlocks === true,
      keepAwake: parsed.keepAwake === true,
    };
  } catch {
    return { ...defaultSettings };
  }
}

export function writeSettings(
  storage: Pick<Storage, 'setItem'>,
  settings: DesktopSettings,
): void {
  storage.setItem(key, JSON.stringify(settings));
}

/**
 * First-paint server address before the Daemon session is available. The
 * authoritative address always comes from the Daemon afterwards.
 */
export function resolveInitialServerUrl(options: {
  devOverride?: string | null;
  buildDefaultUrl?: string | null;
} = {}): string {
  return (
    normalizeServerUrl(options.devOverride) ??
    normalizeServerUrl(options.buildDefaultUrl) ??
    DEFAULT_SERVER_URL
  );
}

/** Only honor the Vite env override in dev; packaged builds stay unchanged. */
export function resolveDevServerUrlOverride(env: {
  DEV?: boolean;
  VITE_AGENTGO_SERVER_URL?: string;
}): string | null {
  if (env.DEV !== true) return null;
  return normalizeServerUrl(env.VITE_AGENTGO_SERVER_URL);
}

export function resolveTheme(choice: ThemeChoice, systemPrefersDark: boolean): 'light' | 'dark' {
  if (choice === 'light' || choice === 'dark') return choice;
  return systemPrefersDark ? 'dark' : 'light';
}
