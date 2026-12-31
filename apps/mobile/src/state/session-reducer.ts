import type {
  PermissionCard,
  SessionProjectionState,
  TranscriptRow,
  UserTranscriptItem,
} from '@agentgo/core/transcript';
import {
  appendOptimisticUser,
  applyDurableEvent,
  applyDurableEvents,
  applyLiveEvent as applyLiveEventCore,
  applyLiveEvents as applyLiveEventsCore,
  hydrateFromEvents as hydrateFromEventsCore,
  hydrateFromEventsAsync as hydrateFromEventsAsyncCore,
  prependDurableEvents as prependDurableEventsCore,
  prependDurableEventsAsync as prependDurableEventsAsyncCore,
  removeOptimisticUser as removeOptimisticUserCore,
  toTranscriptRow,
  type HydrateAsyncOptions,
} from '@agentgo/core/transcript';
import type {
  MobileEvent,
  MobileLiveEvent,
  MobileSession,
  MobileSessionStatus,
} from '@agentgo/core/mobile';

export type MobilePermission = PermissionCard;

export interface MobileSessionView extends SessionProjectionState<MobileSessionStatus> {
  sessionId: string;
}

export function emptySessionView(sessionId = ''): MobileSessionView {
  return {
    sessionId,
    status: 'completed',
    items: [],
    permission: null,
    planApproval: null,
    streamingId: null,
    activeTurnId: null,
    activeTurnStartedAt: null,
    notice: null,
    lastSeq: 0,
    contextUsage: null,
    liveUsage: null,
    durableRows: [],
    optimisticUsers: [],
    liveByTurn: {},
    terminalTurns: [],
  };
}

export function fromSession(session: MobileSession): MobileSessionView {
  return {
    ...emptySessionView(session.id),
    status: session.status,
    // Session snapshots carry metadata only; transcript items come from durable events.
    lastSeq: session.lastSeq,
  };
}

export function appendUser(
  state: MobileSessionView,
  text: string,
  clientTurnId: string,
  attachments?: UserTranscriptItem['attachments'],
): MobileSessionView {
  return appendOptimisticUser(state, text, clientTurnId, attachments);
}

/** Roll back an optimistic user message when start_turn is rejected. */
export function removeOptimisticUser(
  state: MobileSessionView,
  clientTurnId: string,
): MobileSessionView {
  return removeOptimisticUserCore(state, clientTurnId);
}

function toRow(event: MobileEvent): TranscriptRow {
  return toTranscriptRow(event);
}

const durableOptions = {
  statusFromPayload: (payload: Record<string, unknown>, current: MobileSessionStatus) =>
    typeof payload.status === 'string' ? (payload.status as MobileSessionStatus) : current,
};

function sessionRows(
  state: MobileSessionView,
  events: readonly MobileEvent[],
): TranscriptRow[] {
  return events
    .filter((event) => state.sessionId.length === 0 || state.sessionId === event.sessionId)
    .map(toRow);
}

export function hydrateFromEvents(
  state: MobileSessionView,
  events: readonly MobileEvent[],
  lastSeq: number,
): MobileSessionView {
  return hydrateFromEventsCore(state, events.map(toRow), lastSeq, durableOptions);
}

/** Chunked hydration for cached histories; yields to the JS thread between chunks. */
export function hydrateFromEventsAsync(
  state: MobileSessionView,
  events: readonly MobileEvent[],
  lastSeq: number,
  options?: HydrateAsyncOptions,
): Promise<MobileSessionView> {
  return hydrateFromEventsAsyncCore(
    state,
    events.map(toRow),
    lastSeq,
    durableOptions,
    options,
  );
}

export function applyEvents(
  state: MobileSessionView,
  events: readonly MobileEvent[],
): MobileSessionView {
  const rows = sessionRows(state, events);
  if (rows.length === 0) return state;
  return applyDurableEvents(state, rows, durableOptions);
}

/** Prepend durable events older than the loaded window and rebuild the view. */
export function prependEvents(
  state: MobileSessionView,
  events: readonly MobileEvent[],
): MobileSessionView {
  const rows = sessionRows(state, events);
  if (rows.length === 0) return state;
  return prependDurableEventsCore(state, rows);
}

/** Chunked variant for large scroll-back pages. */
export function prependEventsAsync(
  state: MobileSessionView,
  events: readonly MobileEvent[],
  options?: HydrateAsyncOptions,
): Promise<MobileSessionView> {
  const rows = sessionRows(state, events);
  if (rows.length === 0) return Promise.resolve(state);
  return prependDurableEventsAsyncCore(
    state,
    rows,
    options === undefined ? {} : options,
  );
}

export function applyEvent(state: MobileSessionView, event: MobileEvent): MobileSessionView {
  if (event.seq <= state.lastSeq) return state;
  if (state.sessionId.length > 0 && state.sessionId !== event.sessionId) return state;
  return applyDurableEvent(state, toRow(event), durableOptions);
}

function liveStatus(state: SessionProjectionState<MobileSessionStatus>): MobileSessionStatus {
  return state.status === 'pending' || state.status === 'ended' ? state.status : 'running';
}

function liveEventsOf(events: readonly MobileLiveEvent[]) {
  return events.map((event) => ({
    type: event.type,
    payloadJson: event.payloadJson,
    ...(event.turnId === undefined ? {} : { turnId: event.turnId }),
  }));
}

export function applyLiveEvents(
  state: MobileSessionView,
  events: readonly MobileLiveEvent[],
): MobileSessionView {
  const matching = events.filter(
    (event) => state.sessionId.length === 0 || state.sessionId === event.sessionId,
  );
  if (matching.length === 0) return state;
  return applyLiveEventsCore(state, liveEventsOf(matching), { liveStatus });
}

export function applyLiveEvent(
  state: MobileSessionView,
  event: MobileLiveEvent,
): MobileSessionView {
  if (state.sessionId.length > 0 && state.sessionId !== event.sessionId) return state;
  return applyLiveEventCore(
    state,
    {
      type: event.type,
      payloadJson: event.payloadJson,
      ...(event.turnId === undefined ? {} : { turnId: event.turnId }),
    },
    { liveStatus },
  );
}
