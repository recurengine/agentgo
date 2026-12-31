import { generateSecretKey } from '@agentgo/crypto';
import { joinServerPath, toWebSocketUrl } from '@agentgo/core/server-url';
import {
  RelayChannel,
  RelayRequestError,
  RelaySender,
  decodeFrame,
  decodeMobilePush,
  decodeMobileResponse,
  decodeNoticeFrame,
  decodeRelayPayload,
  encodeMobileRequest,
  openRelayPayload,
  sealRelayPayload,
  type RelayPayloadCodec,
} from '@agentgo/client/relay';
import { AppState, type AppStateStatus } from 'react-native';
import {
  SUBSCRIPTION_RENEW_INTERVAL_MS,
  type MobileLiveEvent,
  type MobileMethod,
  type MobilePush,
  type MobileRequest,
  type MobileResponse,
  type MobileSessionChangesPage,
  type MobileSessionEventsPage,
  type MobileSessionEventsParams,
} from '@agentgo/core/mobile';
import { apiLog, relayLog } from './logging/index.js';
import { mobileRelayCodec } from './relay-codec.js';

export interface MobileAppState {
  addEventListener(
    type: 'change',
    listener: (status: AppStateStatus) => void,
  ): { remove(): void };
}

export interface MobileRelayOptions {
  serverUrl: string;
  computerId: string;
  /** 建立/重建连接前获取 fresh access token；返回 null 表示登录已失效。 */
  getAccessToken(): Promise<string | null>;
  deviceId: string;
  /** 登录凭证载荷离线交付的电脑级密钥。 */
  pairingKey: string;
  /** 连接或重连前检查本机配对是否仍有效；null 表示无法判断（网络错误）。 */
  isPaired?(computerId: string): Promise<boolean | null>;
  /** 配对已失效（例如电脑重置了密钥）；客户端停止重试。 */
  onPairingLost?(): void;
  /** 会话 durable 事件变更通知；手机随后按游标分页拉取。 */
  onSessionEventsChanged?(change: { sessionId: string; lastSeq: number }): void;
  /** 会话列表变更广播；列表页按游标增量同步。 */
  onSessionsChanged?(): void;
  onLiveEvent?(event: MobileLiveEvent): void;
  onConnected?(): void;
  onDisconnected?(): void;
  /** 连续重连失败计数：第 attempt 次重试被排期时触发（1 表示第一次重试，尚无重试失败）。 */
  onReconnectAttempt?(attempt: number): void;
  onAuthLost?(): void;
  /** 心跳结果：true 表示桌面端 Daemon 回复了 pong，false 表示 ping 超时。 */
  onHeartbeatResult?(online: boolean): void;
  /** 服务端 presence 通知驱动的桌面端在线状态；心跳恢复/超时同样会触发。 */
  onDesktopStatus?(online: boolean): void;
  /** 心跳间隔，默认 25s。 */
  heartbeatInterval?: number;
  /** 心跳响应超时，默认 10s。 */
  heartbeatTimeout?: number;
  /**
   * 连接建立阶段的超时（取 token、配对检查、WebSocket 打开），默认 15s。
   * 避免代理或服务端 HTTP 挂起时客户端永久停在“连接中”。
   */
  connectSetupTimeout?: number;
  /** 是否监听 AppState；默认 true。 */
  listenAppState?: boolean;
  /** 订阅续期间隔，默认 20s；测试可覆盖。 */
  subscriptionRenewInterval?: number;
  /** 测试可注入的 AppState 实现。 */
  appState?: MobileAppState;
  /** 测试可注入的压缩实现；默认使用原生 libzstd。 */
  payloadCodec?: RelayPayloadCodec | null;
}

interface PendingRequest {
  resolve(value: unknown): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
}

