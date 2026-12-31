import { Code, ConnectError } from '@connectrpc/connect';
import {
  createServerAuth,
  createServerClients,
  type ServerAuth,
  type ServerAuthStore,
  type ServerAuthTokens,
  type ServerClients,
} from '@agentgo/client/server';
import type { CredentialVault } from '@agentgo/core/credentials';
import { DEFAULT_SERVER_URL, normalizeServerUrl } from '@agentgo/core/server-url';
import { LoginStatus } from '@agentgo/proto/server';
import type { LoginReply, LoginRequest, PollLoginReply } from '@agentgo/proto/server';
import type { DaemonDatabase } from '../store/index.js';
import { SettingsRepository } from '../store/index.js';
import { daemonClientInfo } from './client-info.js';

const SERVER_URL_KEY = 'cloud.serverUrl';
const SERVER_URL_PREFERENCE_KEY = 'cloud.serverUrlPreference';
const SESSION_KEY = 'cloud.session';

export interface StoredCloudSession {
  userId: string;
  email: string;
  name: string;
  tokenRef: string;
  refreshExpiresAt: number;
}

export type CloudSessionClearReason = 'logout' | 'auth-lost' | 'server-change';

export interface CloudSessionUser {
  id: bigint;
  email: string;
  name: string;
}

export interface CloudSessionView {
  loggedIn: boolean;
  user?: CloudSessionUser;
  serverUrl: string;
  offline: boolean;
  hasServerUrlPreference: boolean;
  preferenceServerUrl: string;
}

export interface CloudLoginPollResult {
  status: LoginStatus;
  user?: CloudSessionUser;
  intervalSeconds: number;
}

export interface CloudSessionOptions {
  db: DaemonDatabase;
  vault: CredentialVault;
  defaultServerUrl?: string;
  fetch?: typeof globalThis.fetch;
  createServer?: typeof createServerClients;
  onCleared?: (reason: CloudSessionClearReason) => void;
}

/**
 * Daemon 持有的服务端用户会话。
 * 设置表只保存 refresh token 的 vault 引用；access token 只存在于内存。
 */
export class CloudSessionStore {
  private readonly settings: SettingsRepository;
  private readonly vault: CredentialVault;
  private readonly fetchImpl: typeof globalThis.fetch;
  private readonly createServer: typeof createServerClients;
  private readonly onCleared: ((reason: CloudSessionClearReason) => void) | undefined;
  private serverUrl: string;
  private preferenceServerUrl: string | null;
  private session: StoredCloudSession | null = null;
  private auth: ServerAuth | null = null;
  private offline = false;

  constructor(private readonly options: CloudSessionOptions) {
    this.settings = new SettingsRepository(options.db);
    this.vault = options.vault;
    this.fetchImpl = options.fetch ?? globalThis.fetch;
    this.createServer = options.createServer ?? createServerClients;
    this.onCleared = options.onCleared;
    this.serverUrl =
      readStringSetting(this.settings, SERVER_URL_KEY) ??
      normalizeServerUrl(options.defaultServerUrl ?? '') ??
      DEFAULT_SERVER_URL;
    const storedPreference = readStringSetting(this.settings, SERVER_URL_PREFERENCE_KEY);
    this.preferenceServerUrl =
      storedPreference === null ? null : normalizeServerUrl(storedPreference);
    this.session = readStoredSession(this.settings);
    if (this.session !== null) this.auth = this.makeAuth();
  }

  getServerUrl(): string {
    return this.serverUrl;
  }

  async getAccessToken(): Promise<string | null> {
    return (await this.auth?.getAccessToken()) ?? null;
  }

  view(): CloudSessionView {
    const session = this.session;
    return {
      loggedIn: session !== null,
      ...(session === null
        ? {}
        : {
            user: {
              id: BigInt(session.userId),
              email: session.email,
              name: session.name,
            },
          }),
      serverUrl: this.serverUrl,
      offline: this.offline,
      hasServerUrlPreference: this.preferenceServerUrl !== null,
      preferenceServerUrl: this.preferenceServerUrl ?? '',
    };
  }

