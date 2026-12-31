import { useEffect, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import type { DaemonClient } from '@agentgo/client/daemon';
import { createEventCoalescer } from '@agentgo/core/transcript';
import {
  PROMPT_SUGGESTION_EVENT,
  parsePromptSuggestionPayload,
  type PromptSuggestionPayload,
} from '@agentgo/core/session';
import { EffortLevel } from '@agentgo/proto/daemon';
import type { LiveEvent, Session } from '@agentgo/client/daemon';
import { desktopCoalescerScheduler } from '../lib/coalescer-scheduler.js';
import type { ModelRefValue } from '../lib/model-picker.js';
import {
  applyDaemonEvent,
  applyLiveEvent,
  applyLiveEvents,
  fromSession,
  hydrateFromEventRowsAsync,
  initialSessionState,
  rowFromEvent,
  type SessionViewState,
} from '../lib/session-store.js';
import { startSessionSync } from '../lib/session-sync.js';
import { SessionViewCache } from '../lib/session-view-cache.js';
import { sessionUpdateFromEvent, upsertSession } from '../lib/session-list.js';

export interface SessionSyncController {
  /** True while an uncached session is loading its initial history. */
  loading: boolean;
}

export interface UseSessionSyncOptions {
  client: DaemonClient | null;
  selected: string | null;
  chat: SessionViewState;
  setChat: Dispatch<SetStateAction<SessionViewState>>;
  lastSeqRef: MutableRefObject<number>;
  setSessions: Dispatch<SetStateAction<Session[]>>;
  setProjectSessions: Dispatch<SetStateAction<Session[]>>;
  setAgentId: Dispatch<SetStateAction<string>>;
  setModel: Dispatch<SetStateAction<ModelRefValue | null>>;
  setModelProviderId: Dispatch<SetStateAction<string>>;
  setEffort: Dispatch<SetStateAction<EffortLevel>>;
  setMode: Dispatch<SetStateAction<string>>;
  setDaemonReachable: (reachable: boolean) => void;
  recoverDaemon: () => Promise<void>;
  onPromptSuggestion?: (payload: PromptSuggestionPayload, sessionId: string) => void;
}

/**
 * Subscribes the selected session to the daemon and folds durable/live events
 * into the conversation state and session list.
 */
export function useSessionSync({
  client,
  selected,
  chat,
  setChat,
  lastSeqRef,
  setSessions,
  setProjectSessions,
  setAgentId,
  setModel,
  setModelProviderId,
  setEffort,
  setMode,
  setDaemonReachable,
  recoverDaemon,
  onPromptSuggestion,
}: UseSessionSyncOptions): SessionSyncController {
  const cacheRef = useRef<SessionViewCache>(new SessionViewCache());
  const chatRef = useRef(chat);
  chatRef.current = chat;
  const onPromptSuggestionRef = useRef(onPromptSuggestion);
  onPromptSuggestionRef.current = onPromptSuggestion;
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (client === null || selected === null) {
      setLoading(false);
      return;
    }
    const cache = cacheRef.current;
    const cached = cache.get(selected);
    if (cached !== undefined) {
      setChat({ ...cached.state, notice: null });
      lastSeqRef.current = cached.cursor;
      setLoading(false);
    } else {
      setChat(initialSessionState());
      lastSeqRef.current = 0;
      setLoading(true);
    }
    const liveCoalescer = createEventCoalescer<LiveEvent>({
      flush: (events) => setChat((previous) => applyLiveEvents(previous, events)),
      scheduler: desktopCoalescerScheduler(),
      maxBatch: 256,
      maxBytes: 1024 * 1024,
      estimateBytes: (event) => event.payloadJson.length,
    });
    const cleanup = startSessionSync({
      client,
      sessionId: selected,
      getCursor: () => BigInt(lastSeqRef.current),
      initiallyHydrated: cached !== undefined,
      toRow: rowFromEvent,
      onSession: (session) => {
        setSessions((previous) => upsertSession(previous, session));
        if (session.agentId.length > 0) setAgentId(session.agentId);
        if (session.desiredModel !== undefined) {
          setModel({
            providerId: session.desiredModel.providerId,
            modelId: session.desiredModel.modelId,
          });
          setModelProviderId(session.desiredModel.providerId);
        }
        if (session.desiredEffort !== EffortLevel.UNSPECIFIED) {
          setEffort(session.desiredEffort);
        }
        if (session.desiredMode.length > 0) setMode(session.desiredMode);
      },
      onHydrate: async (session, rows, lastSeq, signal) => {
        liveCoalescer.clear();
        const hydrated = await hydrateFromEventRowsAsync(
          fromSession(session),
          rows,
          Number(lastSeq),
          { signal },
        );
        setChat((previous) => ({ ...hydrated, notice: previous.notice }));
        lastSeqRef.current = Number(lastSeq);
        setLoading(false);
      },
      onDurable: (event) => {
        // Durable rows must be visible before any buffered live delta that
        // follows them, so flush the delta buffer first.
        liveCoalescer.flush();
        setChat((previous) => applyDaemonEvent(previous, event));
        lastSeqRef.current = Math.max(lastSeqRef.current, Number(event.seq));
        const sessionUpdate = sessionUpdateFromEvent(event);
        if (sessionUpdate !== null) {
          setSessions((previous) => upsertSession(previous, sessionUpdate));
          setProjectSessions((previous) =>
            previous.some((session) => session.id === sessionUpdate.id)
              ? upsertSession(previous, sessionUpdate)
              : previous,
          );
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
      },
      onLive: (event) => {
        if (event.type === PROMPT_SUGGESTION_EVENT) {
          const payload = parsePromptSuggestionPayload(event.payloadJson);
          if (payload !== null) onPromptSuggestionRef.current?.(payload, selected);
          return;
        }
        if (event.type === 'turn.delta') {
          liveCoalescer.push(event);
          return;
        }
        liveCoalescer.flush();
        setChat((previous) => applyLiveEvent(previous, event));
      },
      onStatus: (status) => {
        if (status === 'online') setDaemonReachable(true);
        else if (status === 'offline') setDaemonReachable(false);
      },
      onNotFound: () => {
        cache.delete(selected);
        setChat(initialSessionState());
        setLoading(false);
      },
      onDaemonUnavailable: () => {
        void recoverDaemon();
      },
    });
    return () => {
      liveCoalescer.clear();
      cleanup();
      const state = chatRef.current;
      if (state.sessionId === selected) {
        cache.set(selected, { state, cursor: state.lastSeq });
      }
    };
  }, [client, selected, recoverDaemon]);

  return { loading };
}
