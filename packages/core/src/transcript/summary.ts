import { fillTemplate } from './format.js';
import type { ProcessGroup, ToolCallGroup, TranscriptEntry } from './format.js';
import type { ItemStatus } from './types.js';

/** Labels used by the shared process-group summary. */
export interface ProcessGroupSummaryLabels {
  groupProcess: string;
  groupProcessCommand: string;
  groupProcessSearch: string;
  groupProcessRead: string;
  groupProcessEdit: string;
  groupProcessMcp: string;
  groupProcessThinking: string;
  groupProcessOther: string;
}

/** Compose the human-readable summary for a coalesced process group. */
export function processGroupSummary(
  group: ProcessGroup,
  labels: ProcessGroupSummaryLabels,
): string {
  const parts: string[] = [];
  const counts = group.counts;
  if (counts.command > 0) {
    parts.push(fillTemplate(labels.groupProcessCommand, { n: counts.command }));
  }
  if (counts.search > 0) {
    parts.push(fillTemplate(labels.groupProcessSearch, { n: counts.search }));
  }
  if (counts.read > 0) {
    parts.push(fillTemplate(labels.groupProcessRead, { n: counts.read }));
  }
  if (counts.edit > 0) {
    parts.push(fillTemplate(labels.groupProcessEdit, { n: counts.edit }));
  }
  if (counts.mcp > 0) {
    parts.push(fillTemplate(labels.groupProcessMcp, { n: counts.mcp }));
  }
  if (counts.thinking > 0) {
    parts.push(fillTemplate(labels.groupProcessThinking, { n: counts.thinking }));
  }
  if (counts.other > 0) {
    parts.push(fillTemplate(labels.groupProcessOther, { n: counts.other }));
  }
  const head = fillTemplate(labels.groupProcess, { n: group.items.length });
  return parts.length === 0 ? head : `${head} · ${parts.join(' · ')}`;
}

/** Labels used by the shared tool-group summary. */
export interface ToolGroupSummaryLabels {
  groupMcp: string;
  groupReadSearch: string;
  groupSearchOnly: string;
  groupReadOnly: string;
}

/** Compose the human-readable summary for a coalesced tool-call group. */
export function toolGroupSummary(
  group: ToolCallGroup,
  labels: ToolGroupSummaryLabels,
): string {
  if (group.type === 'mcp') {
    return fillTemplate(labels.groupMcp, {
      server: group.server ?? '',
      n: group.count ?? group.items.length,
    });
  }
  const patterns = group.searchCount ?? 0;
  const files = group.readCount ?? 0;
  if (patterns > 0 && files > 0) {
    return fillTemplate(labels.groupReadSearch, { patterns, files });
  }
  if (patterns > 0) return fillTemplate(labels.groupSearchOnly, { patterns });
  if (files > 0) return fillTemplate(labels.groupReadOnly, { files });
  return fillTemplate(labels.groupReadSearch, { patterns: 0, files: 0 });
}

export interface TranscriptStatusLabels {
  running: string;
  failed: string;
  canceled: string;
}

/** Shared display label for a transcript item status. */
export function itemStatusLabel(
  status: ItemStatus,
  labels: TranscriptStatusLabels,
): string | undefined {
  if (status === 'inProgress') return labels.running;
  if (status === 'failed') return labels.failed;
  if (status === 'canceled') return labels.canceled;
  return undefined;
}

/** True when two item lists contain the same references in the same order. */
export function sameItemReferences<T>(
  prev: readonly T[],
  next: readonly T[],
): boolean {
  if (prev === next) return true;
  if (prev.length !== next.length) return false;
  for (let index = 0; index < prev.length; index += 1) {
    if (prev[index] !== next[index]) return false;
  }
  return true;
}

/** Stable React/virtual-list key for one transcript entry. */
export function transcriptEntryKey(entry: TranscriptEntry): string {
  switch (entry.kind) {
    case 'turnSummary':
      return `summary:${entry.summary.turnId}`;
    case 'toolGroup':
      return `tool:${entry.group.id}`;
    case 'processGroup':
      return `process:${entry.group.id}`;
    default:
      return `item:${entry.item.id}`;
  }
}
