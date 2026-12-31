import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from 'react';
import { createDaemonClient, type DaemonClient } from '@agentgo/client/daemon';
import { loopbackHttpUrl } from '@agentgo/core/server-url';
import type { AgentInfo } from '@agentgo/proto/daemon';
import type { Session } from '@agentgo/client/daemon';
import type { Language } from '../lib/settings.js';
import { trayStatusFromSummary, type TraySummary } from '../../../shared/tray-status.js';
import { trayIconVisual } from '../../../shared/tray-visual.js';
import { trayIconAssets } from '../lib/tray-icon.js';
import { reconcileSessions } from '../lib/session-list.js';
import { listAllSessions } from '../lib/list-all-sessions.js';

export interface UseDaemonConnectionOptions {
  daemonClient: DaemonClient | undefined;
  language: Language;
  setAgents: Dispatch<SetStateAction<AgentInfo[]>>;
  setSessions: Dispatch<SetStateAction<Session[]>>;
  setAgentId: Dispatch<SetStateAction<string>>;
}

export interface UseDaemonConnectionResult {
  client: DaemonClient | null;
  daemonError: string | null;
  daemonReachable: boolean;
  setDaemonReachable: Dispatch<SetStateAction<boolean>>;
  recoverDaemon: () => Promise<void>;
  invalidateSessionList: () => void;
}

/**
 * Owns the daemon endpoint bootstrap, client recovery, reachability error
 * state and the tray polling/report loops. Initial agent/session loading is
 * ordered between bootstrap and the tray poll, matching the original App
 * effect sequence.
 */
