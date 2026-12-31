import type {
  PermissionCard,
  SessionProjectionState,
  TranscriptRow,
  UserTranscriptItem,
} from '@agentgo/core/transcript';
import {
  appendOptimisticUser,
  applyDurableEvents,
  applyLiveEvents as applyLiveEventsCore,
  hydrateFromEvents as hydrateFromEventsCore,
  hydrateFromEventsAsync,
  removeOptimisticUser as removeOptimisticUserCore,
  toTranscriptRow,
  type HydrateAsyncOptions,
} from '@agentgo/core/transcript';
import { SessionStatus } from '@agentgo/proto/daemon';
import type { Event, LiveEvent, Session } from '@agentgo/client/daemon';
import type { UiSessionStatus } from './toolbar.js';

export type { PermissionCard };

export interface SessionViewState extends SessionProjectionState<UiSessionStatus> {
  sessionId: string | null;
}

export function statusName(status: SessionStatus): UiSessionStatus {
  switch (status) {
    case SessionStatus.RUNNING:
      return 'running';
    case SessionStatus.PENDING:
      return 'pending';
    case SessionStatus.ENDED:
      return 'ended';
    default:
      return 'completed';
  }
}

export function initialSessionState(): SessionViewState {
  return {
    sessionId: null,
    status: 'completed',
    items: [],
    permission: null,
    planApproval: null,
    streamingId: null,
    activeTurnId: null,
    activeTurnStartedAt: null,
    lastSeq: 0,
    notice: null,
    contextUsage: null,
    liveUsage: null,
    durableRows: [],
    optimisticUsers: [],
    liveByTurn: {},
    terminalTurns: [],
  };
}

export function fromSession(session: Session): SessionViewState {
  return {
    ...initialSessionState(),
    sessionId: session.id,
    status: statusName(session.status),
    // Session snapshots carry metadata only; transcript items come from durable events.
  };
}

export function appendUserMessage(
  state: SessionViewState,
  text: string,
  clientTurnId: string,
  attachments?: UserTranscriptItem['attachments'],
): SessionViewState {
  return appendOptimisticUser(state, text, clientTurnId, attachments);
}

export function setNotice(state: SessionViewState, notice: string | null): SessionViewState {
  return { ...state, notice };
}

/** Roll back an optimistic user message when startTurn is rejected. */
export function removeOptimisticUser(
  state: SessionViewState,
  clientTurnId: string,
): SessionViewState {
  return removeOptimisticUserCore(state, clientTurnId);
}

export function rowFromEvent(event: Event): TranscriptRow {
  return toTranscriptRow(
    {
      type: event.type,
      payloadJson: event.payloadJson,
      seq: Number(event.seq),
      rowKind: event.rowKind,
      ...(event.turnId === undefined ? {} : { turnId: event.turnId }),
      createdAt: Number(event.createdAt),
      uuid: event.uuid,
      parentUuid: event.parentUuid,
      subpath: event.subpath,
      isSidechain: event.isSidechain,
      timestamp: event.timestamp,
      provider: event.provider,
    },
    { dropEmptyStrings: true },
  );
}

function statusFromPayload(payload: Record<string, unknown>): UiSessionStatus {
  return String(payload.status ?? 'completed') as UiSessionStatus;
}

export function hydrateFromEvents(
  state: SessionViewState,
  events: readonly Event[],
  lastSeq: number,
): SessionViewState {
  return hydrateFromEventRows(state, events.map(rowFromEvent), lastSeq);
}

export function hydrateFromEventRows(
  state: SessionViewState,
  rows: readonly TranscriptRow[],
  lastSeq: number,
): SessionViewState {
  return hydrateFromEventsCore(state, rows, lastSeq, { statusFromPayload });
}

export function hydrateFromEventRowsAsync(
  state: SessionViewState,
  rows: readonly TranscriptRow[],
  lastSeq: number,
  options?: HydrateAsyncOptions,
): Promise<SessionViewState> {
  return hydrateFromEventsAsync(state, rows, lastSeq, { statusFromPayload }, options);
}

export function applyDaemonEvent(state: SessionViewState, event: Event): SessionViewState {
  return applyDaemonEvents(state, [event]);
}

export function applyDaemonEvents(
  state: SessionViewState,
  events: readonly Event[],
): SessionViewState {
  const rows: TranscriptRow[] = [];
  for (const event of events) {
    if (state.sessionId !== null && state.sessionId !== event.sessionId) continue;
    rows.push(rowFromEvent(event));
  }
  if (rows.length === 0) return state;
  return applyDurableEvents(state, rows, { statusFromPayload });
}

function liveStatus(state: SessionProjectionState<UiSessionStatus>): UiSessionStatus {
  if (state.status === 'ended') return 'ended';
  if (
    state.status === 'pending' ||
    state.permission !== null ||
    state.planApproval?.status === 'pending'
  ) {
    return 'pending';
  }
  return 'running';
}

export function applyLiveEvent(state: SessionViewState, event: LiveEvent): SessionViewState {
  return applyLiveEvents(state, [event]);
}

export function applyLiveEvents(
  state: SessionViewState,
  events: readonly LiveEvent[],
): SessionViewState {
  const live = events
    .filter((event) => state.sessionId === null || state.sessionId === event.sessionId)
    .map((event) => ({
      type: event.type,
      payloadJson: event.payloadJson,
      ...(event.turnId === undefined ? {} : { turnId: event.turnId }),
    }));
  if (live.length === 0) return state;
  return applyLiveEventsCore(state, live, { liveStatus });
}