const RECONNECT_MIN_MS = 500;
const RECONNECT_MAX_MS = 30_000;
const REQUEST_TIMEOUT_MS = 15_000;
/** History pages can carry multi-MB tool results; the default request timeout is too tight. */
const EVENT_REQUEST_TIMEOUT_MS = 60_000;
const HEARTBEAT_INTERVAL_MS = 25_000;
const HEARTBEAT_TIMEOUT_MS = 10_000;
const CONNECT_SETUP_TIMEOUT_MS = 15_000;
/** Presence-notice fast-fail reason; heartbeat must not treat it as a timeout. */
const DESKTOP_OFFLINE_ERROR = 'desktop offline';

const FAILURE_LOG_INTERVAL_MS = 5_000;
const lastFailureLogAt = new Map<string, number>();

function logRequestFailure(method: string, duration: number, error: unknown): void {
  const now = Date.now();
  if (now - (lastFailureLogAt.get(method) ?? 0) < FAILURE_LOG_INTERVAL_MS) return;
  lastFailureLogAt.set(method, now);
  apiLog.warn('request_failed', { method, duration, error });
}

function serverHost(serverUrl: string): string {
  try {
    return new URL(serverUrl).host;
  } catch {
    return serverUrl.replace(/^[a-z]+:\/\//i, '').replace(/\/.*$/, '');
  }
}

function unrefTimer(timer: unknown): void {
  (timer as { unref?: () => void }).unref?.();
}

/** 给连接建立阶段的异步步骤加上限时，超时即失败并按退避重试。 */
function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    unrefTimer(timer);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(message));
      },
    );
  });
}

export class MobileRelayClient {
  private readonly channel: RelayChannel;
  private readonly relaySender: RelaySender;
  private readonly payloadCodec: RelayPayloadCodec | null;
  private readonly pairingKey: string;
  private inboundTail: Promise<void> = Promise.resolve();
  private inboundPending = 0;
  private inboundGeneration = 0;
  /**
   * 同一设备的多个页面会各自建立中继连接，而服务端会把响应广播给该设备的
   * 所有连接。请求 ID 必须带连接实例前缀，否则并发请求会互相串台。
   */
  private readonly instanceId = generateSecretKey();
  private readonly pending = new Map<string, PendingRequest>();
  private closed = false;
  private requestId = 0;
  /** 服务端 presence 通知或心跳确认的桌面端离线状态。 */
  private desktopOffline = false;
  /** 回前台后对既有 socket 的首次心跳超时只按断线重连，不直接判定电脑离线。 */
  private probeAfterResume = false;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private heartbeatInFlight = false;
  private readonly heartbeatInterval: number;
  private readonly heartbeatTimeout: number;
  private readonly connectSetupTimeout: number;
  private appStateSubscription: { remove(): void } | null = null;
  private pairingCheck: Promise<boolean> | null = null;
  private readonly sessionIntents = new Set<string>();
  private subscriptionTimer: ReturnType<typeof setInterval> | null = null;
  private subscriptionSyncTimer: ReturnType<typeof setTimeout> | null = null;
  private syncing = false;
  private syncDirty = false;
  private lastSyncedKey = '';

