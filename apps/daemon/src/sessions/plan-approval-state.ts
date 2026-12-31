import { record as asRecord } from '@agentgo/core/json';
import type { EventEnvelope } from '@agentgo/core/events';
import type {
  PlanApprovalOption,
  PlanApprovalPlacement,
  PlanContextUsage,
} from '@agentgo/provider';

/**
 * Plan approval state is event-sourced: durable requested/resolved events are
 * the only persisted facts. The Daemon keeps an in-memory index for live
 * responses and folds the event log to recover after a restart.
 */

export type PlanApprovalStatus =
  | 'pending'
  | 'approved'
  | 'rejected'
  | 'feedback'
  | 'superseded'
  | 'canceled'
  | 'error';

export interface PlanApprovalRecord {
  id: string;
  sessionId: string;
  turnId: string;
  placement: PlanApprovalPlacement;
  status: PlanApprovalStatus;
  plan: string;
  options: PlanApprovalOption[];
  contextUsage: PlanContextUsage | null;
  selectedOptionId: string | null;
  feedback: string | null;
  targetMode: string | null;
  resultTurnId: string | null;
  error: string | null;
  createdAt: number;
  resolvedAt: number | null;
}

export interface PlanApprovalResolution {
  status: Exclude<PlanApprovalStatus, 'pending'>;
  selectedOptionId?: string;
  feedback?: string;
  targetMode?: string;
  resultTurnId?: string;
  error?: string;
}

const TERMINAL_STATUSES = new Set<PlanApprovalStatus>([
  'approved',
  'rejected',
  'feedback',
  'superseded',
  'canceled',
  'error',
]);

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function planApprovalStatusOf(value: unknown): PlanApprovalStatus {
  return typeof value === 'string' && TERMINAL_STATUSES.has(value as PlanApprovalStatus)
    ? (value as PlanApprovalStatus)
    : 'error';
}

function contextUsageOf(value: unknown): PlanContextUsage | null {
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  const usedTokens = record.usedTokens;
  if (typeof usedTokens !== 'number' || !Number.isFinite(usedTokens) || usedTokens < 0) {
    return null;
  }
  const windowTokens = record.windowTokens;
  if (typeof windowTokens !== 'number' || !Number.isFinite(windowTokens) || windowTokens <= 0) {
    return { usedTokens };
  }
  return { usedTokens, windowTokens };
}

function optionsOf(value: unknown): PlanApprovalOption[] {
  if (!Array.isArray(value)) return [];
  const options: PlanApprovalOption[] = [];
  for (const entry of value) {
    if (typeof entry !== 'object' || entry === null) continue;
    const record = entry as Record<string, unknown>;
    const id = nonEmptyString(record.id);
    const kind = record.kind;
    if (id === undefined) continue;
    if (kind !== 'approve' && kind !== 'reject' && kind !== 'feedback') continue;
    options.push({
      id,
      kind,
      ...(typeof record.label === 'string' ? { label: record.label } : {}),
      ...(nonEmptyString(record.targetMode) === undefined
        ? {}
        : { targetMode: record.targetMode as string }),
      ...(record.freshContext === true ? { freshContext: true } : {}),
      ...(record.showContextUsage === true ? { showContextUsage: true } : {}),
    });
  }
  return options;
}

function requestedRecord(event: EventEnvelope): PlanApprovalRecord | null {
  const payload = asRecord(event.payload);
  const approvalId = nonEmptyString(payload.approvalId);
  if (approvalId === undefined) return null;
  return {
    id: approvalId,
    sessionId: event.sessionId,
    turnId: nonEmptyString(payload.turnId) ?? event.turnId ?? '',
    placement: payload.placement === 'in_turn' ? 'in_turn' : 'post_turn',
    status: 'pending',
    plan: typeof payload.plan === 'string' ? payload.plan : '',
    options: optionsOf(payload.options),
    contextUsage: contextUsageOf(payload.contextUsage),
    selectedOptionId: null,
    feedback: null,
    targetMode: null,
    resultTurnId: null,
    error: null,
    createdAt: event.createdAt,
    resolvedAt: null,
  };
}

function applyResolvedEvent(
  record: PlanApprovalRecord,
  event: EventEnvelope,
): PlanApprovalRecord {
  const payload = asRecord(event.payload);
  const resolvedTurnId = nonEmptyString(payload.turnId);
  // In-turn approvals resolve against the current turn; post-turn approvals
  // only carry a result turn once the implementation turn has started.
  const resultTurnId =
    resolvedTurnId === undefined
      ? null
      : record.placement === 'in_turn'
        ? resolvedTurnId
        : resolvedTurnId === record.turnId
          ? null
          : resolvedTurnId;
  return {
    ...record,
    status: planApprovalStatusOf(payload.status),
    selectedOptionId: nonEmptyString(payload.optionId) ?? null,
    feedback: typeof payload.feedback === 'string' ? payload.feedback : null,
    targetMode: nonEmptyString(payload.mode) ?? null,
    resultTurnId,
    error: nonEmptyString(payload.error) ?? null,
    resolvedAt: event.createdAt,
  };
}

/**
 * Fold durable plan-approval events into records. First requested and first
 * terminal event win so duplicate or replayed rows cannot resurrect a card.
 */
export function foldPlanApprovalEvents(
  events: readonly EventEnvelope[],
): Map<string, PlanApprovalRecord> {
  const records = new Map<string, PlanApprovalRecord>();
  const ordered = [...events].sort((left, right) => left.seq - right.seq);
  for (const event of ordered) {
    if (event.rowKind !== 'daemon') continue;
    if (event.type === 'plan.approval.requested') {
      const record = requestedRecord(event);
      if (record === null || records.has(record.id)) continue;
      records.set(record.id, record);
      continue;
    }
    if (event.type !== 'plan.approval.resolved') continue;
    const approvalId = nonEmptyString(asRecord(event.payload).approvalId);
    if (approvalId === undefined) continue;
    const record = records.get(approvalId);
    if (record === undefined || record.status !== 'pending') continue;
    records.set(approvalId, applyResolvedEvent(record, event));
  }
  return records;
}

export function applyPlanApprovalResolution(
  record: PlanApprovalRecord,
  resolution: PlanApprovalResolution,
  resolvedAt: number,
): PlanApprovalRecord | null {
  if (record.status !== 'pending') return null;
  return {
    ...record,
    status: resolution.status,
    selectedOptionId: resolution.selectedOptionId ?? null,
    feedback: resolution.feedback ?? null,
    targetMode: resolution.targetMode ?? null,
    resultTurnId: resolution.resultTurnId ?? null,
    error: resolution.error ?? null,
    resolvedAt,
  };
}

export function applyPlanApprovalResultTurn(
  record: PlanApprovalRecord,
  resultTurnId: string,
  resolvedAt: number,
): PlanApprovalRecord {
  return { ...record, resultTurnId, resolvedAt };
}

export function applyPlanApprovalError(
  record: PlanApprovalRecord,
  error: string,
  resolvedAt: number,
): PlanApprovalRecord {
  return { ...record, status: 'error', error, resolvedAt };
}
