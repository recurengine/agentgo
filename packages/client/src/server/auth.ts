import { Code, ConnectError, createClient, type Client } from '@connectrpc/connect';
import { createGrpcWebTransport } from '@connectrpc/connect-web';
import { AuthService, ServerErrorCode } from '@agentgo/proto/server';
import { clientInfoInterceptor, type ServerClientInfo } from './client-info.js';
import { serverError } from '../errors/index.js';

export interface ServerAuthTokens {
  accessToken: string;
  refreshToken: string;
  accessExpiresAt: number;
  refreshExpiresAt: number;
}

export interface ServerAuthStore {
  get(): ServerAuthTokens | null | Promise<ServerAuthTokens | null>;
  set(tokens: ServerAuthTokens): void | Promise<void>;
  clear(): void | Promise<void>;
}

export interface ServerAuth {
  getAccessToken(): Promise<string | null>;
  /** 最近一次已知的 access token（不触发刷新）；用于需要同步令牌的旧适配器。 */
  peekAccessToken(): string | null;
  refresh(): Promise<string | null>;
  setTokens(tokens: ServerAuthTokens): Promise<void>;
  logout(): Promise<void>;
}

export interface ServerAuthOptions {
  baseUrl: string;
  store: ServerAuthStore;
  fetch?: typeof globalThis.fetch;
  /** 服务端明确拒绝当前 refresh token、登录态已清除后通知；error 为该次拒绝错误。 */
  onAuthLost?: (error?: unknown) => void;
  /** 非鉴权拒绝的刷新失败（网络错误、响应丢失等）；登录态保留，刷新会自动重试一次。 */
  onRefreshError?: (error: unknown) => void;
  /** 刷新成功完成轮换后上报新令牌的过期时间（不含令牌内容）。 */
  onRefreshed?: (expires: { accessExpiresAt: number; refreshExpiresAt: number }) => void;
  /** 令牌写入持久化存储失败；新令牌仍保留在内存中并继续生效。 */
  onTokenPersistError?: (error: unknown) => void;
  /** 刷新瞬时失败后的重试延迟（毫秒）；默认 1000，需小于服务端 30 秒重用宽限。 */
  refreshRetryDelayMs?: number;
  /** 客户端元数据；提供后登录、刷新、登出等 auth RPC 也携带元数据请求头。 */
  client?: ServerClientInfo;
}

const REFRESH_SKEW_MS = 30_000;
const REFRESH_RETRY_DELAY_MS = 1_000;

/**
 * 服务端会话的可刷新凭据源。单飞刷新；网络错误保留会话，
 * 只有 refresh 被服务端拒绝时才清理并通知登录失效。
 */
export function createServerAuth(options: ServerAuthOptions): ServerAuth {
  const raw = rawAuthClient(options.baseUrl, options.fetch, options.client);
  const retryDelayMs = options.refreshRetryDelayMs ?? REFRESH_RETRY_DELAY_MS;
  let cached: ServerAuthTokens | null = null;
  let loaded = false;
  let refreshPromise: Promise<string | null> | null = null;
  let authLost = false;

  async function load(): Promise<ServerAuthTokens | null> {
    if (!loaded) {
      cached = (await options.store.get()) ?? null;
      loaded = true;
    }
    return cached;
  }

  async function save(tokens: ServerAuthTokens | null): Promise<void> {
    // 先更新内存缓存：即使持久化失败，也已轮换的新令牌不会丢失，
    // 后续保存操作会再次把最新值写入存储。
    cached = tokens;
    loaded = true;
    try {
      if (tokens === null) await options.store.clear();
      else await options.store.set(tokens);
    } catch (error) {
      options.onTokenPersistError?.(error);
    }
  }

  function markAuthLost(error?: unknown): null {
    authLost = true;
    options.onAuthLost?.(error);
    return null;
  }

  async function requestTokens(current: ServerAuthTokens): Promise<ServerAuthTokens> {
    const reply = await raw.refresh({ refreshToken: current.refreshToken });
    if (reply.tokens === undefined) {
      throw new ConnectError('refresh returned no tokens', Code.Internal);
    }
    return {
      accessToken: reply.tokens.accessToken,
      refreshToken: reply.tokens.refreshToken,
      accessExpiresAt: Number(reply.tokens.accessExpiresAt),
      refreshExpiresAt: Number(reply.tokens.refreshExpiresAt),
    };
  }

  async function doRefresh(): Promise<string | null> {
    const current = await load();
    if (current === null || current.refreshToken.length === 0) {
      await save(null);
      return markAuthLost();
    }
    // 网络错误或响应丢失时服务端可能已经完成轮换；在 30 秒宽限内重试一次，
    // 服务端会返回后继令牌而不撤销会话。
    for (let attempt = 0; ; attempt += 1) {
      try {
        const next = await requestTokens(current);
        await save(next);
        authLost = false;
        options.onRefreshed?.({
          accessExpiresAt: next.accessExpiresAt,
          refreshExpiresAt: next.refreshExpiresAt,
        });
        return next.accessToken;
      } catch (error) {
        if (isAuthLost(error)) {
          await save(null);
          return markAuthLost(error);
        }
        options.onRefreshError?.(error);
        if (attempt >= 1) throw error;
        await sleep(retryDelayMs);
      }
    }
  }

  async function refresh(): Promise<string | null> {
    if (authLost) return null;
    if (refreshPromise === null) {
      refreshPromise = doRefresh().finally(() => {
        refreshPromise = null;
      });
    }
    return refreshPromise;
  }

  return {
    async getAccessToken() {
      const current = await load();
      if (current === null || authLost) return null;
      if (Date.now() + REFRESH_SKEW_MS < current.accessExpiresAt) {
        return current.accessToken;
      }
      if (current.refreshToken.length > 0) return refresh();
      return current.accessToken.length > 0 ? current.accessToken : null;
    },
    peekAccessToken() {
      return cached !== null && !authLost ? cached.accessToken : null;
    },
    refresh,
    async setTokens(tokens) {
      authLost = false;
      await save(tokens);
    },
    async logout() {
      const current = await load();
      if (current !== null && current.refreshToken.length > 0) {
        await raw.logout({ refreshToken: current.refreshToken }).catch(() => undefined);
      }
      await save(null);
      authLost = false;
    },
  };
}

function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function rawAuthClient(
  baseUrl: string,
  fetch?: typeof globalThis.fetch,
  client?: ServerClientInfo,
): Client<typeof AuthService> {
  const transport = createGrpcWebTransport({
    baseUrl,
    ...(client === undefined ? {} : { interceptors: [clientInfoInterceptor(client)] }),
    ...(fetch === undefined ? {} : { fetch }),
  });
  return createClient(AuthService, transport);
}

function isAuthLost(error: unknown): boolean {
  return serverError(error)?.code === ServerErrorCode.REFRESH_TOKEN_INVALID;
}