  constructor(private readonly options: MobileRelayOptions) {
    this.pairingKey = options.pairingKey;
    this.heartbeatInterval = options.heartbeatInterval ?? HEARTBEAT_INTERVAL_MS;
    this.heartbeatTimeout = options.heartbeatTimeout ?? HEARTBEAT_TIMEOUT_MS;
    this.connectSetupTimeout =
      options.connectSetupTimeout ?? CONNECT_SETUP_TIMEOUT_MS;
    this.payloadCodec =
      options.payloadCodec === undefined ? mobileRelayCodec : options.payloadCodec;
    this.channel = new RelayChannel({
      buildUrl: (token) =>
        joinServerPath(
          toWebSocketUrl(options.serverUrl),
          `/relay?computer_id=${encodeURIComponent(options.computerId)}&token=${encodeURIComponent(token)}&role=mobile&device_id=${encodeURIComponent(options.deviceId)}`,
        ),
      getToken: () =>
        withTimeout(
          options.getAccessToken(),
          this.connectSetupTimeout,
          'relay token timeout',
        ),
      onRaw: (bytes) => this.handleMessage(bytes),
      onOpen: () => {
        // Reconnect state does not prove the desktop is offline: clear the
        // stale flag and let a presence notice or the next heartbeat decide.
        this.desktopOffline = false;
        this.probeAfterResume = false;
        relayLog.info('connected', {
          host: serverHost(options.serverUrl),
          computerId: options.computerId,
        });
        this.options.onConnected?.();
        this.startHeartbeat();
        // Sync the desktop status as soon as the relay is usable instead of
        // waiting a full heartbeat interval for the first periodic tick.
        void this.heartbeatTick();
        this.sendSubscriptions(true);
      },
      onDisconnected: () => {
        this.stopHeartbeat();
        this.heartbeatInFlight = false;
        this.resetInbound();
        this.relaySender.reset();
        relayLog.warn('disconnected', { desktopOffline: this.desktopOffline });
        this.rejectPending(
          new Error(this.desktopOffline ? DESKTOP_OFFLINE_ERROR : 'relay disconnected'),
        );
        this.options.onDisconnected?.();
      },
      onAuthLost: () => {
        this.closed = true;
        this.resetInbound();
        this.relaySender.reset();
        this.stopSubscriptionTimers();
        relayLog.error('auth_lost');
        this.options.onAuthLost?.();
      },
      onReconnect: () => {
        relayLog.info('reconnected', { computerId: options.computerId });
      },
      onReconnectAttempt: (attempt) => this.options.onReconnectAttempt?.(attempt),
      beforeReconnect: () => this.beforeReconnect(),
      reconnectMin: RECONNECT_MIN_MS,
      reconnectMax: RECONNECT_MAX_MS,
      connectTimeout: this.connectSetupTimeout,
      resolveOn: 'open',
      terminalAuthLost: true,
      closedMessage: 'relay closed',
      openDisconnectedMessage: 'relay disconnected before open',
    });
    this.relaySender = new RelaySender({
      seal: (plaintext, encoding) =>
        sealRelayPayload(
          this.pairingKey,
          plaintext,
          options.computerId,
          encoding,
        ),
      codec: this.payloadCodec,
      sendRaw: (bytes) => this.channel.sendRaw(bytes),
    });
    if (options.listenAppState !== false) {
      const appState = options.appState ?? AppState;
      this.appStateSubscription = appState.addEventListener('change', (status) => {
        if (status === 'active') {
          if (this.connected) this.probeAfterResume = true;
          this.startHeartbeat();
          this.reconnectNow();
          this.sendSubscriptions(true);
        } else {
          this.probeAfterResume = false;
          this.stopHeartbeat();
        }
      });
    }
    this.subscriptionTimer = setInterval(() => {
      if (this.closed || !this.connected) return;
      if (
        this.sessionIntents.size === 0 &&
        (this.lastSyncedKey.length === 0 || this.lastSyncedKey === '[]')
      ) {
        return;
      }
      this.sendSubscriptions(true);
    }, options.subscriptionRenewInterval ?? SUBSCRIPTION_RENEW_INTERVAL_MS);
    unrefTimer(this.subscriptionTimer);
  }

  async connect(): Promise<void> {
    if (this.closed) return Promise.reject(new Error('relay client closed'));
    if (!(await this.checkPairing())) throw new Error('pairing revoked');
    return this.channel.connect();
  }

  get connected(): boolean {
    return this.channel.isOpen();
  }

  async request(
    method: MobileMethod,
    params: Record<string, unknown>,
    options?: { timeout?: number },
  ): Promise<unknown> {
    const startedAt = Date.now();
    try {
      if (!this.connected) await this.connect();
      if (this.desktopOffline) throw new Error(DESKTOP_OFFLINE_ERROR);
      return await this.requestWithTimeout(
        method,
        params,
        options?.timeout ?? REQUEST_TIMEOUT_MS,
      );
    } catch (error) {
      logRequestFailure(method, Date.now() - startedAt, error);
      throw error;
    }
  }

