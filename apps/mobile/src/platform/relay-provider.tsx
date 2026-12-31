import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type {
  MobileLiveEvent,
  MobileMethod,
  MobileSessionChangesPage,
  MobileSessionEventsPage,
  MobileSessionEventsParams,
} from '@agentgo/core/mobile';
import { MobileRelayClient, type MobileRelayOptions } from './relay.js';

export type RelayOptions = Omit<
  MobileRelayOptions,
  | 'onSessionEventsChanged'
  | 'onSessionsChanged'
  | 'onLiveEvent'
  | 'onConnected'
  | 'onDisconnected'
  | 'onReconnectAttempt'
  | 'onHeartbeatResult'
>;

/**
 * 已建立连接断开后连续 3 次重连失败（第 4 次重试被排期）才升级为离线错误。
 */
const OFFLINE_AFTER_FAILED_RECONNECTS = 3;

/** 桌面端可达性：idle 表示没有当前电脑，connecting 表示等待心跳结果。 */
export type DesktopStatus = 'idle' | 'connecting' | 'online' | 'offline';

export interface RelayEventHandlers {
  onSessionEventsChanged?(change: { sessionId: string; lastSeq: number }): void;
  onSessionsChanged?(): void;
  onLiveEvent?(event: MobileLiveEvent): void;
}

/** The request surface screens need from a relay connection. */
export interface RelayPort {
  readonly connected: boolean;
  request(
    method: MobileMethod,
    params: Record<string, unknown>,
    options?: { timeout?: number },
  ): Promise<unknown>;
  subscribeSession(sessionId: string): void;
  unsubscribeSession(sessionId: string): void;
  listSessionEvents(
    sessionId: string,
    params?: MobileSessionEventsParams,
  ): Promise<MobileSessionEventsPage>;
  listSessionChanges(params?: {
    afterUpdatedAt?: number;
    afterSessionId?: string;
    limit?: number;
  }): Promise<MobileSessionChangesPage>;
  close(): void;
}

export type ConnectionListener = (connected: boolean, error: string | null) => void;

export interface SharedRelayState {
  ready: boolean;
  error: string | null;
  /** 已建立连接断开后正在重连：展示中性「连接中…」，尚未升级为错误。 */
  reconnecting: boolean;
  desktopStatus: DesktopStatus;
  request<T>(
    method: MobileMethod,
    params?: Record<string, unknown>,
    options?: { timeout?: number },
  ): Promise<T>;
  subscribeSession(sessionId: string): void;
  unsubscribeSession(sessionId: string): void;
  listSessionEvents(
    sessionId: string,
    params?: MobileSessionEventsParams,
  ): Promise<MobileSessionEventsPage>;
  listSessionChanges(params?: {
    afterUpdatedAt?: number;
    afterSessionId?: string;
    limit?: number;
  }): Promise<MobileSessionChangesPage>;
  registerEventHandlers(handlers: RelayEventHandlers): () => void;
  onConnectionChange(listener: ConnectionListener): () => void;
  /** Clear reconnect backoff and attempt a fresh connection immediately. */
  retry(): void;
}

const RelayContext = createContext<SharedRelayState | null>(null);

/**
 * Owns the single mobile relay connection for the whole app. Screens share
 * requests and event subscriptions instead of opening one socket each.
 */