export function useDaemonConnection({
  daemonClient,
  language,
  setAgents,
  setSessions,
  setAgentId,
}: UseDaemonConnectionOptions): UseDaemonConnectionResult {
  const [daemonError, setDaemonError] = useState<string | null>(null);
  const [daemonReachable, setDaemonReachable] = useState(true);
  const [client, setClient] = useState<DaemonClient | null>(daemonClient ?? null);
  const endpointRef = useRef<{ port: number; token: string } | null>(null);
  const daemonRecoveryInFlightRef = useRef(false);
  const lastDaemonRecoveryAtRef = useRef(0);
  const sessionListEpochRef = useRef(0);
  const invalidateSessionList = useCallback((): void => {
    sessionListEpochRef.current += 1;
  }, []);
  const recoverDaemon = useCallback(async (): Promise<void> => {
    if (daemonClient !== undefined) return;
    if (daemonRecoveryInFlightRef.current) return;
    const now = Date.now();
    if (now - lastDaemonRecoveryAtRef.current < 4_000) return;
    lastDaemonRecoveryAtRef.current = now;
    daemonRecoveryInFlightRef.current = true;
    try {
      const endpoint = await window.agentgo.getDaemonEndpoint();
      const current = endpointRef.current;
      endpointRef.current = endpoint;
      setDaemonError(null);
      setDaemonReachable(true);
      if (
        current === null ||
        current.port !== endpoint.port ||
        current.token !== endpoint.token
      ) {
        setClient(
          createDaemonClient({
            baseUrl: loopbackHttpUrl(endpoint.port),
            token: endpoint.token,
          }),
        );
      }
    } catch {
      setDaemonReachable(false);
    } finally {
      daemonRecoveryInFlightRef.current = false;
    }
  }, [daemonClient]);
  const trayBridgeAvailable = typeof window.agentgo?.reportTrayStatus === 'function';

  useEffect(() => {
    if (daemonClient !== undefined) return;
    let cancelled = false;
    window.agentgo
      .getDaemonEndpoint()
      .then((endpoint) => {
        if (cancelled) return;
        endpointRef.current = endpoint;
        setClient(
          createDaemonClient({
            baseUrl: loopbackHttpUrl(endpoint.port),
            token: endpoint.token,
          }),
        );
      })
      .catch((error: unknown) => {
        if (!cancelled) setDaemonError(error instanceof Error ? error.message : 'daemon failed');
      });
    return () => {
      cancelled = true;
    };
  }, [daemonClient]);

  useEffect(() => {
    if (daemonClient !== undefined || daemonError === null) return;
    void recoverDaemon();
    const timer = setInterval(() => {
      void recoverDaemon();
    }, 5_000);
    return () => clearInterval(timer);
  }, [daemonClient, daemonError, recoverDaemon]);

  useEffect(() => {
    if (client === null) return;
    let cancelled = false;
    void (async () => {
      try {
        const [agentList, sessionList] = await Promise.all([
          client.listAgents({}),
          listAllSessions(client),
        ]);
        if (cancelled) return;
        setAgents(agentList.agents);
        setSessions((previous) => reconcileSessions(previous, sessionList));
        setDaemonReachable(true);
        const firstAgent = agentList.agents[0];
        if (firstAgent !== undefined) {
          const preferred = agentList.agents.find((agent) => agent.isDefault);
          setAgentId((current) =>
            current.length > 0 ? current : preferred?.id ?? firstAgent.id,
          );
        }
      } catch (error) {
        if (!cancelled) {
          setDaemonReachable(false);
          setDaemonError(error instanceof Error ? error.message : 'failed to load daemon data');
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [client]);

  useEffect(() => {
    if (client === null || !trayBridgeAvailable) return;
    let cancelled = false;
    let refreshing = false;
    const refresh = async (): Promise<void> => {
      if (refreshing) return;
      refreshing = true;
      const epoch = sessionListEpochRef.current;
      try {
        const listed = await listAllSessions(client);
        if (cancelled || epoch !== sessionListEpochRef.current) return;
        setSessions((previous) => reconcileSessions(previous, listed));
        setDaemonReachable(true);
      } catch {
        if (!cancelled) {
          setDaemonReachable(false);
          void recoverDaemon();
        }
      } finally {
        refreshing = false;
      }
    };
    const timer = setInterval(() => void refresh(), 10_000);
    const onFocus = (): void => {
      void refresh();
    };
    window.addEventListener('focus', onFocus);
    return () => {
      cancelled = true;
      clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, [client, trayBridgeAvailable, recoverDaemon]);

  const [traySummary, setTraySummary] = useState<TraySummary | null>(null);

  useEffect(() => {
    setTraySummary(null);
    if (client === null || !trayBridgeAvailable) return;
    let cancelled = false;
    let controller: AbortController | null = null;
    let retryTimer: number | null = null;
    let failures = 0;
    const connect = async (): Promise<void> => {
      controller = new AbortController();
      try {
        for await (const reply of client.watchSessionSummary(
          {},
          { signal: controller.signal },
        )) {
          if (cancelled) return;
          failures = 0;
          setTraySummary({ running: reply.running, pending: reply.pending });
        }
      } catch {
        // Disconnects, including aborted streams, are handled below.
      }
      if (cancelled) return;
      // A closed stream means the daemon is no longer reporting a live summary.
      setTraySummary(null);
      void recoverDaemon();
      const delay = Math.min(500 * 2 ** failures, 5_000);
      failures += 1;
      retryTimer = window.setTimeout(() => void connect(), delay);
    };
    void connect();
    return () => {
      cancelled = true;
      controller?.abort();
      if (retryTimer !== null) window.clearTimeout(retryTimer);
    };
  }, [client, trayBridgeAvailable, recoverDaemon]);

  const trayStatus = useMemo(
    () => trayStatusFromSummary(traySummary, language),
    [traySummary, language],
  );

  const platform = trayPlatform();
  useEffect(() => {
    if (!trayBridgeAvailable) return;
    const icon = trayIconAssets.get(trayIconVisual(trayStatus, platform), platform);
    window.agentgo?.reportTrayStatus?.(
      icon === null ? { status: trayStatus } : { status: trayStatus, icon },
    );
  }, [trayStatus, platform, trayBridgeAvailable]);

  return {
    client,
    daemonError,
    daemonReachable,
    setDaemonReachable,
    recoverDaemon,
    invalidateSessionList,
  };
}

function trayPlatform(): NodeJS.Platform {
  const exposed = window.agentgo?.platform;
  if (exposed !== undefined) return exposed;
  const name = typeof navigator === 'undefined' ? '' : navigator.platform;
  if (/mac/i.test(name)) return 'darwin';
  if (/win/i.test(name)) return 'win32';
  return 'linux';
}
