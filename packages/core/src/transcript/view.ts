import { TranscriptBuilder } from './builder.js';
import {
  anchorPlanApprovalCards,
  contextUsageOf,
  planApprovalCardOf,
  planApprovalStatusOf,
  type PlanApprovalCard,
} from './plan-approval.js';
import { mergeTranscriptItem, type ContextWindowUsage } from './format.js';
import { steeredUserLineUuid, type TranscriptRow } from './lines.js';
import type { TranscriptItem, UserTranscriptItem } from './types.js';

/**
 * Shared transcript projection used by the desktop and mobile clients.
 *
 * Hosts keep their own wire-to-row adapters and pass the two places where
 * their semantics intentionally differ (`statusFromPayload` and `liveStatus`).
 */

export type {
  PlanApprovalCard,
  PlanApprovalOptionView,
  PlanApprovalStatus,
} from './plan-approval.js';

export interface PermissionCard {
  permissionId: string;
  detail: string;
}

export interface LiveTurnUsage {
  turnId: string;
  inputTokens?: number;
  cachedInputTokens?: number;
  outputTokens?: number;
  requestCount?: number;
}

export interface SessionProjectionState<Status extends string> {
  sessionId: string | null;
  status: Status;
  items: TranscriptItem[];
  permission: PermissionCard | null;
  planApproval: PlanApprovalCard | null;
  streamingId: string | null;
  activeTurnId: string | null;
  activeTurnStartedAt: number | null;
  notice: string | null;
  lastSeq: number;
  contextUsage: ContextWindowUsage | null;
  liveUsage: LiveTurnUsage | null;
  durableRows: TranscriptRow[];
  optimisticUsers: UserTranscriptItem[];
  liveByTurn: Record<string, TranscriptItem[]>;
  terminalTurns: string[];
}

export interface RowEvent {
  type: string;
  payloadJson: string;
  seq: number;
  rowKind?: string;
  turnId?: string;
  createdAt: number;
  uuid?: string;
  parentUuid?: string;
  subpath?: string;
  isSidechain?: boolean;
  timestamp?: string;
  provider?: string;
}

export interface LiveEventLike {
  type: string;
  payloadJson: string;
  turnId?: string;
}

export interface DurableEventOptions<Status extends string> {
  statusFromPayload(payload: Record<string, unknown>, current: Status): Status;
}

export interface LiveEventOptions<Status extends string> {
  liveStatus(state: SessionProjectionState<Status>): Status;
}

export interface RowOptions {
  /** Drop empty optional strings instead of treating them as present. */
  dropEmptyStrings?: boolean;
}

