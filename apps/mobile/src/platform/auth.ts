import { fetch as expoFetch } from 'expo/fetch';
import { createServerAuth, type ServerAuth, type ServerAuthTokens } from '@agentgo/client/server';
import { mobileClientInfo } from './client-info.js';
import { appLog } from './logging/index.js';
import type { MobileState } from './storage.js';

export interface MobileAuthOptions {
  serverUrl: string;
  fetch?: typeof globalThis.fetch;
  read(): MobileState | null;
  write(tokens: ServerAuthTokens | null): Promise<void>;
  onAuthLost?: (error?: unknown) => void;
  /** 覆盖刷新瞬时失败的重试延迟（毫秒），默认 1 秒。 */
  refreshRetryDelayMs?: number;
}

/** 把刷新后的四项令牌合并进移动端状态；null 表示清除登录态。 */
export function withAuthTokens(
  state: MobileState,
  tokens: ServerAuthTokens | null,
): MobileState {
  if (tokens === null) {
    return {
      ...state,
      accessToken: null,
      refreshToken: null,
      accessExpiresAt: 0,
      refreshExpiresAt: 0,
    };
  }
  return {
    ...state,
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
    accessExpiresAt: tokens.accessExpiresAt,
    refreshExpiresAt: tokens.refreshExpiresAt,
  };
}

/** 登出顺序：先尽力撤销服务端会话，再清除本机凭据。 */
export async function revokeMobileSession(
  auth: Pick<ServerAuth, 'logout'> | null,
  clearLocal: () => Promise<void>,
): Promise<void> {
  if (auth !== null) await auth.logout().catch(() => undefined);
  await clearLocal();
}

/** 移动端可刷新凭据源；令牌通过 App 的状态写入 SecureStore。 */
export function createMobileAuth(options: MobileAuthOptions): ServerAuth {
  return createServerAuth({
    baseUrl: options.serverUrl,
    client: mobileClientInfo(),
    fetch: options.fetch ?? (expoFetch as unknown as typeof globalThis.fetch),
    onAuthLost: (error) => {
      appLog.warn('auth_lost', error === undefined ? undefined : { error });
      options.onAuthLost?.(error);
    },
    onRefreshError: (error) => {
      appLog.warn('refresh_failed', { error });
    },
    onRefreshed: (expires) => {
      appLog.info('token_refreshed', expires);
    },
    onTokenPersistError: (error) => {
      appLog.warn('token_persist_failed', { error });
    },
    ...(options.refreshRetryDelayMs === undefined
      ? {}
      : { refreshRetryDelayMs: options.refreshRetryDelayMs }),
    store: {
      get: () => {
        const state = options.read();
        if (
          state === null ||
          state.accessToken === null ||
          state.refreshToken === null
        ) {
          return null;
        }
        return {
          accessToken: state.accessToken,
          refreshToken: state.refreshToken,
          accessExpiresAt: state.accessExpiresAt,
          refreshExpiresAt: state.refreshExpiresAt,
        };
      },
      set: (tokens) => options.write(tokens),
      clear: () => options.write(null),
    },
  });
}