  /** 启动时恢复本地会话；不阻塞 daemon，不因网络错误清除会话。 */
  async restore(): Promise<void> {
    const session = this.session;
    if (session === null) return;
    let refresh: string | null;
    try {
      refresh = await this.vault.get(session.tokenRef);
    } catch {
      refresh = null;
    }
    if (refresh === null) {
      await this.clearSession(null);
      return;
    }
    try {
      const auth = this.ensureAuth();
      const access = await auth.getAccessToken();
      if (access === null) return;
      const user = await this.clients().auth.getUser({});
      if (user.user !== undefined) {
        const current = this.session;
        if (current !== null) {
          this.session = {
            ...current,
            userId: String(user.user.id),
            email: user.user.email,
            name: user.user.name,
          };
          this.settings.set(SESSION_KEY, this.session);
        }
      }
      this.offline = false;
    } catch (error) {
      if (isUnauthenticated(error)) {
        if (this.session !== null) await this.clearSession('auth-lost');
      } else {
        this.offline = true;
      }
    }
  }

  async startLogin(request: LoginRequest): Promise<LoginReply> {
    return this.clients().auth.login(request);
  }

  async pollLogin(loginSessionId: string): Promise<CloudLoginPollResult> {
    if (loginSessionId.length === 0) {
      throw new ConnectError('login session is required', Code.InvalidArgument);
    }
    const reply: PollLoginReply = await this.clients().auth.pollLogin({
      loginSessionId,
    });
    if (reply.status !== LoginStatus.AUTHORIZED) {
      return {
        status: reply.status,
        ...(reply.user === undefined
          ? {}
          : { user: { id: reply.user.id, email: reply.user.email, name: reply.user.name } }),
        intervalSeconds: reply.intervalSeconds,
      };
    }
    const user = reply.user;
    const tokens = reply.tokens;
    if (user === undefined || tokens === undefined) {
      throw new ConnectError('login returned no user or tokens', Code.Internal);
    }
    const previous = this.session;
    this.session = {
      userId: String(user.id),
      email: user.email,
      name: user.name,
      tokenRef: previous?.tokenRef ?? '',
      refreshExpiresAt: Number(tokens.refreshExpiresAt),
    };
    this.settings.set(SERVER_URL_KEY, this.serverUrl);
    const auth = this.ensureAuth();
    await auth.setTokens(toAuthTokens(tokens));
    if (previous !== null && previous.tokenRef !== this.session.tokenRef) {
      await this.vault.delete(previous.tokenRef).catch(() => undefined);
    }
    this.offline = false;
    return {
      status: reply.status,
      user: { id: user.id, email: user.email, name: user.name },
      intervalSeconds: reply.intervalSeconds,
    };
  }

  async logout(): Promise<void> {
    const auth = this.auth;
    if (auth !== null) {
      await auth.logout().catch(() => undefined);
    }
    await this.clearSession('logout');
  }

  async setServerUrl(
    raw: string,
    options: { savePreference?: boolean } = {},
  ): Promise<{ serverUrl: string; online: boolean; latency: number }> {
    const next = normalizeServerUrl(raw);
    if (next === null) {
      throw new ConnectError('invalid server url', Code.InvalidArgument);
    }
    if (next !== this.serverUrl) {
      await this.clearSession('server-change');
      this.serverUrl = next;
      this.settings.set(SERVER_URL_KEY, next);
    }
    if (options.savePreference === true) {
      this.preferenceServerUrl = next;
      this.settings.set(SERVER_URL_PREFERENCE_KEY, next);
    }
    const health = await this.checkHealth();
    return { serverUrl: this.serverUrl, ...health };
  }