  /** Add a session to this connection's subscription set and sync the lease. */
  subscribeSession(sessionId: string): void {
    if (this.sessionIntents.has(sessionId)) return;
    this.sessionIntents.add(sessionId);
    this.scheduleSubscriptionSync();
  }

  unsubscribeSession(sessionId: string): void {
    if (!this.sessionIntents.delete(sessionId)) return;
    this.scheduleSubscriptionSync();
  }

  async listSessionEvents(
    sessionId: string,
    params: MobileSessionEventsParams = {},
  ): Promise<MobileSessionEventsPage> {
    return (await this.request(
      'list_session_events',
      {
        sessionId,
        ...params,
      },
      { timeout: EVENT_REQUEST_TIMEOUT_MS },
    )) as MobileSessionEventsPage;
  }

  async listSessionChanges(
    params: {
      afterUpdatedAt?: number;
      afterSessionId?: string;
      limit?: number;
    } = {},
  ): Promise<MobileSessionChangesPage> {
    return (await this.request('list_session_changes', params)) as MobileSessionChangesPage;
  }

  /** 立即发送一次心跳；未连接则立刻重连。 */
  heartbeatNow(): void {
    if (this.closed) return;
    if (this.connected) {
      void this.heartbeatTick();
      return;
    }
    this.reconnectNow();
  }

  /** 清除退避计时器并立即尝试重连（或对现有连接发一次心跳）。 */
  reconnectNow(): void {
    if (this.closed) return;
    if (this.connected) {
      void this.heartbeatTick();
      return;
    }
    this.channel.reconnectNow();
  }

  close(): void {
    this.closed = true;
    this.stopHeartbeat();
    this.stopSubscriptionTimers();
    this.heartbeatInFlight = false;
    this.appStateSubscription?.remove();
    this.appStateSubscription = null;
    this.rejectPending(new Error('relay closed'));
    void this.channel.close();
  }

  private scheduleSubscriptionSync(): void {
    if (this.closed || this.subscriptionSyncTimer !== null) return;
    this.subscriptionSyncTimer = setTimeout(() => {
      this.subscriptionSyncTimer = null;
      this.sendSubscriptions(false);
    }, 50);
    unrefTimer(this.subscriptionSyncTimer);
  }

  /** Send the full session subscription set; force=true also renews a lease. */
  private sendSubscriptions(force: boolean): void {
    if (this.closed || !this.connected) return;
    const sessionIds = [...this.sessionIntents].sort();
    const key = JSON.stringify(sessionIds);
    if (!force && key === this.lastSyncedKey) return;
    if (this.syncing) {
      this.syncDirty = true;
      return;
    }
    this.syncing = true;
    this.syncDirty = false;
    const targetKey = key;
    void this.requestWithTimeout('sync_subscriptions', { sessionIds }, 10_000)
      .then(() => {
        this.lastSyncedKey = targetKey;
      })
      .catch(() => undefined)
      .finally(() => {
        this.syncing = false;
        if (this.syncDirty) {
          this.syncDirty = false;
          this.sendSubscriptions(true);
        }
      });
  }

  private stopSubscriptionTimers(): void {
    if (this.subscriptionTimer !== null) {
      clearInterval(this.subscriptionTimer);
      this.subscriptionTimer = null;
    }
    if (this.subscriptionSyncTimer !== null) {
      clearTimeout(this.subscriptionSyncTimer);
      this.subscriptionSyncTimer = null;
    }
  }

  private async beforeReconnect(): Promise<'continue' | 'retry' | 'stop'> {
    if (this.closed) return 'stop';
    return (await this.checkPairing()) ? 'continue' : 'stop';
  }

