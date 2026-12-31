import { useEffect, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import { backoffDelay, DEFAULT_SYNC_BACKOFF } from '@agentgo/core/retry';
import {
  PROMPT_SUGGESTION_EVENT,
  parsePromptSuggestionPayload,
  type PromptSuggestionPayload,
} from '@agentgo/core/session';
import type {
  MobileAgent,
  MobileEvent,
  MobileLiveEvent,
  MobileModelAvailability,
  MobileProject,
  MobileProviderModelDefaults,
  MobileSession,
} from '@agentgo/core/mobile';
import {
  createMobileRelayClient,
  type MobileRelayClient,
  type MobileRelayOptions,
} from '../../platform/relay.js';
import {
  sessionCacheProfileKey,
  type SessionCache,
} from '../../platform/session-cache.js';
import {
  catalogCacheKeys,
  loadCachedProjectName,
} from '../../platform/catalog-cache.js';
import {
  pullSessionEvents,
  pullSessionEventsBefore,
  smallerEventPageSize,
} from '../../platform/session-sync.js';
import { mobileCoalescerScheduler } from '../../platform/coalescer-scheduler.js';
import { virtualizationEnabled } from '../../platform/virtualization.js';
import {
  sharedRelayPort,
  useSharedRelay,
  type RelayPort,
  type SharedRelayState,
} from '../../platform/relay-provider.js';
import {
  applyEvents,
  applyLiveEvents,
  emptySessionView,
  fromSession,
  hydrateFromEvents,
  hydrateFromEventsAsync,
  prependEvents,
  prependEventsAsync,
  type MobileSessionView,
} from '../../state/session-reducer.js';
import { createEventCoalescer } from '@agentgo/core/transcript';
import type { OlderAnchor } from './use-transcript-scroll.js';
import type { MobileEffort } from './model-tree.js';
import {
  mergeFetchedSession,
  mergeSessionTitleUpdate,
  sessionTitleUpdateFromEvent,
} from './session-update.js';

export interface SessionSyncCopy {
  missingComputer: string;
  loadFailed: string;
  sessionMissing: string;
  loadEarlierFailed: string;
  connectFailed: string;
}

export interface SessionSyncScrollRefs {
  olderAnchorRef: MutableRefObject<OlderAnchor | null>;
  lastContentHeightRef: MutableRefObject<number | null>;
  scrollMetricsRef: MutableRefObject<{ offsetY: number } | null>;
  requestOlderRef: MutableRefObject<(() => void) | null>;
  resetMeasurements: () => void;
}

export interface SessionSyncOlderState {
  setHasOlder: Dispatch<SetStateAction<boolean>>;
  setOlderLoading: Dispatch<SetStateAction<boolean>>;
  setOlderError: Dispatch<SetStateAction<string | null>>;
}

export interface UseSessionSyncOptions {
  sessionId: string;
  relayOptions: Omit<
    MobileRelayOptions,
    | 'onSessionEventsChanged'
    | 'onSessionsChanged'
    | 'onLiveEvent'
    | 'onConnected'
    | 'onDisconnected'
    | 'onReconnectAttempt'
    | 'onHeartbeatResult'
  > | null;
  createRelay?: (options: MobileRelayOptions) => MobileRelayClient;
  sessionCache?: SessionCache | null;
  /** 打开入口已知的项目 ID，用于与 get_session 并行解析项目名。 */
  initialProjectId?: string;
  beginSync: () => () => void;
  copy: SessionSyncCopy;
  scroll: SessionSyncScrollRefs;
  older: SessionSyncOlderState;
  workspaceLiveRef: MutableRefObject<(event: MobileLiveEvent) => boolean>;
  onPromptSuggestion?: (payload: PromptSuggestionPayload) => void;
}

export interface SessionSyncController {
  view: MobileSessionView;
  setView: Dispatch<SetStateAction<MobileSessionView>>;
  session: MobileSession | null;
  projectName: string | undefined;
  connection: 'connecting' | 'online' | 'offline';
  loadingInitial: boolean;
  error: string | null;
  setError: Dispatch<SetStateAction<string | null>>;
  agents: MobileAgent[];
  setAgents: Dispatch<SetStateAction<MobileAgent[]>>;
  models: MobileModelAvailability[];
  setModels: Dispatch<SetStateAction<MobileModelAvailability[]>>;
  providerDefaults: MobileProviderModelDefaults[];
  setProviderDefaults: Dispatch<SetStateAction<MobileProviderModelDefaults[]>>;
  modelsForAgent: string | null;
  setModelsForAgent: Dispatch<SetStateAction<string | null>>;
  autoAppliedModelKey: MutableRefObject<string>;
  agentId: string;
  setAgentId: Dispatch<SetStateAction<string>>;
  model: { providerId: string; modelId: string } | null;
  setModel: Dispatch<SetStateAction<{ providerId: string; modelId: string } | null>>;
  providerId: string;
  setProviderId: Dispatch<SetStateAction<string>>;
  effort: MobileEffort;
  setEffort: Dispatch<SetStateAction<MobileEffort>>;
  mode: string;
  setMode: Dispatch<SetStateAction<string>>;
  relayRef: MutableRefObject<RelayPort | null>;
  sharedRelay: SharedRelayState | null;
}

/**
 * Owns the selected session's durable projection, relay connection, SQLite
 * hydration/cursor state, reconnect/backoff and older-history pagination.
 */
export function useSessionSync({
  sessionId,
  relayOptions,
  createRelay,
  sessionCache = null,
  initialProjectId,
  beginSync,
  copy,
  scroll,
  older,
  workspaceLiveRef,
  onPromptSuggestion,
}: UseSessionSyncOptions): SessionSyncController {
  const onPromptSuggestionRef = useRef(onPromptSuggestion);
  onPromptSuggestionRef.current = onPromptSuggestion;
  const [view, setView] = useState<MobileSessionView>(emptySessionView);
  const viewRef = useRef(view);
  viewRef.current = view;
  const [session, setSession] = useState<MobileSession | null>(null);
  const [projectNameEntry, setProjectNameEntry] = useState<{
    sessionKey: string;
    name: string;
  } | null>(null);
  const [connection, setConnection] = useState<'connecting' | 'online' | 'offline'>('connecting');
  const [loadingInitial, setLoadingInitial] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [agents, setAgents] = useState<MobileAgent[]>([]);
  const [models, setModels] = useState<MobileModelAvailability[]>([]);
  const [providerDefaults, setProviderDefaults] = useState<MobileProviderModelDefaults[]>([]);
  const [modelsForAgent, setModelsForAgent] = useState<string | null>(null);
  const autoAppliedModelKey = useRef('');
  const [agentId, setAgentId] = useState('');
  const [model, setModel] = useState<{ providerId: string; modelId: string } | null>(null);
  const [providerId, setProviderId] = useState('');
  const [effort, setEffort] = useState<MobileEffort>('medium');
  const [mode, setMode] = useState('');

  const cursorRef = useRef(0);
  const oldestSeqRef = useRef<number | null>(null);
  const firstSeqRef = useRef<number | null>(null);
  const loadingOlderRef = useRef(false);
  const olderPageSizeRef = useRef<number | undefined>(undefined);
  const relayRef = useRef<RelayPort | null>(null);
  const sharedRelay = useSharedRelay();
  const sharedRelayRef = useRef(sharedRelay);
  sharedRelayRef.current = sharedRelay;
  const profileKey =
    relayOptions === null
      ? null
      : sessionCacheProfileKey(relayOptions.serverUrl, relayOptions.computerId);
  const sessionKey = `${profileKey ?? ''}::${sessionId}`;
  const projectName =
    projectNameEntry !== null && projectNameEntry.sessionKey === sessionKey
      ? projectNameEntry.name
      : undefined;

  const {
    olderAnchorRef,
    lastContentHeightRef,
    scrollMetricsRef,
    requestOlderRef,
    resetMeasurements,
  } = scroll;
  const { setHasOlder, setOlderLoading, setOlderError } = older;

  useEffect(() => {
    if (relayOptions === null) {
      setError(copy.missingComputer);
      setLoadingInitial(false);
      return;
    }
    setLoadingInitial(true);
    let active = true;
    let epoch = 0;
    let hydrating = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let retryAttempt = 0;
    let pulling = false;
    let pendingTarget = 0;
    let generation = 0;
    let relay: RelayPort | null = null;
    let shared: SharedRelayState | null = null;
    let detachEvents: (() => void) | null = null;
    let unregisterEventHandlers: (() => void) | null = null;
    let knownProjectId =
      initialProjectId !== undefined && initialProjectId.length > 0
        ? initialProjectId
        : undefined;
    let projectRequest: { projectId: string; targetEpoch: number } | null = null;
    cursorRef.current = 0;
    oldestSeqRef.current = null;
    firstSeqRef.current = null;
    loadingOlderRef.current = false;
    olderPageSizeRef.current = undefined;
    resetMeasurements();
    requestOlderRef.current = null;
    setHasOlder(false);
    setOlderLoading(false);
    setOlderError(null);
    // A new session or relay means a new connection attempt: leave the
    // previous "online" state so workspace lists refetch once connected.
    setConnection('connecting');

    const clearRetry = (): void => {
      if (retryTimer !== null) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
    };
    const updateHasOlder = (): void => {
      const oldest = oldestSeqRef.current;
      const first = firstSeqRef.current;
      setHasOlder(oldest !== null && (first === null || oldest > first));
    };
    const liveCoalescer = createEventCoalescer<MobileLiveEvent>({
      flush: (events) => {
        setView((previous) => applyLiveEvents(previous, events));
      },
      scheduler: mobileCoalescerScheduler(),
      estimateBytes: (event) => event.payloadJson.length,
    });
    const applyBatch = (events: readonly MobileEvent[]): void => {
      if (events.length === 0) return;
      liveCoalescer.flush();
      setView((previous) => applyEvents(previous, events));
      for (const event of events) {
        const titleUpdate = sessionTitleUpdateFromEvent(event);
        if (titleUpdate !== null) {
          setSession((previous) => mergeSessionTitleUpdate(previous, titleUpdate));
        }
        if (event.type === 'session.mode.changed') {
          try {
            const payload = JSON.parse(event.payloadJson) as { mode?: unknown };
            if (typeof payload.mode === 'string' && payload.mode.length > 0) {
              setMode(payload.mode);
            }
          } catch {
            // ignore malformed payload
          }
        }
        cursorRef.current = Math.max(cursorRef.current, event.seq);
      }
    };
    const handleLiveEvent = (event: MobileLiveEvent): void => {
      if (event.sessionId !== sessionId) return;
      if (event.type === PROMPT_SUGGESTION_EVENT) {
        const payload = parsePromptSuggestionPayload(event.payloadJson);
        if (payload !== null) onPromptSuggestionRef.current?.(payload);
        return;
      }
      if (workspaceLiveRef.current(event)) return;
      liveCoalescer.push(event);
    };
    const loadAgents = async (
      currentRelay: RelayPort,
      currentAgent: string,
    ): Promise<void> => {
      try {
        const result = (await currentRelay.request('list_agents', {})) as {
          agents?: MobileAgent[];
        };
        if (active) setAgents(result.agents ?? []);
      } catch {
        // picker falls back to the current agent
      }
      try {
        if (active) setModelsForAgent(null);
        const result = (await currentRelay.request('list_models', {
          agentId: currentAgent,
        })) as {
          models?: MobileModelAvailability[];
          providerDefaults?: MobileProviderModelDefaults[];
        };
        if (active) {
          setModels(result.models ?? []);
          setProviderDefaults(result.providerDefaults ?? []);
          setModelsForAgent(currentAgent);
          autoAppliedModelKey.current = '';
        }
      } catch {
        // model list is optional for the chat surface
      }
    };
    const scheduleRetry = (targetEpoch: number): void => {
      if (!active || retryTimer !== null || relay === null || !relay.connected) return;
      retryAttempt += 1;
      const delay = backoffDelay(retryAttempt, DEFAULT_SYNC_BACKOFF);
      retryTimer = setTimeout(() => {
        retryTimer = null;
        void rehydrate(targetEpoch);
      }, delay);
    };
    const pullTo = async (
      targetSeq: number,
      targetEpoch: number,
    ): Promise<boolean> => {
      if (!active || targetEpoch !== epoch || relay === null) return false;
      if (pulling) {
        pendingTarget = Math.max(pendingTarget, targetSeq);
        return true;
      }
      pulling = true;
      clearRetry();
      try {
        const target = Math.max(targetSeq, cursorRef.current);
        const next = await pullSessionEvents(
          relay,
          sessionCache,
          profileKey,
          sessionId,
          cursorRef.current,
          target,
          {
            onEvents: (events) => applyBatch(events),
            onPage: (page) => {
              firstSeqRef.current = page.firstSeq;
              updateHasOlder();
            },
            shouldContinue: () => active && targetEpoch === epoch,
          },
        );
        if (!active || targetEpoch !== epoch) return false;
        cursorRef.current = next;
        if (sessionCache !== null && profileKey !== null) {
          void sessionCache
            .touchSession(profileKey, sessionId)
            .catch(() => undefined);
        }
        setError(null);
        return true;
      } catch (caught) {
        if (active && targetEpoch === epoch) {
          setError(caught instanceof Error ? caught.message : copy.loadFailed);
          scheduleRetry(targetEpoch);
        }
        return false;
      } finally {
        pulling = false;
        if (active && pendingTarget > cursorRef.current) {
          const next = pendingTarget;
          pendingTarget = 0;
          void pullTo(next, epoch);
        }
      }
    };
    const loadOlder = async (targetEpoch: number): Promise<void> => {
      if (!active || targetEpoch !== epoch || relay === null) return;
      if (loadingOlderRef.current) return;
      const oldest = oldestSeqRef.current;
      if (oldest === null) return;
      const first = firstSeqRef.current;
      if (first !== null && oldest <= first) {
        updateHasOlder();
        return;
      }
      const gen = generation;
      loadingOlderRef.current = true;
      setOlderLoading(true);
      setOlderError(null);
      const endSync = beginSync();
      try {
        liveCoalescer.flush();
        const page = await pullSessionEventsBefore(
          relay,
          sessionCache,
          profileKey,
          sessionId,
          oldest,
          {
            ...(olderPageSizeRef.current === undefined
              ? {}
              : { pageSize: olderPageSizeRef.current }),
            localLastSeq: cursorRef.current,
            shouldContinue: () =>
              active && targetEpoch === epoch && gen === generation,
          },
        );
        if (!active || targetEpoch !== epoch || gen !== generation) return;
        olderPageSizeRef.current = page.nextPageSize;
        firstSeqRef.current = page.firstSeq;
        if (page.events.length === 0 || page.events[0]!.seq >= oldest) {
          if (page.firstSeq === 0) firstSeqRef.current = oldest;
          updateHasOlder();
          return;
        }
        if (!virtualizationEnabled()) {
          olderAnchorRef.current = {
            offsetY: scrollMetricsRef.current?.offsetY ?? 0,
            contentHeight: lastContentHeightRef.current,
          };
        }
        const snapshot = viewRef.current;
        const hydrated = await prependEventsAsync(snapshot, page.events, {
          chunkSize: 2000,
        });
        if (!active || targetEpoch !== epoch || gen !== generation) return;
        setView((prev) => (prev === snapshot ? hydrated : prependEvents(prev, page.events)));
        oldestSeqRef.current = Math.min(oldest, page.events[0]!.seq);
        updateHasOlder();
      } catch (caught) {
        olderAnchorRef.current = null;
        olderPageSizeRef.current = smallerEventPageSize(olderPageSizeRef.current);
        if (active && targetEpoch === epoch && gen === generation) {
          setOlderError(
            caught instanceof Error ? caught.message : copy.loadEarlierFailed,
          );
        }
      } finally {
        loadingOlderRef.current = false;
        if (active) setOlderLoading(false);
        endSync();
      }
    };
    requestOlderRef.current = () => {
      void loadOlder(epoch);
    };
    const requestProjectName = (
      projectId: string,
      targetEpoch: number,
    ): void => {
      if (
        relay === null ||
        !active ||
        targetEpoch !== epoch ||
        projectId.length === 0 ||
        (projectRequest !== null &&
          projectRequest.projectId === projectId &&
          projectRequest.targetEpoch === targetEpoch)
      ) {
        return;
      }
      const requestRelay = relay;
      projectRequest = { projectId, targetEpoch };
      void (async () => {
        try {
          const projectResult = (await requestRelay.request('get_project', {
            projectId,
          })) as { project?: MobileProject };
          if (!active || targetEpoch !== epoch) return;
          const project = projectResult.project;
          if (
            project === undefined ||
            typeof project.name !== 'string' ||
            project.name.length === 0
          ) {
            return;
          }
          setProjectNameEntry({ sessionKey, name: project.name });
          if (sessionCache !== null && profileKey !== null) {
            try {
              await sessionCache.saveDocument(
                profileKey,
                catalogCacheKeys.projectSummary(projectId),
                { project },
              );
            } catch {
              // 缓存写入是 best effort。
            }
          }
        } catch {
          if (
            projectRequest !== null &&
            projectRequest.projectId === projectId &&
            projectRequest.targetEpoch === targetEpoch
          ) {
            projectRequest = null;
          }
        }
      })();
    };
    const resetLocalState = (fetched: MobileSession): void => {
      liveCoalescer.clear();
      generation += 1;
      cursorRef.current = 0;
      oldestSeqRef.current = null;
      firstSeqRef.current = null;
      olderPageSizeRef.current = undefined;
      olderAnchorRef.current = null;
      setOlderError(null);
      setView({ ...fromSession(fetched), lastSeq: 0 });
      updateHasOlder();
    };
    const rehydrate = async (targetEpoch: number): Promise<void> => {
      if (!active || targetEpoch !== epoch || hydrating || relay === null) return;
      hydrating = true;
      const endSync = beginSync();
      clearRetry();
      try {
        if (knownProjectId !== undefined) {
          requestProjectName(knownProjectId, targetEpoch);
        }
        const result = await relay.request('get_session', { sessionId });
        if (!active || targetEpoch !== epoch) return;
        const data = result as { session?: MobileSession; storeEpoch?: string };
        const fetched = data.session;
        if (fetched === undefined) throw new Error(copy.sessionMissing);
        const fetchedEpoch = data.storeEpoch ?? '';
        let reset = false;
        if (sessionCache !== null && profileKey !== null) {
          const cachedEpoch = await sessionCache.loadStoreEpoch(profileKey);
          if (cachedEpoch === null) {
            if (fetchedEpoch.length > 0) {
              await sessionCache.saveStoreEpoch(profileKey, fetchedEpoch);
            }
          } else if (fetchedEpoch.length > 0 && cachedEpoch !== fetchedEpoch) {
            await sessionCache.resetProfile(profileKey);
            resetLocalState(fetched);
            reset = true;
          }
        }
        if (!reset && fetched.lastSeq < cursorRef.current) {
          if (sessionCache !== null && profileKey !== null) {
            await sessionCache.replaceEvents(profileKey, sessionId, [], 0, 0);
          }
          resetLocalState(fetched);
        }
        const projectId = fetched.projectId;
        if (projectId !== undefined && projectId.length > 0) {
          knownProjectId = projectId;
          requestProjectName(projectId, targetEpoch);
        }
        if (fetched.lastSeq > cursorRef.current) {
          // Always prioritize the latest durable window when opening a session.
          // A stale cache can lag far behind (e.g. an old prefix window); pulling
          // forward page by page would replay the whole gap and make the UI load
          // from top to bottom instead of showing the latest messages first.
          const replaceCachedWindow = oldestSeqRef.current !== null;
          const tail = await pullSessionEventsBefore(
            relay,
            sessionCache,
            profileKey,
            sessionId,
            fetched.lastSeq + 1,
            {
              ...(olderPageSizeRef.current === undefined
                ? {}
                : { pageSize: olderPageSizeRef.current }),
              ...(replaceCachedWindow ? { replaceCache: true } : {}),
            },
          );
          if (!active || targetEpoch !== epoch) return;
          olderPageSizeRef.current = tail.nextPageSize;
          firstSeqRef.current = tail.firstSeq;
          if (tail.events.length > 0) {
            const highest = tail.events.at(-1)!.seq;
            const snapshot = viewRef.current;
            const base = {
              ...fromSession(fetched),
              lastSeq: 0,
              optimisticUsers: snapshot.optimisticUsers,
              liveByTurn: snapshot.liveByTurn,
            };
            const hydrated = await hydrateFromEventsAsync(
              base,
              tail.events,
              highest,
              { chunkSize: 2000 },
            );
            if (!active || targetEpoch !== epoch) return;
            setView((prev) => {
              if (prev === snapshot) return hydrated;
              if (replaceCachedWindow) {
                return hydrateFromEvents(
                  {
                    ...fromSession(fetched),
                    lastSeq: 0,
                    optimisticUsers: prev.optimisticUsers,
                    liveByTurn: prev.liveByTurn,
                  },
                  tail.events,
                  highest,
                );
              }
              return prev.durableRows.length === 0
                ? applyEvents(prev, tail.events)
                : prependEvents(prev, tail.events);
            });
            cursorRef.current = Math.max(cursorRef.current, highest);
            oldestSeqRef.current = tail.events[0]!.seq;
            const target = Math.max(fetched.lastSeq, tail.lastSeq);
            if (target > cursorRef.current && !(await pullTo(target, targetEpoch))) {
              return;
            }
          } else {
            const hydrated = await hydrateFromEventsAsync(
              { ...fromSession(fetched), lastSeq: 0 },
              [],
              fetched.lastSeq,
              { chunkSize: 2000 },
            );
            if (!active || targetEpoch !== epoch) return;
            setView(hydrated);
            cursorRef.current = fetched.lastSeq;
            if (replaceCachedWindow) oldestSeqRef.current = null;
          }
          updateHasOlder();
        }
        if (!active || targetEpoch !== epoch) return;
        setSession((previous) => mergeFetchedSession(previous, fetched));
        setAgentId(fetched.agentId);
        setModel(fetched.desiredModel ?? null);
        setProviderId(fetched.desiredModel?.providerId ?? '');
        setEffort(fetched.desiredEffort ?? 'medium');
        setMode(fetched.desiredMode ?? '');
        setError(null);
        retryAttempt = 0;
        void loadAgents(relay, fetched.agentId);
        relay.subscribeSession(sessionId);
      } catch (caught) {
        if (active && targetEpoch === epoch) {
          setError(caught instanceof Error ? caught.message : copy.loadFailed);
          scheduleRetry(targetEpoch);
        }
      } finally {
        endSync();
        if (active && targetEpoch === epoch) {
          hydrating = false;
          setLoadingInitial(false);
        }
      }
    };
    const handleSessionEventsChanged = (change: {
      sessionId: string;
      lastSeq: number;
    }): void => {
      if (!active || change.sessionId !== sessionId) return;
      if (change.lastSeq < cursorRef.current) {
        void rehydrate(epoch);
        return;
      }
      if (change.lastSeq > cursorRef.current) {
        void pullTo(change.lastSeq, epoch);
      }
    };
    const handleConnection = (
      connected: boolean,
      relayError: string | null = null,
    ): void => {
      epoch += 1;
      hydrating = false;
      clearRetry();
      if (!active) return;
      if (connected) {
        setError(null);
        setConnection('online');
        void rehydrate(epoch);
      } else {
        setConnection('offline');
        setLoadingInitial(false);
        if (relayError !== null) setError(relayError);
      }
    };

    const initialize = async (): Promise<void> => {
      if (sessionCache !== null && profileKey !== null) {
        const cache = sessionCache;
        const key = profileKey;
        try {
          const cachedSession = await cache.loadSession(key, sessionId);
          const cachedEvents = {
            events: [] as MobileEvent[],
            lastSeq: 0,
            firstSeq: 0,
          };
          let cacheCursor = 0;
          for (;;) {
            const page = await cache.loadEventsPage(key, sessionId, cacheCursor, 200);
            if (!active) return;
            cachedEvents.lastSeq = Math.max(cachedEvents.lastSeq, page.lastSeq);
            cachedEvents.firstSeq = Math.max(cachedEvents.firstSeq, page.firstSeq);
            if (page.events.length === 0) break;
            cachedEvents.events.push(...page.events);
            cacheCursor = page.events[page.events.length - 1]!.seq;
            if (page.events.length < 200) break;
            await new Promise<void>((resolve) => setTimeout(resolve, 0));
          }
          if (!active) return;
          if (cachedSession !== null) {
            setSession(cachedSession);
            const cachedProjectId = cachedSession.projectId;
            if (cachedProjectId !== undefined && cachedProjectId.length > 0) {
              knownProjectId = cachedProjectId;
              void loadCachedProjectName(cache, key, cachedProjectId).then(
                (cachedName) => {
                  if (!active || cachedName === undefined) return;
                  setProjectNameEntry((previous) =>
                    previous !== null && previous.sessionKey === sessionKey
                      ? previous
                      : { sessionKey, name: cachedName },
                  );
                },
              );
            }
            setAgentId(cachedSession.agentId);
            setModel(cachedSession.desiredModel ?? null);
            setProviderId(cachedSession.desiredModel?.providerId ?? '');
            setEffort(cachedSession.desiredEffort ?? 'medium');
            setMode(cachedSession.desiredMode ?? '');
            const hydrated = await hydrateFromEventsAsync(
              { ...fromSession(cachedSession), lastSeq: 0 },
              cachedEvents.events,
              cachedEvents.lastSeq,
              { chunkSize: 2000 },
            );
            if (!active) return;
            setView(hydrated);
            cursorRef.current = cachedEvents.lastSeq;
          } else if (cachedEvents.events.length > 0) {
            const hydrated = await hydrateFromEventsAsync(
              emptySessionView(sessionId),
              cachedEvents.events,
              cachedEvents.lastSeq,
              { chunkSize: 2000 },
            );
            if (!active) return;
            setView(hydrated);
            cursorRef.current = cachedEvents.lastSeq;
          }
          if (cachedEvents.events.length > 0) {
            oldestSeqRef.current = cachedEvents.events[0]!.seq;
            firstSeqRef.current =
              cachedEvents.firstSeq > 0 ? cachedEvents.firstSeq : null;
            updateHasOlder();
            setLoadingInitial(false);
          }
          sessionCache.pinSession(profileKey, sessionId);
          void sessionCache
            .touchSession(profileKey, sessionId)
            .catch(() => undefined);
        } catch {
          // cache is best effort; the network path still hydrates.
        }
      }
      if (!active) return;
      shared = sharedRelayRef.current;
      if (shared !== null) {
        relay = sharedRelayPort(() => sharedRelayRef.current);
        unregisterEventHandlers = shared.registerEventHandlers({
          onSessionEventsChanged: handleSessionEventsChanged,
          onLiveEvent: handleLiveEvent,
        });
        detachEvents = shared.onConnectionChange(handleConnection);
      } else {
        const client = (createRelay ?? createMobileRelayClient)({
          ...relayOptions,
          onSessionEventsChanged: handleSessionEventsChanged,
          onLiveEvent: handleLiveEvent,
          onDisconnected: () => handleConnection(false),
          onConnected: () => handleConnection(true),
        });
        relay = client;
        relayRef.current = relay;
        void client.connect().catch((caught: unknown) => {
          if (active) {
            setLoadingInitial(false);
            setError(caught instanceof Error ? caught.message : copy.connectFailed);
          }
        });
      }
      relayRef.current = relay;
      if (knownProjectId !== undefined && relay.connected) {
        requestProjectName(knownProjectId, epoch);
      }
    };
    void initialize();
    return () => {
      active = false;
      epoch += 1;
      hydrating = false;
      clearRetry();
      liveCoalescer.clear();
      relayRef.current = null;
      if (sessionCache !== null && profileKey !== null) {
        sessionCache.unpinSession(profileKey, sessionId);
      }
      if (relay !== null) relay.unsubscribeSession(sessionId);
      unregisterEventHandlers?.();
      unregisterEventHandlers = null;
      if (shared !== null) {
        detachEvents?.();
      } else {
        relay?.close();
      }
    };
  }, [
    beginSync,
    relayOptions,
    sessionId,
    createRelay,
    sessionCache,
    profileKey,
    copy,
    resetMeasurements,
    requestOlderRef,
    olderAnchorRef,
    lastContentHeightRef,
    scrollMetricsRef,
    setHasOlder,
    setOlderLoading,
    setOlderError,
    workspaceLiveRef,
  ]);

  return {
    view,
    setView,
    session,
    projectName,
    connection,
    loadingInitial,
    error,
    setError,
    agents,
    setAgents,
    models,
    setModels,
    providerDefaults,
    setProviderDefaults,
    modelsForAgent,
    setModelsForAgent,
    autoAppliedModelKey,
    agentId,
    setAgentId,
    model,
    setModel,
    providerId,
    setProviderId,
    effort,
    setEffort,
    mode,
    setMode,
    relayRef,
    sharedRelay,
  };
}