  async checkHealth(): Promise<{ online: boolean; latency: number }> {
    const started = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4_000);
    try {
      const response = await this.fetchImpl(`${this.serverUrl.replace(/\/+$/, '')}/healthz`, {
        method: 'GET',
        signal: controller.signal,
      });
      return { online: response.ok, latency: Date.now() - started };
    } catch {
      return { online: false, latency: 0 };
    } finally {
      clearTimeout(timer);
    }
  }

  /** 使用当前服务端地址构造客户端；凭据由调用方按登录态使用。 */
  clients(): ServerClients {
    return this.makeClients();
  }

  /** 使用当前用户会话执行服务端调用；401 时清除会话并通知。 */
  async withSession<T>(operation: (clients: ServerClients) => Promise<T>): Promise<T> {
    if (this.session === null || this.auth === null) {
      throw new ConnectError('login required', Code.Unauthenticated);
    }
    try {
      const result = await operation(this.clients());
      this.offline = false;
      return result;
    } catch (error) {
      if (isUnauthenticated(error)) {
        if (this.session !== null) await this.clearSession('auth-lost');
      } else if (isUnavailable(error)) {
        this.offline = true;
      }
      throw error;
    }
  }

  private ensureAuth(): ServerAuth {
    if (this.auth === null) this.auth = this.makeAuth();
    return this.auth;
  }

  private makeAuth(): ServerAuth {
    return createServerAuth({
      baseUrl: this.serverUrl,
      store: this.authStore(),
      client: daemonClientInfo(),
      fetch: this.fetchImpl,
      onAuthLost: () => {
        void this.clearSession('auth-lost');
      },
    });
  }

  private authStore(): ServerAuthStore {
    return {
      get: async () => {
        const session = this.session;
        if (session === null || session.tokenRef.length === 0) return null;
        let refresh: string | null;
        try {
          refresh = await this.vault.get(session.tokenRef);
        } catch {
          return null;
        }
        if (refresh === null) return null;
        return {
          accessToken: '',
          refreshToken: refresh,
          // Always force a refresh: access tokens never leave memory.
          accessExpiresAt: 0,
          refreshExpiresAt: session.refreshExpiresAt,
        };
      },
      set: async (tokens: ServerAuthTokens) => {
        const ref = await this.vault.put(tokens.refreshToken);
        const previous = this.session;
        if (previous !== null) {
          this.session = {
            ...previous,
            tokenRef: ref,
            refreshExpiresAt: tokens.refreshExpiresAt,
          };
          this.settings.set(SESSION_KEY, this.session);
          if (previous.tokenRef.length > 0 && previous.tokenRef !== ref) {
            await this.vault.delete(previous.tokenRef).catch(() => undefined);
          }
        }
      },
      clear: async () => {
        const session = this.session;
        if (session === null || session.tokenRef.length === 0) return;
        await this.vault.delete(session.tokenRef).catch(() => undefined);
      },
    };
  }

  private makeClients(): ServerClients {
    return this.createServer({
      baseUrl: this.serverUrl,
      ...(this.auth === null ? {} : { auth: this.auth }),
      client: daemonClientInfo(),
    });
  }

  private async clearSession(reason: CloudSessionClearReason | null): Promise<void> {
    const previous = this.session;
    if (previous === null && reason === null) return;
    this.session = null;
    this.auth = null;
    this.offline = false;
    this.settings.set(SESSION_KEY, null);
    if (previous !== null) {
      await this.vault.delete(previous.tokenRef).catch(() => undefined);
    }
    if (reason !== null) this.onCleared?.(reason);
  }
}

function toAuthTokens(tokens: {
  accessToken: string;
  refreshToken: string;
  accessExpiresAt: bigint;
  refreshExpiresAt: bigint;
}): ServerAuthTokens {
  return {
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
    accessExpiresAt: Number(tokens.accessExpiresAt),
    refreshExpiresAt: Number(tokens.refreshExpiresAt),
  };
}

function readStringSetting(settings: SettingsRepository, key: string): string | null {
  try {
    const value = settings.get<unknown>(key);
    return typeof value === 'string' && value.length > 0 ? value : null;
  } catch {
    return null;
  }
}

function readStoredSession(settings: SettingsRepository): StoredCloudSession | null {
  let value: unknown;
  try {
    value = settings.get<unknown>(SESSION_KEY);
  } catch {
    return null;
  }
  if (value === null || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  if (
    typeof record.userId !== 'string' ||
    !/^\d+$/.test(record.userId) ||
    typeof record.email !== 'string' ||
    typeof record.name !== 'string' ||
    typeof record.tokenRef !== 'string'
  ) {
    return null;
  }
  return {
    userId: record.userId,
    email: record.email,
    name: record.name,
    tokenRef: record.tokenRef,
    refreshExpiresAt:
      typeof record.refreshExpiresAt === 'number' ? record.refreshExpiresAt : 0,
  };
}

function isUnauthenticated(error: unknown): boolean {
  return error instanceof ConnectError && error.code === Code.Unauthenticated;
}

function isUnavailable(error: unknown): boolean {
  return error instanceof ConnectError && error.code === Code.Unavailable;
}
