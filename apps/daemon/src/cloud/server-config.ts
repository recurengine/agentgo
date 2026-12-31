import type { ServerConfig as ProtoServerConfig } from '@agentgo/proto/server';
import type { CloudSessionStore } from './session.js';

/** 服务端下发的文件存储配置。 */
export interface ServerFileStorageConfig {
  /** 单个文件对象允许上传的最大明文字节数。 */
  maxPlaintextBytes: number;
}

/**
 * 服务端下发的客户端配置。
 * 后续新增配置域时在此扩展字段，调用方继续通过同一个 GetConfig 获取。
 */
export interface ServerConfig {
  fileStorage?: ServerFileStorageConfig;
}

export interface ServerConfigStoreOptions {
  cloud: CloudSessionStore;
  /** Clock override for tests. */
  now?: () => number;
  /** How long a fetched config stays fresh before refetching. */
  ttl?: number;
}

const DEFAULT_TTL_MS = 5 * 60 * 1000;

function toServerConfig(config: ProtoServerConfig | undefined): ServerConfig | undefined {
  if (config === undefined) return undefined;
  const max = config.fileStorage?.maxPlaintextBytes;
  const maxPlaintextBytes = max === undefined ? undefined : Number(max);
  return {
    ...(maxPlaintextBytes !== undefined &&
    Number.isSafeInteger(maxPlaintextBytes) &&
    maxPlaintextBytes > 0
      ? { fileStorage: { maxPlaintextBytes } }
      : {}),
  };
}

interface CacheEntry {
  serverUrl: string;
  config: ServerConfig;
  fetchedAt: number;
}

/**
 * Daemon 的服务端配置缓存。
 * 通过云会话的 GetConfig 拉取完整配置，按服务端地址隔离并带 TTL；
 * 拉取失败时回退到同一服务端的上次配置，避免瞬时网络抖动导致传输判定抖动。
 */
export class ServerConfigStore {
  private cache: CacheEntry | undefined;
  private inflight: { serverUrl: string; promise: Promise<ServerConfig | undefined> } | undefined;
  private generation = 0;
  private readonly now: () => number;
  private readonly ttl: number;

  constructor(private readonly options: ServerConfigStoreOptions) {
    this.now = options.now ?? Date.now;
    this.ttl = options.ttl ?? DEFAULT_TTL_MS;
  }

  /** 返回当前生效的服务端配置；未登录或无法取得时返回 undefined。 */
  async config(): Promise<ServerConfig | undefined> {
    const view = this.options.cloud.view();
    if (!view.loggedIn) return undefined;
    const serverUrl = view.serverUrl;
    const cached = this.cache?.serverUrl === serverUrl ? this.cache : undefined;
    if (cached !== undefined && this.now() - cached.fetchedAt < this.ttl) {
      return cached.config;
    }
    if (this.inflight?.serverUrl === serverUrl) {
      return await this.inflight.promise;
    }
    const promise = this.fetch(serverUrl);
    this.inflight = { serverUrl, promise };
    try {
      return await promise;
    } finally {
      if (this.inflight?.promise === promise) this.inflight = undefined;
    }
  }

  /** 单文件传输上限；配置不可用时返回 undefined。 */
  async fileMaxPlaintextBytes(): Promise<number | undefined> {
    return (await this.config())?.fileStorage?.maxPlaintextBytes;
  }

  /** 丢弃缓存，下次读取重新请求服务端。 */
  invalidate(): void {
    this.generation += 1;
    this.cache = undefined;
    this.inflight = undefined;
  }

  private async fetch(serverUrl: string): Promise<ServerConfig | undefined> {
    const generation = this.generation;
    const stale = this.cache?.serverUrl === serverUrl ? this.cache.config : undefined;
    try {
      const reply = await this.options.cloud.withSession((clients) =>
        clients.config.getConfig({}),
      );
      const config = toServerConfig(reply.config);
      if (config === undefined) return stale;
      if (generation === this.generation) {
        this.cache = { serverUrl, config, fetchedAt: this.now() };
      }
      return config;
    } catch {
      return stale;
    }
  }
}
