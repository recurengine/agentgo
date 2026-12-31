import { fillTemplate } from './format.js';
import type {
  PlanApprovalItem,
  PlanApprovalOptionView,
  PlanApprovalStatus,
  PlanApprovalUsage,
  TranscriptItem,
} from './types.js';

export type {
  PlanApprovalItem,
  PlanApprovalOptionView,
  PlanApprovalStatus,
} from './types.js';

/**
 * Plan approval projection shared by the durable transcript builder and the
 * session state projection. The request is a transcript item so cards keep
 * their chronological position instead of being pinned to the transcript tail.
 */

export interface PlanApprovalCard {
  approvalId: string;
  placement: 'in_turn' | 'post_turn';
  plan: string;
  options: PlanApprovalOptionView[];
  contextUsage: PlanApprovalUsage | null;
  status: PlanApprovalStatus;
  selectedOptionId?: string;
  feedback?: string;
  mode?: string;
  error?: string;
  turnId?: string;
}

export function contextUsageOf(value: unknown): PlanApprovalUsage | null {
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  const usedTokens = record.usedTokens;
  const windowTokens = record.windowTokens;
  if (
    typeof usedTokens !== 'number' ||
    !Number.isFinite(usedTokens) ||
    usedTokens < 0 ||
    typeof windowTokens !== 'number' ||
    !Number.isFinite(windowTokens) ||
    windowTokens <= 0
  ) {
    return null;
  }
  return { usedTokens, windowTokens };
}

const PLAN_APPROVAL_STATUSES = new Set<PlanApprovalStatus>([
  'pending',
  'approved',
  'rejected',
  'feedback',
  'superseded',
  'canceled',
  'error',
]);

export function planApprovalStatusOf(value: unknown): PlanApprovalStatus {
  return typeof value === 'string' && PLAN_APPROVAL_STATUSES.has(value as PlanApprovalStatus)
    ? (value as PlanApprovalStatus)
    : 'error';
}

export function planApprovalOptionsOf(value: unknown): PlanApprovalOptionView[] {
  if (!Array.isArray(value)) return [];
  const options: PlanApprovalOptionView[] = [];
  for (const entry of value) {
    if (typeof entry !== 'object' || entry === null) continue;
    const record = entry as Record<string, unknown>;
    const id = record.id;
    const kind = record.kind;
    if (typeof id !== 'string' || id.length === 0) continue;
    if (kind !== 'approve' && kind !== 'reject' && kind !== 'feedback') continue;
    options.push({
      id,
      kind,
      ...(typeof record.label === 'string' ? { label: record.label } : {}),
      ...(typeof record.targetMode === 'string' ? { targetMode: record.targetMode } : {}),
      ...(record.freshContext === true ? { freshContext: true } : {}),
      ...(record.showContextUsage === true ? { showContextUsage: true } : {}),
    });
  }
  return options;
}

export function planApprovalCardOf(payload: Record<string, unknown>): PlanApprovalCard {
  return {
    approvalId: String(payload.approvalId ?? ''),
    placement: payload.placement === 'in_turn' ? 'in_turn' : 'post_turn',
    plan: typeof payload.plan === 'string' ? payload.plan : '',
    options: planApprovalOptionsOf(payload.options),
    contextUsage: contextUsageOf(payload.contextUsage),
    status: 'pending',
    ...(typeof payload.turnId === 'string' && payload.turnId.length > 0
      ? { turnId: payload.turnId }
      : {}),
  };
}

/** Stable transcript item id for one approval, so request/resolve merge in place. */
export function planApprovalItemId(approvalId: string): string {
  return `plan-approval-${approvalId}`;
}

export function planApprovalItemOf(
  payload: Record<string, unknown>,
  eventTurnId?: string,
): PlanApprovalItem | null {
  const approvalId =
    typeof payload.approvalId === 'string' && payload.approvalId.length > 0
      ? payload.approvalId
      : undefined;
  if (approvalId === undefined) return null;
  const card = planApprovalCardOf(payload);
  const turnId =
    typeof payload.turnId === 'string' && payload.turnId.length > 0
      ? payload.turnId
      : eventTurnId;
  return {
    type: 'planApproval',
    id: planApprovalItemId(approvalId),
    approvalId,
    placement: card.placement,
    plan: card.plan,
    options: card.options,
    contextUsage: card.contextUsage,
    approvalStatus: card.status,
    ...(turnId === undefined ? {} : { turnId }),
  };
}

