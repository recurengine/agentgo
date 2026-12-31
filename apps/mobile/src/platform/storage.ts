import * as SecureStore from 'expo-secure-store';
import {
  PREVIEW_CACHE_DEFAULT_MAX_BYTES,
} from '@agentgo/core/mobile';
import { normalizeCacheMaxBytes } from './preview-cache.js';
import type { LanguagePreference } from '@agentgo/i18n';
import type { ThemePreference } from './preferences.js';

export interface MobileComputer {
  id: string;
  name: string;
  pairingKey: string;
  online?: boolean;
}

export interface MobileState {
  serverUrl: string;
  accessToken: string | null;
  refreshToken: string | null;
  accessExpiresAt: number;
  refreshExpiresAt: number;
  email: string | null;
  name: string | null;
  deviceId: string;
  computers: MobileComputer[];
  activeComputerId?: string;
  activeSessionId?: string;
  theme: ThemePreference;
  language: LanguagePreference;
  /** 显示工具调用块；false（默认）时将命令/编辑等折叠进过程组摘要。 */
  showToolCallBlocks: boolean;
  previewCacheMaxBytes: number;
}

const storageKey = 'agentgo.mobile.state';

export function newState(serverUrl = '', deviceId = ''): MobileState {
  return {
    serverUrl,
    accessToken: null,
    refreshToken: null,
    accessExpiresAt: 0,
    refreshExpiresAt: 0,
    email: null,
    name: null,
    deviceId,
    computers: [],
    theme: 'system',
    language: 'system',
    showToolCallBlocks: false,
    previewCacheMaxBytes: PREVIEW_CACHE_DEFAULT_MAX_BYTES,
  };
}

export async function loadState(deviceId = ''): Promise<MobileState | null> {
  try {
    const raw = await SecureStore.getItemAsync(storageKey);
    if (raw === null) return null;
    const parsed = JSON.parse(raw) as Partial<MobileState>;
    const accessToken =
      typeof parsed.accessToken === 'string' && parsed.accessToken.length > 0
        ? parsed.accessToken
        : null;
    const refreshToken =
      typeof parsed.refreshToken === 'string' && parsed.refreshToken.length > 0
        ? parsed.refreshToken
        : null;
    // Old single-token state (or any state without refresh) is treated as logged out.
    const authenticated = accessToken !== null && refreshToken !== null;
    const computers = sanitizeComputers(parsed.computers);
    const activeComputer =
      typeof parsed.activeComputerId === 'string'
        ? computers.find((computer) => computer.id === parsed.activeComputerId)
        : undefined;
    return {
      serverUrl: typeof parsed.serverUrl === 'string' ? parsed.serverUrl : '',
      accessToken: authenticated ? accessToken : null,
      refreshToken: authenticated ? refreshToken : null,
      accessExpiresAt:
        authenticated && typeof parsed.accessExpiresAt === 'number'
          ? parsed.accessExpiresAt
          : 0,
      refreshExpiresAt:
        authenticated && typeof parsed.refreshExpiresAt === 'number'
          ? parsed.refreshExpiresAt
          : 0,
      email: typeof parsed.email === 'string' ? parsed.email : null,
      name: typeof parsed.name === 'string' ? parsed.name : null,
      deviceId,
      computers,
      ...(activeComputer === undefined ? {} : { activeComputerId: activeComputer.id }),
      ...(activeComputer === undefined || typeof parsed.activeSessionId !== 'string'
        ? {}
        : { activeSessionId: parsed.activeSessionId }),
      theme:
        parsed.theme === 'light' || parsed.theme === 'dark' || parsed.theme === 'system'
          ? parsed.theme
          : 'system',
      language:
        parsed.language === 'zh-CN' || parsed.language === 'en' || parsed.language === 'system'
          ? parsed.language
          : 'system',
      showToolCallBlocks: parsed.showToolCallBlocks === true,
      previewCacheMaxBytes: normalizeCacheMaxBytes(parsed.previewCacheMaxBytes),
    };
  } catch {
    return null;
  }
}

function sanitizeComputers(value: unknown): MobileComputer[] {
  if (!Array.isArray(value)) return [];
  const computers: MobileComputer[] = [];
  for (const item of value) {
    if (item === null || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    if (
      typeof record.id !== 'string' ||
      typeof record.pairingKey !== 'string' ||
      record.pairingKey.length === 0
    ) {
      continue;
    }
    computers.push({
      id: record.id,
      name: typeof record.name === 'string' ? record.name : '',
      pairingKey: record.pairingKey,
      ...(typeof record.online === 'boolean' ? { online: record.online } : {}),
    });
  }
  return computers;
}

export async function saveState(state: MobileState): Promise<void> {
  await SecureStore.setItemAsync(storageKey, JSON.stringify(state));
}

export async function clearState(): Promise<void> {
  await SecureStore.deleteItemAsync(storageKey);
}
