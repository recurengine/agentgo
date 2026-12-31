import {
  fillTemplate,
  formatDuration,
  formatTokenCount,
  summaryText,
  toolCallPreviewView,
  type ToolCallPreviewView,
  type ToolFormatLabels,
  type TurnSummary,
} from './format.js';
import { itemStatusLabel, type TranscriptStatusLabels } from './summary.js';
import type { ReasoningItem, ToolCallItem, TranscriptItem } from './types.js';

/** Phase of a running turn, derived from the latest non-user transcript item. */
export type RunningPhase = 'thinking' | 'responding' | 'tool' | 'working';

export interface RunningStatus {
  phase: RunningPhase;
  /** Derived from the latest completed reasoning item in the active turn. */
  thoughtDuration?: number;
}

export interface RunningStatusTiming {
  elapsed?: number;
  outputTokens?: number;
}

export interface RunningStatusMetaLabels {
  runningStatusOutputTokens: string;
  runningStatusThoughtFor: string;
}

export interface ToolActivityLabels {
  toolActivityRead: string;
  toolActivityWrite: string;
  toolActivityEdit: string;
  toolActivityCommand: string;
  toolActivitySearch: string;
  toolActivityTask: string;
  toolActivityMcp: string;
  toolActivityTool: string;
  toolActivityTodo: string;
}

function isCompletedReasoning(
  item: Extract<TranscriptItem, { type: 'reasoning' }>,
): boolean {
  return item.status === 'completed' || (item.status === undefined && item.completedAt !== undefined);
}

function isRunningReasoning(
  item: Extract<TranscriptItem, { type: 'reasoning' }>,
): boolean {
  return item.status === 'inProgress' || (item.status === undefined && item.completedAt === undefined);
}

function thoughtDuration(item: ReasoningItem | undefined): number | undefined {
  if (item === undefined) return undefined;
  const started = item.startedAt;
  const completed = item.completedAt;
  if (
    typeof started !== 'number' ||
    !Number.isFinite(started) ||
    started < 0 ||
    typeof completed !== 'number' ||
    !Number.isFinite(completed) ||
    completed < 0
  ) {
    return undefined;
  }
  const duration = completed - started;
  return duration > 0 ? duration : undefined;
}

/**
 * Derive the running turn's rhythm from transcript items. Only the latest
 * non-user item decides the phase: closed streamed messages keep their
 * `inProgress` status in live snapshots, so scanning further back would report
 * stale text after a tool has already taken over.
 */
export function currentRunningStatus(
  items: readonly TranscriptItem[],
  activeTurnId: string | null,
  streamingId: string | null,
): RunningStatus {
  if (activeTurnId === null || activeTurnId.length === 0) return { phase: 'working' };
  let latest: TranscriptItem | undefined;
  let latestCompletedReasoning: ReasoningItem | undefined;
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index];
    if (item === undefined || item.turnId !== activeTurnId) continue;
    if (latestCompletedReasoning === undefined && item.type === 'reasoning' && isCompletedReasoning(item)) {
      latestCompletedReasoning = item;
    }
    if (latest !== undefined) continue;
    if (
      item.type === 'user' ||
      item.type === 'agentSwitch' ||
      item.type === 'turnStatus' ||
      item.type === 'planApproval'
    ) {
      continue;
    }
    latest = item;
  }
  const duration = thoughtDuration(latestCompletedReasoning);
  const withDuration = (phase: RunningPhase): RunningStatus => ({
    phase,
    ...(duration === undefined ? {} : { thoughtDuration: duration }),
  });
  if (latest === undefined) return withDuration('thinking');
  if (latest.type === 'toolCall') {
    return withDuration(
      toolCallPreviewView(latest).status === 'inProgress' ? 'tool' : 'thinking',
    );
  }
  if (latest.type === 'agentMessage') {
    return withDuration(latest.id === streamingId ? 'responding' : 'thinking');
  }
  if (latest.type === 'reasoning') {
    return withDuration(isRunningReasoning(latest) ? 'thinking' : 'working');
  }
  if (latest.type === 'raw') return withDuration('working');
  return withDuration('thinking');
}

/**
 * Metadata suffix for the running status line: whole-second elapsed time, the
 * output tokens generated so far, and the completed thought duration. Missing
 * or zero values are omitted rather than rendered as zero. The thought tag is
 * hidden while thinking and while assistant text streams.
 */
