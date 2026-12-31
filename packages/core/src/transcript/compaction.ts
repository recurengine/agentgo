import { record, stringValue } from '../json/index.js';
import { buildDurableTranscript } from './builder.js';
import {
  isTranscriptLine,
  textFromContent,
  type TranscriptLine,
  type TranscriptRow,
} from './lines.js';
import type { TranscriptItem } from './types.js';

/** Durable system-line subtypes that mark an Agent CLI context compaction. */
const COMPACTION_BOUNDARY_SUBTYPES: ReadonlySet<string> = new Set([
  'compact_boundary',
  'context_compaction',
]);

export interface CompactionState {
  /** True when a compaction marker was found and earlier history was dropped. */
  compacted: boolean;
  /** Summary text produced by the CLI compaction, when the provider exposes it. */
  summary?: string;
}

export interface CompactedTranscript extends CompactionState {
  items: TranscriptItem[];
}

interface CompactionCut {
  /** Index of the first row kept from the input range. */
  start: number;
  summary?: string;
}

function mainChainLine(row: TranscriptRow): TranscriptLine | undefined {
  if (row.rowKind !== 'line') return undefined;
  if (row.isSidechain === true) return undefined;
  if (row.subpath !== undefined && row.subpath !== '') return undefined;
  if (!isTranscriptLine(row.payload)) return undefined;
  return row.payload;
}

function compactSummaryText(line: TranscriptLine): string | undefined {
  const text = textFromContent(record(line.message).content).trim();
  return text.length > 0 ? text : undefined;
}

/**
 * Locate the latest compaction marker in a durable row range and extract its
 * summary. Claude writes a `system/compact_boundary` row followed by a
 * `user/isCompactSummary` row carrying the summary; Codex records a
 * `system/context_compaction` row whose optional `summary` field comes from
 * the Codex rollout. Earlier compactions are superseded by the latest one.
 */
export function findCompactionCut(rows: readonly TranscriptRow[]): CompactionCut | undefined {
  let boundaryIndex = -1;
  let boundarySummary: string | undefined;
  let summaryIndex = -1;
  let summary: string | undefined;

  for (let index = 0; index < rows.length; index += 1) {
    const line = mainChainLine(rows[index]!);
    if (line === undefined) continue;
    if (
      line.type === 'system' &&
      typeof line.subtype === 'string' &&
      COMPACTION_BOUNDARY_SUBTYPES.has(line.subtype)
    ) {
      boundaryIndex = index;
      const text = stringValue(line.summary)?.trim() ?? '';
      boundarySummary = text.length > 0 ? text : undefined;
      continue;
    }
    if (line.type === 'user' && line.isCompactSummary === true) {
      const text = compactSummaryText(line);
      if (text !== undefined) {
        summaryIndex = index;
        summary = text;
      }
    }
  }

  if (boundaryIndex >= 0) {
    if (summaryIndex > boundaryIndex) {
      return { start: summaryIndex + 1, ...(summary === undefined ? {} : { summary }) };
    }
    if (boundarySummary !== undefined) return { start: boundaryIndex + 1, summary: boundarySummary };
    // Defensive: tolerate a summary row written immediately before its boundary.
    if (summaryIndex === boundaryIndex - 1 && summary !== undefined) {
      return { start: boundaryIndex + 1, summary };
    }
    return { start: boundaryIndex + 1 };
  }
  if (summaryIndex >= 0) {
    return { start: summaryIndex + 1, ...(summary === undefined ? {} : { summary }) };
  }
  return undefined;
}

/**
 * Project durable rows into context-delivery items, honoring the latest
 * compaction recorded in the range. Without a compaction marker this is
 * identical to `buildDurableTranscript`.
 */
export function buildCompactedTranscript(rows: readonly TranscriptRow[]): CompactedTranscript {
  const cut = findCompactionCut(rows);
  if (cut === undefined) {
    return { items: buildDurableTranscript(rows), compacted: false };
  }
  return {
    items: buildDurableTranscript(rows.slice(cut.start)),
    compacted: true,
    ...(cut.summary === undefined ? {} : { summary: cut.summary }),
  };
}