/** Apply a resolved payload to an existing pending approval item in place. */
export function resolvedPlanApprovalItem(
  item: PlanApprovalItem,
  payload: Record<string, unknown>,
): PlanApprovalItem {
  return {
    ...item,
    approvalStatus: planApprovalStatusOf(payload.status),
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
  };
}

/**
 * Keep every in-turn plan approval card directly after its ExitPlanMode tool
 * call, matched by requestIndex ordinal within the same turn. Works on both
 * durable-only item lists and combined durable+live lists. Returns the input
 * array unchanged when no card needs to move.
 */
export function anchorPlanApprovalCards(
  items: readonly TranscriptItem[],
): readonly TranscriptItem[] {
  let anchored: TranscriptItem[] | null = null;
  for (const card of items) {
    if (
      card.type !== 'planApproval' ||
      card.placement !== 'in_turn' ||
      card.turnId === undefined ||
      card.requestIndex === undefined
    ) {
      continue;
    }
    const current: readonly TranscriptItem[] = anchored ?? items;
    let ordinal = 0;
    let anchorIndex = -1;
    for (let index = 0; index < current.length; index += 1) {
      const candidate = current[index];
      if (
        candidate?.type === 'toolCall' &&
        candidate.turnId === card.turnId &&
        candidate.name === 'ExitPlanMode'
      ) {
        ordinal += 1;
        if (ordinal === card.requestIndex) {
          anchorIndex = index;
          break;
        }
      }
    }
    if (anchorIndex < 0) continue;
    const cardIndex = current.findIndex((item) => item.id === card.id);
    if (cardIndex < 0 || cardIndex > anchorIndex) continue;
    const next: TranscriptItem[] = anchored ?? [...items];
    next.splice(cardIndex, 1);
    // Removing the card before the anchor shifts the anchor left by one, so
    // the original anchorIndex is exactly the slot after the anchor.
    next.splice(anchorIndex, 0, card);
    anchored = next;
  }
  return anchored ?? items;
}

/** Card view model for clients that render a projected approval item. */
export function planApprovalCardFromItem(item: PlanApprovalItem): PlanApprovalCard {
  return {
    approvalId: item.approvalId,
    placement: item.placement,
    plan: item.plan,
    options: item.options,
    contextUsage: item.contextUsage,
    status: item.approvalStatus,
    ...(item.selectedOptionId === undefined
      ? {}
      : { selectedOptionId: item.selectedOptionId }),
    ...(item.feedback === undefined ? {} : { feedback: item.feedback }),
    ...(item.mode === undefined ? {} : { mode: item.mode }),
    ...(item.error === undefined ? {} : { error: item.error }),
    ...(item.turnId === undefined ? {} : { turnId: item.turnId }),
  };
}


/** Labels required to render plan-approval options and status text. */
export interface PlanApprovalLabels {
  planCanceled: string;
  planSuperseded: string;
  planError: string;
  planResolved: string;
  planResolvedWith: string;
  planOptionAuto: string;
  planOptionAcceptEdits: string;
  planOptionManual: string;
  planOptionImplement: string;
  planOptionImplementFresh: string;
  planOptionStay: string;
  planOptionFeedback: string;
}

/** Localized label for a plan-approval option, falling back to its wire label. */
export function planApprovalOptionLabel(
  option: PlanApprovalOptionView,
  labels: PlanApprovalLabels,
): string {
  const known: Record<string, string> = {
    auto: labels.planOptionAuto,
    accept_edits: labels.planOptionAcceptEdits,
    manual: labels.planOptionManual,
    implement: labels.planOptionImplement,
    implement_fresh: labels.planOptionImplementFresh,
    stay: labels.planOptionStay,
    feedback: labels.planOptionFeedback,
  };
  return known[option.id] ?? option.label ?? option.id;
}

/** Status line shown after a plan approval is resolved (null while pending). */
export function planApprovalStatusText(
  approval: PlanApprovalCard,
  labels: PlanApprovalLabels,
): string | null {
  switch (approval.status) {
    case 'pending':
      return null;
    case 'canceled':
      return labels.planCanceled;
    case 'superseded':
      return labels.planSuperseded;
    case 'error':
      return approval.error !== undefined && approval.error.length > 0
        ? `${labels.planError}: ${approval.error}`
        : labels.planError;
    default: {
      const selected =
        approval.selectedOptionId === undefined
          ? undefined
          : approval.options.find((option) => option.id === approval.selectedOptionId);
      return selected === undefined
        ? labels.planResolved
        : fillTemplate(labels.planResolvedWith, {
            option: planApprovalOptionLabel(selected, labels),
          });
    }
  }
}