  /** Check the server-side pairing on connect/reconnect; false stops the client. */
  private async checkPairing(): Promise<boolean> {
    const check = this.options.isPaired;
    if (check === undefined) return true;
    if (this.pairingCheck === null) {
      this.pairingCheck = withTimeout(
        check(this.options.computerId),
        this.connectSetupTimeout,
        'pairing check timeout',
      )
        .then((paired) => {
          if (paired === false) {
            this.handlePairingLost();
            return false;
          }
          return true;
        })
        .catch(() => true)
        .finally(() => {
          this.pairingCheck = null;
        });
    }
    return this.pairingCheck;
  }

  private handlePairingLost(): void {
    if (this.closed) return;
    this.closed = true;
    this.stopHeartbeat();
    this.stopSubscriptionTimers();
    this.heartbeatInFlight = false;
    this.appStateSubscription?.remove();
    this.appStateSubscription = null;
    this.rejectPending(new Error('pairing revoked'));
    void this.channel.close();
    this.options.onPairingLost?.();
  }

  private startHeartbeat(): void {
    if (this.closed || this.heartbeatTimer !== null) return;
    this.heartbeatTimer = setInterval(() => {
      void this.heartbeatTick();
    }, this.heartbeatInterval);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer === null) return;
    clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = null;
  }

  private async heartbeatTick(): Promise<void> {
    if (this.closed || !this.connected || this.heartbeatInFlight) return;
    this.heartbeatInFlight = true;
    let result: boolean | null = null;
    try {
      await this.requestWithTimeout('ping', {}, this.heartbeatTimeout);
      result = true;
    } catch (error) {
      // A presence notice rejects every pending request, including this
      // heartbeat. That is not a ping timeout: the notice already owns the
      // offline state, and reconnecting would close a healthy relay socket.
      const desktopNotice =
        error instanceof Error && error.message === DESKTOP_OFFLINE_ERROR;
      if (!this.closed && this.connected && !desktopNotice) {
        result = false;
      }
    } finally {
      this.heartbeatInFlight = false;
    }
    if (!this.closed && result !== null) {
      // 回前台后的首次心跳可能仍打在已失效的半开 socket 上。这次超时只说明
      // 连接需要重连，不能据此断言电脑离线；重连后的即时心跳再下结论。
      const staleAfterResume = result === false && this.probeAfterResume;
      this.probeAfterResume = false;
      if (!staleAfterResume) {
        this.setDesktopOffline(!result);
        this.options.onHeartbeatResult?.(result);
      }
    } else if (result === null) {
      this.probeAfterResume = false;
    }
    if (result === false) this.channel.reconnectNow();
  }

  /** Update desktop reachability once; notices and heartbeat share the flag. */
  private setDesktopOffline(offline: boolean): void {
    if (this.desktopOffline === offline) return;
    this.desktopOffline = offline;
    if (offline) relayLog.warn('desktop_offline');
    else relayLog.info('desktop_online');
    this.options.onDesktopStatus?.(!offline);
  }

  private handleNotice(notice: 'computer_offline' | 'computer_online'): void {
    if (notice === 'computer_online') {
      this.setDesktopOffline(false);
      return;
    }
    this.setDesktopOffline(true);
    // The server already dropped these requests; fail them with the accurate
    // cause instead of waiting for the per-request timeout.
    this.rejectPending(new Error('desktop offline'));
  }

  private requestWithTimeout(
    method: MobileMethod,
    params: Record<string, unknown>,
    timeout: number,
  ): Promise<unknown> {
    if (!this.connected) return Promise.reject(new Error('relay not connected'));
    const id = `req-${this.instanceId}-${++this.requestId}`;
    const frame: MobileRequest = {
      kind: 'request',
      id,
      method,
      params,
    };
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`mobile request timeout: ${method}`));
      }, timeout);
      this.pending.set(id, { resolve, reject, timer });
      let plaintext: Uint8Array;
      try {
        plaintext = encodeMobileRequest(frame);
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error instanceof Error ? error : new Error('relay send failed'));
        return;
      }
      void this.relaySender
        .send({ kind: 'request' }, plaintext, {
          compress: method !== 'stage_attachment_chunk',
        })
        .then((sent) => {
          if (sent) return;
          const current = this.pending.get(id);
          if (current === undefined) return;
          clearTimeout(current.timer);
          this.pending.delete(id);
          current.reject(new Error('relay send failed'));
        });
    });
  }

  private rejectPending(error: Error): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }

  private handleMessage(bytes: Uint8Array): void {
    const notice = decodeNoticeFrame(bytes);
    if (notice !== null) {
      if (this.inboundPending === 0) {
        this.handleNotice(notice);
        return;
      }
      const generation = this.inboundGeneration;
      this.inboundPending += 1;
      this.inboundTail = this.inboundTail
        .catch(() => undefined)
        .then(() => {
          if (generation === this.inboundGeneration) this.handleNotice(notice);
        })
        .finally(() => {
          if (generation === this.inboundGeneration) this.inboundPending -= 1;
        })
        .catch(() => undefined);
      return;
    }
    let decoded: ReturnType<typeof decodeFrame>;
    let plain: Uint8Array;
    try {
      decoded = decodeFrame(bytes);
      plain = openRelayPayload(
        this.pairingKey,
        decoded.sealed,
        this.options.computerId,
        decoded.encoding,
      );
    } catch {
      return;
    }
    const generation = this.inboundGeneration;
    if (decoded.encoding === 'raw' && this.inboundPending === 0) {
      this.dispatchData(decoded.route, plain);
      return;
    }

    this.inboundPending += 1;
    this.inboundTail = this.inboundTail
      .catch(() => undefined)
      .then(async () => {
        if (generation !== this.inboundGeneration) return;
        let body = plain;
        if (decoded.encoding !== 'raw') {
          try {
            body = await decodeRelayPayload(decoded.encoding, plain, this.payloadCodec);
          } catch {
            return;
          }
          if (generation !== this.inboundGeneration) return;
        }
        this.dispatchData(decoded.route, body);
      })
      .finally(() => {
        if (generation === this.inboundGeneration) this.inboundPending -= 1;
      })
      .catch(() => undefined);
  }

  private resetInbound(): void {
    this.inboundGeneration += 1;
    this.inboundPending = 0;
    this.inboundTail = Promise.resolve();
  }

  private dispatchData(
    route: ReturnType<typeof decodeFrame>['route'],
    plain: Uint8Array,
  ): void {
    switch (route.kind) {
      case 'response': {
        let response: MobileResponse;
        try {
          response = decodeMobileResponse(plain);
        } catch {
          return;
        }
        // A response proves the desktop is reachable again.
        this.setDesktopOffline(false);
        const pending = this.pending.get(response.id);
        if (pending === undefined) return;
        clearTimeout(pending.timer);
        this.pending.delete(response.id);
        if (response.ok) pending.resolve(response.result);
        else pending.reject(new RelayRequestError(response.error ?? 'mobile request failed', response.errorCode));
        return;
      }
      case 'push': {
        let push: MobilePush;
        try {
          push = decodeMobilePush(plain);
        } catch {
          return;
        }
        switch (push.kind) {
          case 'live_event':
            this.options.onLiveEvent?.(push.event);
            return;
          case 'session_events_changed':
            this.options.onSessionEventsChanged?.({
              sessionId: push.sessionId,
              lastSeq: push.lastSeq,
            });
            return;
          case 'sessions_changed':
            this.options.onSessionsChanged?.();
            return;
          case 'resubscribe_required':
            this.sendSubscriptions(true);
            return;
        }
        return;
      }
      default:
        // Request frames are not addressed to the mobile side.
        return;
    }
  }
}

/** Construct the production relay client behind the platform port. */
export function createMobileRelayClient(options: MobileRelayOptions): MobileRelayClient {
  return new MobileRelayClient(options);
}