export function payloadOf(json: string): Record<string, unknown> {
  try {
    return JSON.parse(json) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function present(value: string | undefined, dropEmptyStrings: boolean): boolean {
  if (value === undefined) return false;
  return dropEmptyStrings ? value.length > 0 : true;
}

export function toTranscriptRow(event: RowEvent, options: RowOptions = {}): TranscriptRow {
  const drop = options.dropEmptyStrings === true;
  return {
    type: event.type,
    payload: payloadOf(event.payloadJson),
    seq: event.seq,
    rowKind: event.rowKind === 'line' ? 'line' : 'daemon',
    ...(present(event.turnId, drop) ? { turnId: event.turnId } : {}),
    createdAt: event.createdAt,
    ...(present(event.uuid, drop) ? { uuid: event.uuid } : {}),
    ...(present(event.parentUuid, drop) ? { parentUuid: event.parentUuid } : {}),
    ...(present(event.subpath, drop) ? { subpath: event.subpath } : {}),
    ...(event.isSidechain === true ? { isSidechain: true } : {}),
    ...(present(event.timestamp, drop) ? { timestamp: event.timestamp } : {}),
    ...(present(event.provider, drop) ? { provider: event.provider } : {}),
  };
}

function terminalTurnOf(row: TranscriptRow): string | undefined {
  if (row.rowKind === 'line') return undefined;
  if (
    row.type !== 'turn.completed' &&
    row.type !== 'turn.failed' &&
    row.type !== 'turn.canceled'
  ) {
    return undefined;
  }
  const payload = row.payload as Record<string, unknown> | null;
  const turnId = payload !== null && typeof payload === 'object' ? payload.turnId : undefined;
  if (typeof turnId === 'string') return turnId;
  return row.turnId;
}

interface DurableProjection {
  items: TranscriptItem[];
  ids: Set<string>;
}

interface DurableEntry {
  builder: TranscriptBuilder;
  projection: DurableProjection;
  /** Set once the builder is advanced to a child row list. */
  consumed: boolean;
}

/**
 * Durable replay is the expensive part of projection. Cache it per
 * (durableRows, optimisticUsers) array identity, and advance the cached
 * builder by one row for linear appends so streaming deltas do not replay the
 * whole history. The projection holds its own item snapshot, so advancing a
 * consumed builder never changes a previously returned result.
 */
const durableEntries = new WeakMap<
  readonly TranscriptRow[],
  WeakMap<readonly UserTranscriptItem[], DurableEntry>
>();

function createProjection(builder: TranscriptBuilder): DurableProjection {
  const items = builder.durable();
  return { items, ids: new Set(items.map((item) => item.id)) };
}

function buildEntry<Status extends string, S extends SessionProjectionState<Status>>(
  state: S,
): DurableEntry {
  const builder = new TranscriptBuilder();
  // Durable history must be applied first: optimistic users are appended to
  // the end of the timeline, and a durable user line replaces the matching
  // optimistic entry in place by clientTurnId.
  for (const row of state.durableRows) builder.applyDurable(row);
  for (const user of state.optimisticUsers) {
    if (user.clientTurnId !== undefined) {
      builder.addOptimisticUser(user.clientTurnId, user.text, user.id, user.attachments);
    }
  }
  return { builder, projection: createProjection(builder), consumed: false };
}

function durableEntry<Status extends string, S extends SessionProjectionState<Status>>(
  state: S,
): DurableEntry {
  let byUsers = durableEntries.get(state.durableRows);
  if (byUsers === undefined) {
    byUsers = new WeakMap();
    durableEntries.set(state.durableRows, byUsers);
  }
  const cached = byUsers.get(state.optimisticUsers);
  if (cached !== undefined) return cached;
  const entry = buildEntry(state);
  byUsers.set(state.optimisticUsers, entry);
  return entry;
}

function storeEntry(
  rows: readonly TranscriptRow[],
  users: readonly UserTranscriptItem[],
  entry: DurableEntry,
): void {
  let byUsers = durableEntries.get(rows);
  if (byUsers === undefined) {
    byUsers = new WeakMap();
    durableEntries.set(rows, byUsers);
  }
  byUsers.set(users, entry);
}

function durableProjection<Status extends string, S extends SessionProjectionState<Status>>(
  state: S,
): DurableProjection {
  return durableEntry(state).projection;
}

/**
 * Append an optimistic user row for a message injected into a running turn.
 * The id matches the Daemon's durable row uuid so the durable projection
 * suppresses the live copy once it arrives.
 */
export function appendOptimisticSteer<
  Status extends string,
  S extends SessionProjectionState<Status>,
>(state: S, turnId: string, clientMessageId: string, text: string): S {
  if (turnId.length === 0) return state;
  const id = steeredUserLineUuid(clientMessageId);
  const items = state.liveByTurn[turnId] ?? [];
  if (items.some((item) => item.id === id)) return state;
  const item: UserTranscriptItem = {
    type: 'user',
    id,
    turnId,
    text,
    optimistic: true,
    steered: true,
    status: 'completed',
  };
  return projectState({
    ...state,
    liveByTurn: { ...state.liveByTurn, [turnId]: [...items, item] },
  } as S);
}

/** Remove an optimistic live item after a steering request fails. */
/** Append an optimistic user turn before the daemon acknowledges it. */
export function appendOptimisticUser<
  Status extends string,
  S extends SessionProjectionState<Status>,
>(
  state: S,
  text: string,
  clientTurnId: string,
  attachments?: UserTranscriptItem['attachments'],
): S {
  const item: UserTranscriptItem = {
    type: 'user',
    id: `user-${clientTurnId}`,
    clientTurnId,
    text,
    ...(attachments === undefined || attachments.length === 0 ? {} : { attachments }),
    optimistic: true,
    status: 'completed',
  };
  return projectState({
    ...state,
    status: 'running' as Status,
    optimisticUsers: [...state.optimisticUsers, item],
  } as S);
}

/** Roll back an optimistic user turn when starting the turn is rejected. */
export function removeOptimisticUser<
  Status extends string,
  S extends SessionProjectionState<Status>,
>(state: S, clientTurnId: string): S {
  const optimisticUsers = state.optimisticUsers.filter(
    (item) => item.clientTurnId !== clientTurnId,
  );
  if (optimisticUsers.length === state.optimisticUsers.length) return state;
  return projectState({
    ...state,
    optimisticUsers,
    status: state.activeTurnId === null ? ('completed' as Status) : state.status,
  } as S);
}

export function removeLiveItem<
  Status extends string,
  S extends SessionProjectionState<Status>,
>(state: S, turnId: string, itemId: string): S {
  const items = state.liveByTurn[turnId];
  if (items === undefined) return state;
  const next = items.filter((item) => item.id !== itemId);
  if (next.length === items.length) return state;
  const liveByTurn = { ...state.liveByTurn };
  if (next.length === 0) delete liveByTurn[turnId];
  else liveByTurn[turnId] = next;
  return projectState({ ...state, liveByTurn } as S);
}

const terminalSets = new WeakMap<readonly string[], Set<string>>();

function terminalSetOf(turns: readonly string[]): Set<string> {
  let set = terminalSets.get(turns);
  if (set === undefined) {
    set = new Set(turns);
    terminalSets.set(turns, set);
  }
  return set;
}

const combinedItems = new WeakMap<
  readonly TranscriptItem[],
  WeakMap<object, WeakMap<readonly string[], TranscriptItem[]>>
>();

function cachedCombinedItems(
  durable: readonly TranscriptItem[],
  liveByTurn: object,
  terminalTurns: readonly string[],
): TranscriptItem[] | undefined {
  return combinedItems.get(durable)?.get(liveByTurn)?.get(terminalTurns);
}

function storeCombinedItems(
  durable: readonly TranscriptItem[],
  liveByTurn: object,
  terminalTurns: readonly string[],
  items: TranscriptItem[],
): void {
  let byLive = combinedItems.get(durable);
  if (byLive === undefined) {
    byLive = new WeakMap();
    combinedItems.set(durable, byLive);
  }
  let byTurns = byLive.get(liveByTurn);
  if (byTurns === undefined) {
    byTurns = new WeakMap();
    byLive.set(liveByTurn, byTurns);
  }
  byTurns.set(terminalTurns, items);
}

export function projectState<Status extends string, S extends SessionProjectionState<Status>>(
  state: S,
): S {
  const durable = durableProjection(state);
  const terminal = terminalSetOf(state.terminalTurns);
  const entries =
    state.liveByTurn instanceof Map
      ? [...state.liveByTurn.entries()]
      : Object.entries(state.liveByTurn);
  let hasLive = false;
  for (const [turnId, liveItems] of entries) {
    if (terminal.has(turnId)) continue;
    for (const item of liveItems) {
      if (!durable.ids.has(item.id)) {
        hasLive = true;
        break;
      }
    }
    if (hasLive) break;
  }
  if (!hasLive) {
    return state.items === durable.items ? state : ({ ...state, items: durable.items } as S);
  }
  const cached = cachedCombinedItems(durable.items, state.liveByTurn, state.terminalTurns);
  if (cached !== undefined) {
    return state.items === cached ? state : ({ ...state, items: cached } as S);
  }
  const items = [...durable.items];
  const liveSeen = new Set<string>();
  for (const [turnId, liveItems] of entries) {
    if (terminal.has(turnId)) continue;
    for (const item of liveItems) {
      if (durable.ids.has(item.id) || liveSeen.has(item.id)) continue;
      liveSeen.add(item.id);
      items.push(item);
    }
  }
  // A pending in-turn plan approval can be durable before the native
  // ExitPlanMode line is mirrored; keep the card after the live tool call.
  const anchored = anchorPlanApprovalCards(items);
  const combined = anchored === items ? items : [...anchored];
  storeCombinedItems(durable.items, state.liveByTurn, state.terminalTurns, combined);
  return state.items === combined ? state : ({ ...state, items: combined } as S);
}

function appendRows<Status extends string, S extends SessionProjectionState<Status>>(
  state: S,
  rows: readonly TranscriptRow[],
  lastSeq: number,
): S {
  if (rows.length === 0) return state;
  const durableRows = [...state.durableRows, ...rows];
  const previous = durableEntry(state);
  if (!previous.consumed) {
    previous.consumed = true;
    for (const row of rows) previous.builder.applyDurable(row);
    storeEntry(durableRows, state.optimisticUsers, {
      builder: previous.builder,
      projection: createProjection(previous.builder),
      consumed: false,
    });
  }
  const seen = new Set(state.terminalTurns);
  const additions: string[] = [];
  for (const row of rows) {
    const terminal = terminalTurnOf(row);
    if (terminal !== undefined && !seen.has(terminal)) {
      seen.add(terminal);
      additions.push(terminal);
    }
  }
  return projectState({
    ...state,
    durableRows,
    lastSeq,
    terminalTurns:
      additions.length === 0 ? state.terminalTurns : [...state.terminalTurns, ...additions],
  } as S);
}

interface ProjectionFields<Status extends string> {
  status: Status;
  permission: PermissionCard | null;
  planApproval: PlanApprovalCard | null;
  activeTurnId: string | null;
  activeTurnStartedAt: number | null;
  streamingId: string | null;
  contextUsage: ContextWindowUsage | null;
  liveUsage: LiveTurnUsage | null;
}

function payloadRecord(row: TranscriptRow): Record<string, unknown> {
  return (
    typeof row.payload === 'object' && row.payload !== null ? row.payload : {}
  ) as Record<string, unknown>;
}

/**
 * Fold a daemon row into the projection's lifecycle fields. Shared by live
 * application and hydration replay so a cached transcript rebuilds the same
 * pending/permission state it had when the session was open.
 */
function applyRowFields<Status extends string>(
  fields: ProjectionFields<Status>,
  row: TranscriptRow,
  statusFromPayload: DurableEventOptions<Status>['statusFromPayload'],
): ProjectionFields<Status> {
  if (row.rowKind === 'line') return fields;
  const payload = payloadRecord(row);
  if (row.type === 'session.status.changed') {
    return { ...fields, status: statusFromPayload(payload, fields.status) };
  }
  if (row.type === 'turn.started') {
    return {
      ...fields,
      status: 'running' as Status,
      activeTurnId: String(payload.turnId ?? row.turnId ?? ''),
      activeTurnStartedAt:
        row.createdAt !== undefined && row.createdAt > 0 ? row.createdAt : null,
      streamingId: null,
      liveUsage: null,
    };
  }
  if (row.type === 'turn.completed' || row.type === 'turn.failed' || row.type === 'turn.canceled') {
    const contextUsage = contextUsageOf(payload.contextUsage);
    return {
      ...fields,
      status: 'completed' as Status,
      streamingId: null,
      activeTurnId: null,
      activeTurnStartedAt: null,
      liveUsage: null,
      ...(contextUsage === null ? {} : { contextUsage }),
    };
  }
  if (row.type === 'session.agent.changed' || row.type === 'session.model.changed') {
    return { ...fields, contextUsage: null };
  }
  if (row.type === 'permission.requested') {
    return {
      ...fields,
      status: 'pending' as Status,
      permission: {
        permissionId: String(payload.permissionId ?? ''),
        detail: String(payload.detail ?? payload.kind ?? 'permission'),
      },
    };
  }
  if (row.type === 'permission.resolved') {
    const permissionId = String(payload.permissionId ?? '');
    if (
      permissionId.length === 0 ||
      fields.permission === null ||
      fields.permission.permissionId !== permissionId
    ) {
      return fields;
    }
    return { ...fields, permission: null };
  }
  if (row.type === 'plan.approval.requested') {
    return { ...fields, planApproval: planApprovalCardOf(payload) };
  }
  if (row.type === 'plan.approval.resolved') {
    const approvalId = String(payload.approvalId ?? '');
    if (
      approvalId.length === 0 ||
      fields.planApproval === null ||
      fields.planApproval.approvalId !== approvalId ||
      fields.planApproval.status !== 'pending'
    ) {
      return fields;
    }
    const status = planApprovalStatusOf(payload.status);
    return {
      ...fields,
      planApproval: {
        ...fields.planApproval,
        status,
        ...(typeof payload.optionId === 'string' && payload.optionId.length > 0
          ? { selectedOptionId: payload.optionId }
          : {}),
        ...(typeof payload.feedback === 'string' ? { feedback: payload.feedback } : {}),
        ...(typeof payload.mode === 'string' && payload.mode.length > 0
          ? { mode: payload.mode }
          : {}),
        ...(typeof payload.error === 'string' && payload.error.length > 0
          ? { error: payload.error }
          : {}),
        ...(typeof payload.turnId === 'string' && payload.turnId.length > 0
          ? { turnId: payload.turnId }
          : {}),
      },
    };
  }
  return fields;
}

function projectionFields<Status extends string, S extends SessionProjectionState<Status>>(
  state: S,
): ProjectionFields<Status> {
  return {
    status: state.status,
    permission: state.permission,
    planApproval: state.planApproval,
    activeTurnId: state.activeTurnId,
    activeTurnStartedAt: state.activeTurnStartedAt,
    streamingId: state.streamingId,
    contextUsage: state.contextUsage,
    liveUsage: state.liveUsage,
  };
}

export function hydrateFromEvents<Status extends string, S extends SessionProjectionState<Status>>(
  state: S,
  rows: readonly TranscriptRow[],
  lastSeq: number,
  options: DurableEventOptions<Status>,
): S {
  const terminalTurns: string[] = [];
  const terminalSeen = new Set<string>();
  let fields = projectionFields(state);
  for (const row of rows) {
    const terminal = terminalTurnOf(row);
    if (terminal !== undefined && !terminalSeen.has(terminal)) {
      terminalSeen.add(terminal);
      terminalTurns.push(terminal);
    }
    fields = applyRowFields(fields, row, options.statusFromPayload);
  }
  return projectState({
    ...state,
    ...fields,
    durableRows: [...rows],
    liveByTurn: {},
    terminalTurns,
    lastSeq: Math.max(state.lastSeq, lastSeq),
  } as S);
}

export interface HydrateAsyncOptions {
  /** Rows applied between event-loop yields. Defaults to 2000. */
  chunkSize?: number;
  /** Injection point for tests; defaults to a `setTimeout(0)` macrotask. */
  yieldTo?: () => Promise<void>;
  signal?: AbortSignal;
}

function hydrateAbortError(): Error {
  const error = new Error('transcript hydration aborted');
  error.name = 'AbortError';
  return error;
}

/**
 * Chunked hydration for large histories. The visible result is identical to
 * `hydrateFromEvents`, but the projection advances in chunks and yields to the
 * host event loop so opening a huge session does not freeze the UI. Callers
 * commit the returned state once at the end.
 */
export async function hydrateFromEventsAsync<
  Status extends string,
  S extends SessionProjectionState<Status>,
>(
  state: S,
  rows: readonly TranscriptRow[],
  lastSeq: number,
  options: DurableEventOptions<Status>,
  asyncOptions: HydrateAsyncOptions = {},
): Promise<S> {
  const chunkSize = Math.max(1, Math.floor(asyncOptions.chunkSize ?? 2000));
  const yieldTo =
    asyncOptions.yieldTo ??
    (() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
  const builder = new TranscriptBuilder();
  const terminalTurns: string[] = [];
  const terminalSeen = new Set<string>();
  let fields = projectionFields(state);
  for (let start = 0; start < rows.length; start += chunkSize) {
    const end = Math.min(rows.length, start + chunkSize);
    for (let index = start; index < end; index += 1) {
      const row = rows[index];
      if (row === undefined) continue;
      builder.applyDurable(row);
      const terminal = terminalTurnOf(row);
      if (terminal !== undefined && !terminalSeen.has(terminal)) {
        terminalSeen.add(terminal);
        terminalTurns.push(terminal);
      }
      fields = applyRowFields(fields, row, options.statusFromPayload);
    }
    if (end < rows.length) {
      if (asyncOptions.signal?.aborted === true) throw hydrateAbortError();
      await yieldTo();
    }
  }
  for (const user of state.optimisticUsers) {
    if (user.clientTurnId !== undefined) {
      builder.addOptimisticUser(user.clientTurnId, user.text, user.id, user.attachments);
    }
  }
  const durableRows = [...rows];
  storeEntry(durableRows, state.optimisticUsers, {
    builder,
    projection: createProjection(builder),
    consumed: false,
  });
  return projectState({
    ...state,
    ...fields,
    durableRows,
    liveByTurn: {},
    terminalTurns,
    lastSeq: Math.max(state.lastSeq, lastSeq),
  } as S);
}

function olderDurableRows(
  durableRows: readonly TranscriptRow[],
  rows: readonly TranscriptRow[],
): TranscriptRow[] {
  const firstLoaded = durableRows[0]?.seq;
  if (firstLoaded === undefined) return [];
  const bySeq = new Map<number, TranscriptRow>();
  for (const row of rows) {
    const seq = row.seq;
    if (seq === undefined || seq >= firstLoaded) continue;
    bySeq.set(seq, row);
  }
  if (bySeq.size === 0) return [];
  return [...bySeq.values()].sort((left, right) => (left.seq ?? 0) - (right.seq ?? 0));
}

function mergedTerminalTurns(
  rows: readonly TranscriptRow[],
  existing: readonly string[],
): string[] {
  const seen = new Set(existing);
  const turns = [...existing];
  for (const row of rows) {
    const terminal = terminalTurnOf(row);
    if (terminal !== undefined && !seen.has(terminal)) {
      seen.add(terminal);
      turns.push(terminal);
    }
  }
  return turns;
}

function prependedState<Status extends string, S extends SessionProjectionState<Status>>(
  state: S,
  older: readonly TranscriptRow[],
  combined: readonly TranscriptRow[],
  builder: TranscriptBuilder,
): S {
  storeEntry(combined, state.optimisticUsers, {
    builder,
    projection: createProjection(builder),
    consumed: false,
  });
  return projectState({
    ...state,
    durableRows: combined,
    terminalTurns: mergedTerminalTurns(older, state.terminalTurns),
    lastSeq: Math.max(state.lastSeq, combined.at(-1)?.seq ?? 0),
  } as S);
}

function applyCombinedRows(
  builder: TranscriptBuilder,
  combined: readonly TranscriptRow[],
  optimisticUsers: readonly UserTranscriptItem[],
): void {
  for (const row of combined) builder.applyDurable(row);
  for (const user of optimisticUsers) {
    if (user.clientTurnId !== undefined) {
      builder.addOptimisticUser(user.clientTurnId, user.text, user.id, user.attachments);
    }
  }
}

/**
 * Prepend durable rows older than the currently loaded window and rebuild the
 * projection. Lifecycle fields (status, permission, active turn, context
 * usage) are taken from `state`: older rows cannot invalidate the current
 * state, and a running turn's live values must not be rolled back.
 */
export function prependDurableEvents<
  Status extends string,
  S extends SessionProjectionState<Status>,
>(state: S, rows: readonly TranscriptRow[]): S {
  const older = olderDurableRows(state.durableRows, rows);
  if (older.length === 0) return state;
  const combined = [...older, ...state.durableRows];
  const builder = new TranscriptBuilder();
  applyCombinedRows(builder, combined, state.optimisticUsers);
  return prependedState(state, older, combined, builder);
}

/** Chunked variant of `prependDurableEvents` for large scroll-back pages. */
export async function prependDurableEventsAsync<
  Status extends string,
  S extends SessionProjectionState<Status>,
>(
  state: S,
  rows: readonly TranscriptRow[],
  asyncOptions: HydrateAsyncOptions = {},
): Promise<S> {
  const older = olderDurableRows(state.durableRows, rows);
  if (older.length === 0) return state;
  const combined = [...older, ...state.durableRows];
  const chunkSize = Math.max(1, Math.floor(asyncOptions.chunkSize ?? 2000));
  const yieldTo =
    asyncOptions.yieldTo ??
    (() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
  const builder = new TranscriptBuilder();
  for (let start = 0; start < combined.length; start += chunkSize) {
    const end = Math.min(combined.length, start + chunkSize);
    for (let index = start; index < end; index += 1) {
      const row = combined[index];
      if (row !== undefined) builder.applyDurable(row);
    }
    if (end < combined.length) {
      if (asyncOptions.signal?.aborted === true) throw hydrateAbortError();
      await yieldTo();
    }
  }
  for (const user of state.optimisticUsers) {
    if (user.clientTurnId !== undefined) {
      builder.addOptimisticUser(user.clientTurnId, user.text, user.id, user.attachments);
    }
  }
  return prependedState(state, older, combined, builder);
}

export function applyDurableEvent<Status extends string, S extends SessionProjectionState<Status>>(
  state: S,
  row: TranscriptRow,
  options: DurableEventOptions<Status>,
): S {
  return applyDurableEvents(state, [row], options);
}

export function applyDurableEvents<Status extends string, S extends SessionProjectionState<Status>>(
  state: S,
  rows: readonly TranscriptRow[],
  options: DurableEventOptions<Status>,
): S {
  if (rows.length === 0) return state;
  const accepted: TranscriptRow[] = [];
  let lastSeq = state.lastSeq;
  let hasTerminal = false;
  for (const row of rows) {
    const seq = row.seq;
    if (seq === undefined || seq <= lastSeq) continue;
    lastSeq = Math.max(lastSeq, seq);
    accepted.push(row);
    if (terminalTurnOf(row) !== undefined) hasTerminal = true;
  }
  if (accepted.length === 0) return state;
  let fields = projectionFields(state);
  for (const row of accepted) {
    fields = applyRowFields(fields, row, options.statusFromPayload);
  }
  const base = appendRows(state, accepted, lastSeq);
  return {
    ...base,
    ...fields,
    ...(hasTerminal ? { notice: null } : {}),
  } as S;
}

function itemArray(value: unknown): TranscriptItem[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (entry): entry is TranscriptItem =>
      typeof entry === 'object' &&
      entry !== null &&
      typeof (entry as { type?: unknown }).type === 'string',
  );
}

function upsertItem(items: TranscriptItem[], item: TranscriptItem): TranscriptItem[] {
  const index = items.findIndex((entry) => entry.id === item.id);
  if (index < 0) return [...items, item];
  const next = [...items];
  const existing = next[index];
  if (existing === undefined) return [...items, item];
  next[index] = mergeTranscriptItem(existing, item);
  return next;
}

function normalizeItem(item: TranscriptItem, turnId: string): TranscriptItem {
  return { ...item, turnId: item.turnId ?? turnId } as TranscriptItem;
}

function finiteTokenCount(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? value
    : undefined;
}

function liveUsageOf(value: unknown, turnId: string): LiveTurnUsage | null {
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  const inputTokens = finiteTokenCount(record.inputTokens);
  const cachedInputTokens = finiteTokenCount(record.cachedInputTokens);
  const outputTokens = finiteTokenCount(record.outputTokens);
  const requestCount = finiteTokenCount(record.requestCount);
  if (
    inputTokens === undefined &&
    cachedInputTokens === undefined &&
    outputTokens === undefined &&
    requestCount === undefined
  ) {
    return null;
  }
  return {
    turnId,
    ...(inputTokens === undefined ? {} : { inputTokens }),
    ...(cachedInputTokens === undefined ? {} : { cachedInputTokens }),
    ...(outputTokens === undefined ? {} : { outputTokens }),
    ...(requestCount === undefined ? {} : { requestCount }),
  };
}

function applyLiveEventState<Status extends string, S extends SessionProjectionState<Status>>(
  state: S,
  event: LiveEventLike,
  options: LiveEventOptions<Status>,
): S {
  const payload = payloadOf(event.payloadJson);
  const turnId = String(payload.turnId ?? event.turnId ?? state.activeTurnId ?? '');
  if (turnId.length === 0 || terminalSetOf(state.terminalTurns).has(turnId)) return state;
  if (event.type === 'turn.usage') {
    const contextUsage = contextUsageOf(payload.contextUsage);
    const usage = liveUsageOf(payload.usage, turnId);
    if (contextUsage === null && usage === null) return state;
    return {
      ...state,
      ...(contextUsage === null ? {} : { contextUsage }),
      ...(usage === null ? {} : { liveUsage: usage }),
    } as S;
  }
  if (event.type === 'turn.snapshot') {
    const snapshotItems = itemArray(payload.items).map((item) => normalizeItem(item, turnId));
    let items = state.liveByTurn[turnId] ?? [];
    for (const item of snapshotItems) items = upsertItem(items, item);
    const agentMessage = [...items].reverse().find((item) => item.type === 'agentMessage');
    return {
      ...state,
      status: options.liveStatus(state),
      liveByTurn: { ...state.liveByTurn, [turnId]: items },
      activeTurnId: turnId,
      streamingId:
        agentMessage !== undefined && agentMessage.status === 'inProgress'
          ? agentMessage.id
          : null,
    } as S;
  }
  if (event.type === 'turn.delta') {
    const text = typeof payload.text === 'string' ? payload.text : '';
    if (text.length === 0) return state;
    const itemId =
      typeof payload.itemId === 'string'
        ? payload.itemId
        : (state.streamingId ?? `assistant-${turnId}`);
    const items = state.liveByTurn[turnId] ?? [];
    const existing = items.find(
      (item): item is Extract<TranscriptItem, { type: 'agentMessage' }> =>
        item.type === 'agentMessage' && item.id === itemId,
    );
    const nextItems =
      existing !== undefined
        ? items.map((item) =>
            item.id === itemId && item.type === 'agentMessage'
              ? { ...item, text: item.text + text, status: 'inProgress' as const }
              : item,
          )
        : [
            ...items,
            {
              type: 'agentMessage',
              id: itemId,
              turnId,
              text,
              status: 'inProgress',
              ...(typeof payload.provider === 'string' ? { provider: payload.provider } : {}),
            } satisfies TranscriptItem,
          ];
    return {
      ...state,
      status: options.liveStatus(state),
      liveByTurn: { ...state.liveByTurn, [turnId]: nextItems },
      activeTurnId: turnId,
      streamingId: itemId,
    } as S;
  }
  if (event.type === 'turn.item.started' || event.type === 'turn.item.completed') {
    const raw = payload.item;
    if (
      typeof raw !== 'object' ||
      raw === null ||
      typeof (raw as { type?: unknown }).type !== 'string'
    ) {
      return state;
    }
    const item = normalizeItem(raw as TranscriptItem, turnId);
    return {
      ...state,
      liveByTurn: {
        ...state.liveByTurn,
        [turnId]: upsertItem(state.liveByTurn[turnId] ?? [], item),
      },
      streamingId: null,
      activeTurnId: turnId,
    } as S;
  }
  return state;
}

export function applyLiveEvents<Status extends string, S extends SessionProjectionState<Status>>(
  state: S,
  events: readonly LiveEventLike[],
  options: LiveEventOptions<Status>,
): S {
  let next = state;
  let changed = false;
  for (const event of events) {
    const applied = applyLiveEventState(next, event, options);
    if (applied !== next) {
      next = applied;
      changed = true;
    }
  }
  return changed ? projectState(next) : state;
}

export function applyLiveEvent<Status extends string, S extends SessionProjectionState<Status>>(
  state: S,
  event: LiveEventLike,
  options: LiveEventOptions<Status>,
): S {
  return applyLiveEvents(state, [event], options);
}