export function RelayProvider({
  options,
  createRelay,
  initialDesktopOnline,
  children,
}: {
  options: RelayOptions | null;
  createRelay?: (options: MobileRelayOptions) => MobileRelayClient;
  /** 首个心跳结果前用于播种桌面端状态；切换电脑时重新读取。 */
  initialDesktopOnline?: boolean | undefined;
  children: ReactNode;
}): React.ReactElement {
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reconnecting, setReconnecting] = useState(false);
  const [desktopStatus, setDesktopStatus] = useState<DesktopStatus>(() =>
    options === null
      ? 'idle'
      : initialDesktopOnline === undefined
        ? 'connecting'
        : initialDesktopOnline
          ? 'online'
          : 'offline',
  );
  const desktopStatusRef = useRef(desktopStatus);
  const initialDesktopOnlineRef = useRef(initialDesktopOnline);
  initialDesktopOnlineRef.current = initialDesktopOnline;
  const applyDesktopStatus = useCallback((next: DesktopStatus): void => {
    if (desktopStatusRef.current === next) return;
    desktopStatusRef.current = next;
    setDesktopStatus(next);
  }, []);
  const clientRef = useRef<MobileRelayClient | null>(null);
  const eventHandlers = useRef(new Set<{ handlers: RelayEventHandlers }>());
  const readyRef = useRef(false);
  const errorRef = useRef<string | null>(null);
  const reconnectingRef = useRef(false);
  const connectionListeners = useRef(new Set<ConnectionListener>());

  const applyReconnecting = useCallback((next: boolean): void => {
    if (reconnectingRef.current === next) return;
    reconnectingRef.current = next;
    setReconnecting(next);
  }, []);

  const notifyConnection = useCallback((connected: boolean, nextError: string | null): void => {
    const connectionChanged = readyRef.current !== connected;
    const errorChanged = errorRef.current !== nextError;
    if (!connectionChanged && !errorChanged) return;
    readyRef.current = connected;
    errorRef.current = nextError;
    if (connectionChanged) setReady(connected);
    if (errorChanged) setError(nextError);
    for (const listener of connectionListeners.current) listener(connected, nextError);
  }, []);

  useEffect(() => {
    if (options === null) {
      clientRef.current = null;
      applyReconnecting(false);
      notifyConnection(false, null);
      applyDesktopStatus('idle');
      return;
    }
    applyReconnecting(false);
    const seed = initialDesktopOnlineRef.current;
    applyDesktopStatus(
      seed === undefined ? 'connecting' : seed ? 'online' : 'offline',
    );
    let active = true;
    const next = (createRelay ?? ((input) => new MobileRelayClient(input)))({
      ...options,
      onSessionEventsChanged: (change) => {
        for (const entry of eventHandlers.current) {
          entry.handlers.onSessionEventsChanged?.(change);
        }
      },
      onSessionsChanged: () => {
        for (const entry of eventHandlers.current) {
          entry.handlers.onSessionsChanged?.();
        }
      },
      onLiveEvent: (event) => {
        for (const entry of eventHandlers.current) {
          entry.handlers.onLiveEvent?.(event);
        }
      },
      onHeartbeatResult: (online) => {
        if (active) applyDesktopStatus(online ? 'online' : 'offline');
      },
      onDesktopStatus: (online) => {
        if (active) applyDesktopStatus(online ? 'online' : 'offline');
      },
      onConnected: () => {
        if (!active) return;
        applyReconnecting(false);
        notifyConnection(true, null);
      },
      onDisconnected: () => {
        if (!active) return;
        // A previously working relay that drops enters a calm reconnecting
        // state: the channel retries immediately and a quick recovery must not
        // flash an offline error banner. Escalate only after repeated failures.
        if (readyRef.current) {
          applyReconnecting(true);
          notifyConnection(false, null);
        } else {
          notifyConnection(false, errorRef.current ?? null);
        }
        if (desktopStatusRef.current === 'online') applyDesktopStatus('connecting');
      },
      onReconnectAttempt: (attempt) => {
        if (!active || !reconnectingRef.current) return;
        if (attempt > OFFLINE_AFTER_FAILED_RECONNECTS && errorRef.current === null) {
          applyReconnecting(false);
          notifyConnection(false, 'relay disconnected');
        }
      },
    });
    clientRef.current = next;
    void next
      .connect()
      .then(() => {
        if (active) notifyConnection(true, null);
      })
      .catch((caught: unknown) => {
        if (active) {
          applyReconnecting(false);
          notifyConnection(false, caught instanceof Error ? caught.message : 'relay connect failed');
          if (desktopStatusRef.current === 'online') applyDesktopStatus('connecting');
        }
      });
    return () => {
      active = false;
      if (clientRef.current === next) clientRef.current = null;
      applyReconnecting(false);
      notifyConnection(false, null);
      applyDesktopStatus('idle');
      next.close();
    };
  }, [options, createRelay, notifyConnection, applyDesktopStatus, applyReconnecting]);

  const request = useCallback(
    async <T,>(
      method: MobileMethod,
      params: Record<string, unknown> = {},
      requestOptions?: { timeout?: number },
    ): Promise<T> => {
      const client = clientRef.current;
      if (client === null) throw new Error('relay not connected');
      return (await client.request(method, params, requestOptions)) as T;
    },
    [],
  );

  const subscribeSession = useCallback((sessionId: string): void => {
    clientRef.current?.subscribeSession(sessionId);
  }, []);

  const unsubscribeSession = useCallback((sessionId: string): void => {
    clientRef.current?.unsubscribeSession(sessionId);
  }, []);

  const listSessionEvents = useCallback(
    async (
      sessionId: string,
      params: MobileSessionEventsParams = {},
    ): Promise<MobileSessionEventsPage> => {
      const client = clientRef.current;
      if (client === null) throw new Error('relay not connected');
      return client.listSessionEvents(sessionId, params);
    },
    [],
  );

  const listSessionChanges = useCallback(
    async (params?: {
      afterUpdatedAt?: number;
      afterSessionId?: string;
      limit?: number;
    }): Promise<MobileSessionChangesPage> => {
      const client = clientRef.current;
      if (client === null) throw new Error('relay not connected');
      return client.listSessionChanges(params);
    },
    [],
  );

  const registerEventHandlers = useCallback(
    (next: RelayEventHandlers): (() => void) => {
      const entry = { handlers: next };
      eventHandlers.current.add(entry);
      return () => {
        eventHandlers.current.delete(entry);
      };
    },
    [],
  );

  const onConnectionChange = useCallback((listener: ConnectionListener): (() => void) => {
    connectionListeners.current.add(listener);
    listener(readyRef.current, errorRef.current);
    return () => {
      connectionListeners.current.delete(listener);
    };
  }, []);

  const retry = useCallback((): void => {
    clientRef.current?.reconnectNow?.();
  }, []);

  const value = useMemo<SharedRelayState>(
    () => ({
      ready,
      error,
      reconnecting,
      desktopStatus,
      request,
      subscribeSession,
      unsubscribeSession,
      listSessionEvents,
      listSessionChanges,
      registerEventHandlers,
      onConnectionChange,
      retry,
    }),
    [
      ready,
      error,
      reconnecting,
      desktopStatus,
      request,
      subscribeSession,
      unsubscribeSession,
      listSessionEvents,
      listSessionChanges,
      registerEventHandlers,
      onConnectionChange,
      retry,
    ],
  );

  return <RelayContext.Provider value={value}>{children}</RelayContext.Provider>;
}

/** Shared relay connection, or null when the screen runs without a provider. */
export function useSharedRelay(): SharedRelayState | null {
  return useContext(RelayContext);
}

/** Adapt a shared relay state to the same request surface as a local client. */
export function sharedRelayPort(get: () => SharedRelayState | null): RelayPort {
  return {
    get connected(): boolean {
      return get()?.ready === true;
    },
    request(method, params, options) {
      const shared = get();
      return shared === null
        ? Promise.reject(new Error('relay not connected'))
        : shared.request(method, params, options);
    },
    subscribeSession(sessionId) {
      get()?.subscribeSession(sessionId);
    },
    unsubscribeSession(sessionId) {
      get()?.unsubscribeSession(sessionId);
    },
    listSessionEvents(sessionId, params = {}) {
      const shared = get();
      return shared === null
        ? Promise.reject(new Error('relay not connected'))
        : shared.listSessionEvents(sessionId, params);
    },
    listSessionChanges(params) {
      const shared = get();
      return shared === null
        ? Promise.reject(new Error('relay not connected'))
        : shared.listSessionChanges(params);
    },
    close() {
      // The provider owns the connection lifecycle.
    },
  };
}