export function runningStatusMeta(
  status: RunningStatus,
  timing: RunningStatusTiming,
  labels: RunningStatusMetaLabels,
): string | undefined {
  const parts: string[] = [];
  if (
    timing.elapsed !== undefined &&
    Number.isFinite(timing.elapsed) &&
    timing.elapsed >= 0
  ) {
    const formatted = formatDuration(Math.floor(timing.elapsed / 1000) * 1000);
    if (formatted.length > 0) parts.push(formatted);
  }
  if (
    timing.outputTokens !== undefined &&
    Number.isFinite(timing.outputTokens) &&
    timing.outputTokens > 0
  ) {
    parts.push(
      fillTemplate(labels.runningStatusOutputTokens, {
        tokens: formatTokenCount(timing.outputTokens),
      }),
    );
  }
  if (
    status.phase !== 'thinking' &&
    status.phase !== 'responding' &&
    status.thoughtDuration !== undefined &&
    Number.isFinite(status.thoughtDuration) &&
    status.thoughtDuration > 0
  ) {
    const duration = formatDuration(Math.floor(status.thoughtDuration / 1000) * 1000);
    if (duration.length > 0) {
      parts.push(fillTemplate(labels.runningStatusThoughtFor, { duration }));
    }
  }
  return parts.length === 0 ? undefined : parts.join(' · ');
}

/**
 * Title for a running tool activity block. Commands prefer the model-provided
 * description so the activity reads as an action, falling back to a localized
 * action phrase; the command itself renders on the preview line.
 */
export function toolActivityTitle(
  preview: ToolCallPreviewView,
  labels: ToolActivityLabels,
): string {
  if (preview.displayKind === 'command') {
    return preview.description ?? labels.toolActivityCommand;
  }
  const toolFallback = fillTemplate(labels.toolActivityTool, { name: preview.name });
  const detail = preview.detail;
  switch (preview.displayKind) {
    case 'read':
      return detail === undefined ? labels.toolActivityRead : `${labels.toolActivityRead} ${detail}`;
    case 'write':
      return detail === undefined ? labels.toolActivityWrite : `${labels.toolActivityWrite} ${detail}`;
    case 'edit':
      return detail === undefined ? labels.toolActivityEdit : `${labels.toolActivityEdit} ${detail}`;
    case 'search':
      return detail === undefined ? labels.toolActivitySearch : `${labels.toolActivitySearch} ${detail}`;
    case 'task':
      return detail === undefined ? labels.toolActivityTask : `${labels.toolActivityTask} ${detail}`;
    case 'mcp':
      return fillTemplate(labels.toolActivityMcp, { name: preview.name });
    case 'todo':
      return labels.toolActivityTodo;
    default:
      return detail === undefined ? toolFallback : `${toolFallback} ${detail}`;
  }
}


export interface ToolActivityStateLabels
  extends ToolActivityLabels,
    ToolFormatLabels,
    TranscriptStatusLabels {
  completed: string;
}

/** Running activity and latest settled preview for a group of tool calls. */
export interface ToolActivityState {
  running: boolean;
  /** Action title for the latest running tool (activity block / summary row). */
  runningTitle?: string;
  /** Single-line command preview for the latest running command tool. */
  runningCommand?: string;
  /** Collapsed result preview from the latest settled tool. */
  previewText?: string;
  previewIsError?: boolean;
}

function settledPreviewText(
  preview: ToolCallPreviewView,
  labels: ToolActivityStateLabels,
): string | undefined {
  return (
    summaryText(preview.summary, labels) ??
    preview.previewLines[0]?.text ??
    itemStatusLabel(preview.status, labels) ??
    (preview.status === 'completed' ? labels.completed : undefined)
  );
}

/**
 * Derive the persistent summary row state for a group: the latest running tool
 * supplies its action title/command preview, while the latest settled tool
 * supplies a result preview that stays visible after completion.
 */
export function toolActivityState(
  items: readonly ToolCallItem[],
  turnStatus: TurnSummary['status'] | undefined,
  labels: ToolActivityStateLabels,
): ToolActivityState {
  let runningItem: ToolCallItem | undefined;
  let settledItem: ToolCallItem | undefined;
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index];
    if (item === undefined) continue;
    const preview = toolCallPreviewView(item, turnStatus);
    if (preview.status === 'inProgress') {
      if (runningItem === undefined) runningItem = item;
    } else if (settledItem === undefined) {
      settledItem = item;
    }
    if (runningItem !== undefined && settledItem !== undefined) break;
  }
  let runningTitle: string | undefined;
  let runningCommand: string | undefined;
  if (runningItem !== undefined) {
    const preview = toolCallPreviewView(runningItem, turnStatus);
    runningTitle = toolActivityTitle(preview, labels);
    if (preview.displayKind === 'command' && preview.command !== undefined) {
      runningCommand = preview.command;
    }
  }
  let previewText: string | undefined;
  let previewIsError = false;
  if (settledItem !== undefined) {
    const preview = toolCallPreviewView(settledItem, turnStatus);
    previewText = settledPreviewText(preview, labels);
    previewIsError = preview.status === 'failed' || preview.isError;
  }
  return {
    running: runningItem !== undefined,
    ...(runningTitle === undefined ? {} : { runningTitle }),
    ...(runningCommand === undefined ? {} : { runningCommand }),
    ...(previewText === undefined ? {} : { previewText }),
    ...(previewIsError ? { previewIsError: true } : {}),
  };
}
