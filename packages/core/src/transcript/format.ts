import { isRecord, stringValue } from '../json/index.js';
import type {
  ItemStatus,
  RawTranscriptItem,
  ReasoningItem,
  ToolCallItem,
  ToolCallKind,
  TranscriptItem,
} from './types.js';
import type { TranscriptRow } from './lines.js';
import { displayWidth, clipVisualLines } from './clip.js';
import { isTodoToolName, parseTodoList, type TodoListView } from './todo.js';
import { subagentView, type SubagentView } from './subagent.js';

/** Coarse display category for a tool call. */
export type ToolResultKind =
  | 'read'
  | 'write'
  | 'edit'
  | 'command'
  | 'search'
  | 'task'
  | 'mcp'
  | 'todo'
  | 'other';

export interface ToolResultSummary {
  kind: ToolResultKind;
  path?: string;
  lines?: number;
  files?: number;
  additions?: number;
  removals?: number;
  toolUses?: number;
  tokens?: number;
  duration?: number;
  exitCode?: number;
}

/** Tunable display thresholds; clients pass their estimated terminal columns. */
export interface ToolViewOptions {
  columns?: number;
  genericPreviewLines?: number;
  writePreviewLines?: number;
  errorPreviewLines?: number;
  diffWrapColumns?: number;
  diffMaxEstimatedLines?: number;
}

export type PreviewLineKind = 'text' | 'add' | 'del' | 'context' | 'hunk' | 'meta';

export interface PreviewLine {
  kind: PreviewLineKind;
  text: string;
}

export type DiffLineKind = 'add' | 'del' | 'context' | 'hunk' | 'meta';

export interface DiffLine {
  kind: DiffLineKind;
  text: string;
  oldLine?: number;
  newLine?: number;
}

export interface DiffFile {
  path?: string;
  additions: number;
  removals: number;
  lines: DiffLine[];
}

export interface ToolCallView {
  id: string;
  name: string;
  detail?: string;
  kind: ToolCallKind;
  displayKind: ToolResultKind;
  status: ItemStatus;
  isError: boolean;
  exitCode?: number;
  additions?: number;
  removals?: number;
  summary?: ToolResultSummary;
  previewLines: PreviewLine[];
  hiddenLineCount: number;
  hasDetails: boolean;
  fullText?: string;
  diffFiles: DiffFile[];
  inputText: string;
  rawText?: string;
  todo?: TodoListView;
  subagent?: SubagentView;
  diffOversized?: boolean;
  diffEstimatedLines?: number;
  diffHiddenLineCount?: number;
}

/** Labels used to compose human-readable tool summaries. */
export interface ToolFormatLabels {
  readLines: string;
  wroteLines: string;
  updatedFile: string;
  updatedFileNoStats: string;
  searchFiles: string;
  taskDone: string;
  taskDoneTokens: string;
  taskDoneDuration: string;
  taskDoneTokensDuration: string;
}

export interface TurnSummary {
  turnId: string;
  status: 'completed' | 'failed' | 'canceled';
  duration?: number;
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
}

export interface ContextWindowUsage {
  usedTokens: number;
  windowTokens: number;
}

export type ContextUsageLevel = 'normal' | 'warning' | 'danger';

/** Clamp the context percentage to 0–100 for display and thresholds. */
export function contextUsagePercent(usage: ContextWindowUsage): number {
  if (!Number.isFinite(usage.usedTokens) || !Number.isFinite(usage.windowTokens)) return 0;
  if (usage.windowTokens <= 0) return 0;
  return Math.min(100, Math.max(0, Math.round((usage.usedTokens / usage.windowTokens) * 100)));
}

export function contextUsageLevel(percent: number): ContextUsageLevel {
  if (percent >= 85) return 'danger';
  if (percent >= 60) return 'warning';
  return 'normal';
}

export type ToolGroupType = 'readSearch' | 'mcp';

export interface ToolCallGroup {
  type: ToolGroupType;
  id: string;
  turnId?: string;
  items: ToolCallItem[];
  searchCount?: number;
  readCount?: number;
  server?: string;
  count?: number;
}

export type ProcessGroupPart =
  | 'command'
  | 'search'
  | 'read'
  | 'edit'
  | 'mcp'
  | 'thinking'
  | 'other';

export interface ProcessGroupCounts {
  command: number;
  search: number;
  read: number;
  edit: number;
  mcp: number;
  thinking: number;
  other: number;
}

export type ProcessItem = ToolCallItem | ReasoningItem | RawTranscriptItem;

export interface ProcessGroup {
  id: string;
  turnId?: string;
  items: ProcessItem[];
  counts: ProcessGroupCounts;
  failedCount: number;
  runningCount: number;
}

export type TranscriptEntry =
  | { kind: 'item'; item: TranscriptItem }
  | { kind: 'turnSummary'; summary: TurnSummary }
  | { kind: 'toolGroup'; group: ToolCallGroup }
  | { kind: 'processGroup'; group: ProcessGroup };

function numberValue(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function truncate(value: string, max = 80): string {
  const singleLine = value.replace(/\s+/g, ' ').trim();
  return singleLine.length <= max ? singleLine : `${singleLine.slice(0, max - 1)}…`;
}

/** Compact a long path for a tool summary line while keeping the basename. */
export function displayPath(path: string): string {
  const workspace = /\/workspaces\/[^/]+\/(.+)$/.exec(path);
  if (workspace?.[1] !== undefined && workspace[1].length > 0) return workspace[1];
  if (!path.startsWith('/')) return path;
  const parts = path.split('/').filter((part) => part.length > 0);
  if (parts.length <= 3) return path;
  return `…/${parts.slice(-2).join('/')}`;
}

/** Fill `{name}` placeholders without throwing on missing values. */
export function fillTemplate(
  template: string,
  values: Readonly<Record<string, string | number>>,
): string {
  return template.replace(/\{(\w+)\}/g, (_match, key: string) => {
    const value = values[key];
    return value === undefined ? '' : String(value);
  });
}

/** Display name for a tool call; MCP names become `server.tool`. */
export function displayToolName(name: string): string {
  if (!name.startsWith('mcp__')) return name;
  const parts = name.split('__').filter((part) => part.length > 0);
  if (parts.length <= 2) return name;
  return parts.slice(1).join('.');
}

function firstString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === 'string' && value.trim().length > 0) return value;
  }
  return undefined;
}

function commandValue(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    const parts = value.filter((part): part is string => typeof part === 'string');
    return parts.length > 0 ? parts.join(' ') : undefined;
  }
  return undefined;
}

function changePath(value: unknown): string | undefined {
  if (!Array.isArray(value)) return undefined;
  for (const entry of value) {
    if (!isRecord(entry)) continue;
    const path = firstString(entry.path, entry.file_path, entry.filePath);
    if (path !== undefined) return path;
  }
  return undefined;
}

function inputRecord(input: unknown): Record<string, unknown> | undefined {
  return isRecord(input) ? input : undefined;
}

function toolDetail(input: unknown): string | undefined {
  const record = inputRecord(input);
  if (record === undefined) return typeof input === 'string' ? truncate(input) : undefined;
  const command = commandValue(record.command) ?? commandValue(record.cmd);
  if (command !== undefined) return truncate(command, 160);
  const argv = commandValue(record.argv) ?? commandValue(record.args);
  if (argv !== undefined) return truncate(argv, 160);
  const path = firstString(
    record.file_path,
    record.filePath,
    record.path,
    record.filename,
    record.file,
    changePath(record.changes),
  );
  if (path !== undefined) return truncate(displayPath(path));
  const pattern = firstString(record.pattern, record.query);
  if (pattern !== undefined) return truncate(pattern);
  const url = firstString(record.url);
  if (url !== undefined) return truncate(url);
  const description = firstString(record.description, record.prompt, record.title);
  if (description !== undefined) return truncate(description);
  return undefined;
}

function toolCommand(input: unknown): string | undefined {
  const record = inputRecord(input);
  if (record === undefined) return typeof input === 'string' ? truncate(input, 160) : undefined;
  const command =
    commandValue(record.command) ??
    commandValue(record.cmd) ??
    commandValue(record.argv) ??
    commandValue(record.args);
  return command === undefined ? undefined : truncate(command, 160);
}

function toolDescription(input: unknown): string | undefined {
  const record = inputRecord(input);
  if (record === undefined) return undefined;
  const description = firstString(record.description);
  return description === undefined ? undefined : truncate(description, 120);
}

function resultKind(name: string, kind: ToolCallKind): ToolResultKind {
  const lower = name.toLowerCase();
  if (kind === 'mcp' || lower.startsWith('mcp__')) return 'mcp';
  if (isTodoToolName(name)) return 'todo';
  if (kind === 'command' || /bash|shell|exec|terminal/.test(lower)) return 'command';
  if (kind === 'fileChange' || /edit|write|patch|apply/.test(lower)) {
    return lower.includes('write') || lower.includes('create') ? 'write' : 'edit';
  }
  if (/grep|glob|search|find|list/.test(lower)) return 'search';
  if (/read|view|cat|open/.test(lower)) return 'read';
  if (/task|agent|subagent|delegate/.test(lower)) return 'task';
  if (kind === 'webSearch') return 'search';
  return 'other';
}

function displayStatus(
  item: ToolCallItem,
  turnStatus: TurnSummary['status'] | undefined,
): ItemStatus {
  if (item.isError === true) return 'failed';
  if (item.status === 'inProgress') {
    if (item.result !== undefined) return 'completed';
    if (turnStatus === 'failed') return 'failed';
    if (turnStatus === 'canceled') return 'canceled';
  }
  if (item.status !== undefined) return item.status;
  if (item.result !== undefined) return 'completed';
  if (turnStatus === 'failed') return 'failed';
  if (turnStatus === 'canceled') return 'canceled';
  return 'inProgress';
}

const TEXT_KEYS = ['stdout', 'aggregatedOutput', 'aggregated_output', 'output', 'text'] as const;

function blockText(value: unknown, depth: number): string | undefined {
  if (typeof value === 'string') return value;
  if (!isRecord(value)) return undefined;
  if (value.type === 'diff') return undefined;
  if (value.type === 'text') return stringValue(value.text);
  if (value.type === 'image') return '[image]';
  if (value.type === 'content') return extractText(value.content, depth + 1);
  return extractText(value, depth + 1);
}

function joinText(parts: readonly (string | undefined)[]): string | undefined {
  const kept = parts.filter((part): part is string => typeof part === 'string' && part.length > 0);
  return kept.length > 0 ? kept.join('\n') : undefined;
}

function extractText(value: unknown, depth = 0): string | undefined {
  if (depth > 3) return undefined;
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    return joinText(value.map((entry) => blockText(entry, depth)));
  }
  if (!isRecord(value)) return undefined;
  for (const key of TEXT_KEYS) {
    const text = stringValue(value[key]);
    if (text !== undefined && text.length > 0) {
      const stderr = stringValue(value.stderr);
      return stderr !== undefined && stderr.length > 0 ? `${text}\n${stderr}` : text;
    }
  }
  const stderr = stringValue(value.stderr);
  if (stderr !== undefined && stderr.length > 0) return stderr;
  if (value.content !== undefined) {
    const text = extractText(value.content, depth + 1);
    if (text !== undefined) return text;
  }
  if (value.structured !== undefined) {
    const text = extractText(value.structured, depth + 1);
    if (text !== undefined) return text;
  }
  const nested = stringValue(value.result);
  if (nested !== undefined) return nested;
  return undefined;
}

function looksLikeUnifiedDiff(text: string): boolean {
  if (/^@@ -\d/m.test(text)) return true;
  return /^--- /m.test(text) && /^\+\+\+ /m.test(text);
}

function stripPathPrefix(path: string): string {
  const clean = path.split('\t')[0]?.trim() ?? path;
  if (clean.startsWith('a/') || clean.startsWith('b/')) return clean.slice(2);
  return clean;
}

function emptyDiff(path?: string): DiffFile {
  return {
    additions: 0,
    removals: 0,
    lines: [],
    ...(path === undefined ? {} : { path }),
  };
}

function pushLine(file: DiffFile, line: DiffLine): void {
  file.lines.push(line);
  if (line.kind === 'add') file.additions += 1;
  if (line.kind === 'del') file.removals += 1;
}

/** Parse a unified diff string into files with line metadata. */
export function parseUnifiedDiff(text: string, defaultPath?: string): DiffFile[] {
  if (!looksLikeUnifiedDiff(text)) return [];
  const files: DiffFile[] = [];
  const lines = text.split('\n');
  let current: DiffFile | undefined;
  let oldNo = 0;
  let newNo = 0;
  // Remaining hunk lines per side; `---`/`+++` are only file headers before a hunk starts.
  let oldLeft = 0;
  let newLeft = 0;
  let sawPatch = false;

  const flush = (): void => {
    if (current !== undefined && current.lines.length > 0) files.push(current);
    current = undefined;
  };

  for (const raw of lines) {
    if (raw.startsWith('diff --git ')) {
      flush();
      const match = /diff --git a\/(\S+) b\/(\S+)/.exec(raw);
      current = emptyDiff(match?.[2] !== undefined ? stripPathPrefix(match[2]) : defaultPath);
      pushLine(current, { kind: 'meta', text: raw });
      oldLeft = 0;
      newLeft = 0;
      sawPatch = true;
      continue;
    }
    if (raw.startsWith('--- ') && oldLeft === 0 && newLeft === 0) {
      if (current === undefined) current = emptyDiff(defaultPath);
      pushLine(current, { kind: 'meta', text: raw });
      const path = stripPathPrefix(raw.slice(4));
      if (path.length > 0 && path !== '/dev/null') current.path = path;
      sawPatch = true;
      continue;
    }
    if (raw.startsWith('+++ ') && oldLeft === 0 && newLeft === 0) {
      if (current === undefined) current = emptyDiff(defaultPath);
      pushLine(current, { kind: 'meta', text: raw });
      const path = stripPathPrefix(raw.slice(4));
      if (path.length > 0 && path !== '/dev/null') current.path = path;
      sawPatch = true;
      continue;
    }
    if (raw.startsWith('@@')) {
      if (current === undefined) current = emptyDiff(defaultPath);
      const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(raw);
      oldNo = match?.[1] === undefined ? 0 : Number(match[1]);
      newNo = match?.[3] === undefined ? 0 : Number(match[3]);
      oldLeft = match === null ? 0 : match[2] === undefined ? 1 : Number(match[2]);
      newLeft = match === null ? 0 : match[4] === undefined ? 1 : Number(match[4]);
      pushLine(current, {
        kind: 'hunk',
        text: raw,
        ...(oldNo > 0 ? { oldLine: oldNo } : {}),
        ...(newNo > 0 ? { newLine: newNo } : {}),
      });
      sawPatch = true;
      continue;
    }
    if (current === undefined) continue;
    if (raw.startsWith('+')) {
      pushLine(current, {
        kind: 'add',
        text: raw.slice(1),
        ...(newNo > 0 ? { newLine: newNo } : {}),
      });
      newNo += 1;
      newLeft = Math.max(0, newLeft - 1);
      continue;
    }
    if (raw.startsWith('-')) {
      pushLine(current, {
        kind: 'del',
        text: raw.slice(1),
        ...(oldNo > 0 ? { oldLine: oldNo } : {}),
      });
      oldNo += 1;
      oldLeft = Math.max(0, oldLeft - 1);
      continue;
    }
    if (raw.startsWith(' ')) {
      pushLine(current, {
        kind: 'context',
        text: raw.slice(1),
        ...(oldNo > 0 ? { oldLine: oldNo } : {}),
        ...(newNo > 0 ? { newLine: newNo } : {}),
      });
      oldNo += 1;
      newNo += 1;
      oldLeft = Math.max(0, oldLeft - 1);
      newLeft = Math.max(0, newLeft - 1);
      continue;
    }
    if (/^(index |new file mode|deleted file mode|similarity index|rename )/.test(raw)) {
      pushLine(current, { kind: 'meta', text: raw });
    }
  }
  flush();
  return sawPatch ? files : [];
}

/** A unified diff content line without its leading +/-/space marker. */
export interface DiffContentLine {
  kind: 'add' | 'del' | 'context';
  text: string;
}

/** Displayable unified diff content plus its line counts. */
export interface DiffContent {
  lines: DiffContentLine[];
  additions: number;
  removals: number;
}

/**
 * Split a unified diff into displayable content lines (file and hunk headers are
 * dropped) together with its added/removed line counts. Text that is not a
 * unified diff yields no lines and zero counts.
 */
export function diffContent(text: string, defaultPath?: string): DiffContent {
  let additions = 0;
  let removals = 0;
  const lines: DiffContentLine[] = [];
  for (const file of parseUnifiedDiff(text, defaultPath)) {
    additions += file.additions;
    removals += file.removals;
    for (const line of file.lines) {
      if (line.kind === 'add' || line.kind === 'del' || line.kind === 'context') {
        lines.push({ kind: line.kind, text: line.text });
      }
    }
  }
  return { lines, additions, removals };
}

interface StructuredHunk {
  oldStart?: unknown;
  oldLines?: unknown;
  newStart?: unknown;
  newLines?: unknown;
  lines?: unknown;
}

function diffFromStructuredPatch(value: unknown, path?: string): DiffFile[] {
  if (!Array.isArray(value)) return [];
  const file = emptyDiff(path);
  for (const entry of value) {
    if (!isRecord(entry)) continue;
    const hunk = entry as StructuredHunk;
    const oldStart = numberValue(hunk.oldStart) ?? 1;
    const oldLines = numberValue(hunk.oldLines) ?? 0;
    const newStart = numberValue(hunk.newStart) ?? 1;
    const newLines = numberValue(hunk.newLines) ?? 0;
    pushLine(file, {
      kind: 'hunk',
      text: `@@ -${oldStart},${oldLines} +${newStart},${newLines} @@`,
      oldLine: oldStart,
      newLine: newStart,
    });
    const rawLines = Array.isArray(hunk.lines)
      ? hunk.lines
      : typeof hunk.lines === 'string'
        ? hunk.lines.split('\n')
        : [];
    let oldNo = oldStart;
    let newNo = newStart;
    for (const raw of rawLines) {
      if (typeof raw !== 'string') continue;
      const marker = raw[0];
      const text = raw.slice(1);
      if (marker === '+') {
        pushLine(file, { kind: 'add', text, newLine: newNo });
        newNo += 1;
      } else if (marker === '-') {
        pushLine(file, { kind: 'del', text, oldLine: oldNo });
        oldNo += 1;
      } else {
        pushLine(file, { kind: 'context', text, oldLine: oldNo, newLine: newNo });
        oldNo += 1;
        newNo += 1;
      }
    }
  }
  return file.lines.length > 0 ? [file] : [];
}

function diffFromOldNew(path: string | undefined, oldText: string, newText: string): DiffFile {
  const file = emptyDiff(path);
  const prefix = path === undefined ? '' : `a/${path}`;
  if (path !== undefined) {
    pushLine(file, { kind: 'meta', text: `--- ${prefix}` });
    pushLine(file, { kind: 'meta', text: `+++ b/${path}` });
  }
  const oldLines = oldText.split('\n');
  const newLines = newText.split('\n');
  pushLine(file, {
    kind: 'hunk',
    text: `@@ -1,${oldLines.length} +1,${newLines.length} @@`,
  });
  for (const [index, line] of oldLines.entries()) {
    pushLine(file, { kind: 'del', text: line, oldLine: index + 1 });
  }
  for (const [index, line] of newLines.entries()) {
    pushLine(file, { kind: 'add', text: line, newLine: index + 1 });
  }
  return file;
}

function sourcePath(
  source: Record<string, unknown> | undefined,
  input: Record<string, unknown> | undefined,
): string | undefined {
  return firstString(
    source?.file_path,
    source?.filePath,
    source?.path,
    source?.filename,
    input?.file_path,
    input?.filePath,
    input?.path,
    input?.filename,
    changePath(input?.changes),
  );
}

interface DiffCandidate {
  path?: string;
  patch?: string;
  oldText?: string;
  newText?: string;
}

function collectDiffCandidates(item: ToolCallItem): DiffCandidate[] {
  const candidates: DiffCandidate[] = [];
  const result = isRecord(item.result) ? item.result : undefined;
  const structured = result !== undefined && isRecord(result.structured) ? result.structured : undefined;
  const contentRecord = result !== undefined && isRecord(result.content) ? result.content : undefined;
  const input = isRecord(item.input) ? item.input : undefined;
  const sources = [structured, result, contentRecord, input];
  for (const source of sources) {
    if (source === undefined) continue;
    const path = sourcePath(source, input);
    const patch = firstString(source.patch, source.diff);
    if (patch !== undefined) candidates.push({ patch, ...(path === undefined ? {} : { path }) });
    const oldText = firstString(source.oldText, source.oldString, source.old_string);
    const newText = firstString(source.newText, source.newString, source.new_string);
    if (oldText !== undefined && newText !== undefined) {
      candidates.push({ oldText, newText, ...(path === undefined ? {} : { path }) });
    }
    const changes = source.changes;
    if (Array.isArray(changes)) {
      for (const change of changes) {
        if (!isRecord(change)) continue;
        const changePathValue = firstString(change.path, change.file_path, change.filePath);
        const changePatch = firstString(change.patch, change.diff);
        const changeOld = firstString(change.oldText, change.oldString, change.old_string);
        const changeNew = firstString(change.newText, change.newString, change.new_string);
        if (changePatch !== undefined) {
          candidates.push({
            patch: changePatch,
            ...(changePathValue === undefined ? {} : { path: changePathValue }),
          });
        } else if (changeOld !== undefined && changeNew !== undefined) {
          candidates.push({
            oldText: changeOld,
            newText: changeNew,
            ...(changePathValue === undefined ? {} : { path: changePathValue }),
          });
        }
      }
    }
  }
  const content = result?.content;
  if (Array.isArray(content)) {
    for (const block of content) {
      if (!isRecord(block) || block.type !== 'diff') continue;
      const blockPath = firstString(block.path);
      const oldText = firstString(block.oldText, block.old_string);
      const newText = firstString(block.newText, block.new_string);
      if (oldText !== undefined && newText !== undefined) {
        candidates.push({
          oldText,
          newText,
          ...(blockPath === undefined ? {} : { path: blockPath }),
        });
      }
    }
  }
  return candidates;
}

function collectDiffFiles(item: ToolCallItem, text: string | undefined): DiffFile[] {
  const result = isRecord(item.result) ? item.result : undefined;
  const structured = result !== undefined && isRecord(result.structured) ? result.structured : undefined;
  const patchFiles: DiffFile[] = [];
  if (structured?.structuredPatch !== undefined) {
    patchFiles.push(
      ...diffFromStructuredPatch(
        structured.structuredPatch,
        sourcePath(structured, isRecord(item.input) ? item.input : undefined),
      ),
    );
  }
  const files: DiffFile[] = [...patchFiles];
  const seen = new Set(
    files.map((file) => `${file.path ?? ''}\u0000${file.lines.map((line) => line.text).join('\n')}`),
  );
  for (const candidate of collectDiffCandidates(item)) {
    if (candidate.patch !== undefined) {
      const parsed = parseUnifiedDiff(candidate.patch, candidate.path);
      if (parsed.length > 0) {
        for (const file of parsed) {
          const key = `${file.path ?? ''}\u0000${file.lines.map((line) => line.text).join('\n')}`;
          if (seen.has(key)) continue;
          seen.add(key);
          files.push(file);
        }
        continue;
      }
    }
    if (candidate.oldText !== undefined && candidate.newText !== undefined) {
      if (files.length > 0) continue;
      const file = diffFromOldNew(candidate.path, candidate.oldText, candidate.newText);
      const key = `${file.path ?? ''}\u0000${file.lines.map((line) => line.text).join('\n')}`;
      if (seen.has(key)) continue;
      seen.add(key);
      files.push(file);
    }
  }
  if (files.length === 0 && text !== undefined && looksLikeUnifiedDiff(text)) {
    files.push(
      ...parseUnifiedDiff(
        text,
        sourcePath(structured, isRecord(item.input) ? item.input : undefined),
      ),
    );
  }
  return files;
}

function findExitCode(item: ToolCallItem, kind: ToolResultKind): number | undefined {
  const result = isRecord(item.result) ? item.result : undefined;
  const structured = result !== undefined && isRecord(result.structured) ? result.structured : undefined;
  const content = result !== undefined && isRecord(result.content) ? result.content : undefined;
  const sources = [result, structured, content];
  const keys = ['exitCode', 'exit_code', 'returnCode', 'return_code'] as const;
  for (const source of sources) {
    if (source === undefined) continue;
    for (const key of keys) {
      const value = numberValue(source[key]);
      if (value !== undefined) return value;
    }
    if (kind === 'command') {
      const value = numberValue(source.code);
      if (value !== undefined) return value;
    }
  }
  const text = extractText(item.result);
  if (text === undefined) return undefined;
  const match = /Exit code:\s*(-?\d+)/i.exec(text);
  return match?.[1] === undefined ? undefined : Number(match[1]);
}

function countLines(text: string | undefined): number | undefined {
  if (text === undefined || text.length === 0) return undefined;
  let lines = 1;
  let trailingNewlines = 0;
  for (let index = 0; index < text.length; index += 1) {
    if (text.charCodeAt(index) !== 10) continue;
    lines += 1;
  }
  for (let index = text.length - 1; index >= 0 && text.charCodeAt(index) === 10; index -= 1) {
    trailingNewlines += 1;
  }
  return lines - trailingNewlines;
}

function buildSummary(
  item: ToolCallItem,
  displayKindValue: ToolResultKind,
  text: string | undefined,
  diffFiles: readonly DiffFile[],
  input: Record<string, unknown> | undefined,
): ToolResultSummary {
  const result = isRecord(item.result) ? item.result : undefined;
  const structured = result !== undefined && isRecord(result.structured) ? result.structured : undefined;
  const path = sourcePath(structured, input);
  const additions = diffFiles.reduce((total, file) => total + file.additions, 0);
  const removals = diffFiles.reduce((total, file) => total + file.removals, 0);
  const hasDiffCounts = diffFiles.length > 0;
  switch (displayKindValue) {
    case 'read': {
      const structuredFile =
        structured !== undefined && isRecord(structured.file) ? structured.file : undefined;
      const lines =
        numberValue(structured?.numLines) ??
        numberValue(structured?.totalLines) ??
        (structuredFile === undefined ? undefined : numberValue(structuredFile.numLines)) ??
        countLines(text);
      return { kind: 'read', ...(path === undefined ? {} : { path }), ...(lines === undefined ? {} : { lines }) };
    }
    case 'write': {
      const structuredContent = firstString(structured?.content);
      const inputContent = firstString(input?.content);
      const lines = countLines(structuredContent) ?? countLines(inputContent) ?? countLines(text);
      return { kind: 'write', ...(path === undefined ? {} : { path }), ...(lines === undefined ? {} : { lines }) };
    }
    case 'edit':
      return {
        kind: 'edit',
        ...(path === undefined ? {} : { path }),
        ...(hasDiffCounts ? { additions, removals } : {}),
      };
    case 'search': {
      const files =
        numberValue(structured?.numFiles) ??
        numberValue(structured?.numberFiles) ??
        (Array.isArray(structured?.filenames) ? structured.filenames.length : undefined);
      return { kind: 'search', ...(files === undefined ? {} : { files }) };
    }
    case 'task': {
      const toolUses =
        numberValue(structured?.totalToolUseCount) ??
        numberValue(structured?.total_tool_use_count) ??
        numberValue(structured?.toolUses);
      const tokens =
        numberValue(structured?.totalTokens) ??
        numberValue(structured?.total_tokens) ??
        numberValue(structured?.tokens);
      const startedAt = finiteNumber(item.startedAt);
      const completedAt = finiteNumber(item.completedAt);
      const duration =
        startedAt !== undefined && completedAt !== undefined && completedAt >= startedAt
          ? completedAt - startedAt
          : undefined;
      return {
        kind: 'task',
        ...(toolUses === undefined ? {} : { toolUses }),
        ...(tokens === undefined ? {} : { tokens }),
        ...(duration === undefined ? {} : { duration }),
      };
    }
    case 'mcp':
      return { kind: 'mcp' };
    case 'todo':
      return { kind: 'todo' };
    case 'command':
      return { kind: 'command' };
    default:
      return { kind: 'other' };
  }
}

interface ResolvedToolViewOptions {
  columns: number;
  genericPreviewLines: number;
  writePreviewLines: number;
  errorPreviewLines: number;
  diffWrapColumns: number;
  diffMaxEstimatedLines: number;
}

function positiveInt(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.max(1, Math.floor(value));
}

function resolveToolViewOptions(options: ToolViewOptions | undefined): ResolvedToolViewOptions {
  return {
    columns: positiveInt(options?.columns, 80),
    genericPreviewLines: positiveInt(options?.genericPreviewLines, 3),
    writePreviewLines: positiveInt(options?.writePreviewLines, 10),
    errorPreviewLines: positiveInt(options?.errorPreviewLines, 10),
    diffWrapColumns: positiveInt(options?.diffWrapColumns, 60),
    diffMaxEstimatedLines: positiveInt(options?.diffMaxEstimatedLines, 4000),
  };
}

/** Estimated wrapped diff lines for the large-diff gate (Claude Code uses 60 columns). */
export function estimateDiffLines(files: readonly DiffFile[], columns = 60): number {
  const cols = Math.max(1, Math.floor(columns));
  let total = 0;
  for (const file of files) {
    for (const line of file.lines) {
      total += Math.max(1, Math.ceil(displayWidth(line.text) / cols));
    }
  }
  return total;
}

function writeContent(item: ToolCallItem): string | undefined {
  const result = isRecord(item.result) ? item.result : undefined;
  const structured =
    result !== undefined && isRecord(result.structured) ? result.structured : undefined;
  const input = isRecord(item.input) ? item.input : undefined;
  return firstString(structured?.content, input?.content, input?.file_text);
}

function textPreview(
  text: string,
  maxLines: number,
  columns: number,
  mode: 'head' | 'tail',
): { lines: PreviewLine[]; hidden: number } {
  const clipped = clipVisualLines(text, { maxLines, columns, mode });
  return {
    lines: clipped.lines.map((line) => ({ kind: 'text' as const, text: line })),
    hidden: clipped.hiddenLineCount,
  };
}

function isLocalGrepOrGlob(name: string): boolean {
  const lower = name.toLowerCase();
  return lower === 'grep' || lower === 'glob' || lower.startsWith('grep_') || lower.startsWith('glob_');
}

interface PreviewResult {
  lines: PreviewLine[];
  hidden: number;
  diffOversized?: boolean;
  diffEstimatedLines?: number;
}

function buildPreview(
  item: ToolCallItem,
  displayKindValue: ToolResultKind,
  text: string | undefined,
  diffFiles: readonly DiffFile[],
  isError: boolean,
  options: ResolvedToolViewOptions,
): PreviewResult {
  if (isError && text !== undefined && text.length > 0) {
    return textPreview(text, options.errorPreviewLines, options.columns, 'head');
  }
  if (diffFiles.length > 0) {
    const estimated = estimateDiffLines(diffFiles, options.diffWrapColumns);
    if (estimated > options.diffMaxEstimatedLines) {
      return {
        lines: [],
        hidden: 0,
        diffOversized: true,
        diffEstimatedLines: estimated,
      };
    }
    const all = diffFiles.flatMap((file) => file.lines).filter((line) => line.kind !== 'meta');
    const hunks = all.filter((line) => line.kind === 'hunk');
    const changes = all.filter((line) => line.kind === 'add' || line.kind === 'del');
    const context = all.filter((line) => line.kind === 'context');
    const selected: DiffLine[] = [];
    if (hunks[0] !== undefined) selected.push(hunks[0]);
    for (const line of changes) {
      if (selected.length >= 3) break;
      selected.push(line);
    }
    if (!selected.some((line) => line.kind === 'add' || line.kind === 'del')) {
      for (const line of context) {
        if (selected.length >= 3) break;
        selected.push(line);
      }
    }
    return {
      lines: selected.slice(0, 3).map((line) => ({ kind: line.kind, text: line.text })),
      hidden: Math.max(0, all.length - selected.slice(0, 3).length),
    };
  }
  if (displayKindValue === 'write') {
    const content = writeContent(item);
    if (content !== undefined) {
      return textPreview(content, options.writePreviewLines, options.columns, 'head');
    }
    return { lines: [], hidden: countLines(text) ?? 0 };
  }
  if (displayKindValue === 'read' || displayKindValue === 'task') {
    return { lines: [], hidden: countLines(text) ?? 0 };
  }
  if (displayKindValue === 'todo' || isLocalGrepOrGlob(item.name)) {
    return { lines: [], hidden: countLines(text) ?? 0 };
  }
  if (text === undefined || text.length === 0) return { lines: [], hidden: 0 };
  return textPreview(text, options.genericPreviewLines, options.columns, 'head');
}

/** Preview-only model for a collapsed tool call (no full text or pretty JSON). */
export interface ToolCallPreviewView {
  id: string;
  name: string;
  detail?: string;
  /** Command description provided by the model, preferred as the activity title. */
  description?: string;
  /** Single-line command preview for command tools. */
  command?: string;
  kind: ToolCallKind;
  displayKind: ToolResultKind;
  status: ItemStatus;
  isError: boolean;
  exitCode?: number;
  additions?: number;
  removals?: number;
  summary?: ToolResultSummary;
  previewLines: PreviewLine[];
  hiddenLineCount: number;
  hasDetails: boolean;
  diffOversized?: boolean;
  diffEstimatedLines?: number;
  diffHiddenLineCount?: number;
}

interface ToolAnalysis {
  displayKind: ToolResultKind;
  status: ItemStatus;
  isError: boolean;
  detail?: string;
  description?: string;
  command?: string;
  text?: string;
  diffFiles: DiffFile[];
  exitCode?: number;
  additions?: number;
  removals?: number;
  summary?: ToolResultSummary;
  preview: PreviewResult;
  todo?: TodoListView;
}

const toolAnalysisCache = new WeakMap<ToolCallItem, Map<string, ToolAnalysis>>();

function analysisKey(
  turnStatus: TurnSummary['status'] | undefined,
  options: ResolvedToolViewOptions,
): string {
  return [
    turnStatus ?? '',
    options.columns,
    options.genericPreviewLines,
    options.writePreviewLines,
    options.errorPreviewLines,
    options.diffWrapColumns,
    options.diffMaxEstimatedLines,
  ].join('|');
}

function analyzeTool(
  item: ToolCallItem,
  turnStatus: TurnSummary['status'] | undefined,
  options: ToolViewOptions | undefined,
): ToolAnalysis {
  const resolved = resolveToolViewOptions(options);
  const key = analysisKey(turnStatus, resolved);
  let byKey = toolAnalysisCache.get(item);
  const cached = byKey?.get(key);
  if (cached !== undefined) return cached;

  const status = displayStatus(item, turnStatus);
  const isError = item.isError === true || status === 'failed';
  const displayKindValue = resultKind(item.name, item.kind);
  const input = isRecord(item.input) ? item.input : undefined;
  const text = extractText(item.result);
  const diffFiles = collectDiffFiles(item, text);
  const exitCode = findExitCode(item, displayKindValue);
  const summary = buildSummary(item, displayKindValue, text, diffFiles, input);
  const preview = buildPreview(item, displayKindValue, text, diffFiles, isError, resolved);
  const todo = parseTodoList(item);
  const detail = toolDetail(item.input);
  const description = displayKindValue === 'command' ? toolDescription(item.input) : undefined;
  const command = displayKindValue === 'command' ? toolCommand(item.input) : undefined;
  const additions =
    diffFiles.length > 0
      ? diffFiles.reduce((total, file) => total + file.additions, 0)
      : undefined;
  const removals =
    diffFiles.length > 0
      ? diffFiles.reduce((total, file) => total + file.removals, 0)
      : undefined;
  const analysis: ToolAnalysis = {
    displayKind: displayKindValue,
    status,
    isError,
    ...(detail === undefined ? {} : { detail }),
    ...(description === undefined ? {} : { description }),
    ...(command === undefined ? {} : { command }),
    ...(text === undefined ? {} : { text }),
    diffFiles,
    ...(exitCode === undefined ? {} : { exitCode }),
    ...(additions === undefined ? {} : { additions }),
    ...(removals === undefined ? {} : { removals }),
    ...(summary === undefined ? {} : { summary }),
    preview,
    ...(todo === undefined ? {} : { todo }),
  };
  if (byKey === undefined) {
    byKey = new Map();
    toolAnalysisCache.set(item, byKey);
  }
  byKey.set(key, analysis);
  return analysis;
}

function hasInput(item: ToolCallItem): boolean {
  return typeof item.input === 'string' ? item.input.length > 0 : item.input !== undefined;
}

function hasTaskHint(item: ToolCallItem): boolean {
  const input = isRecord(item.input) ? item.input : undefined;
  if (input !== undefined && (input.prompt !== undefined || input.description !== undefined)) {
    return true;
  }
  return (item.subagentItems?.length ?? 0) > 0;
}

function previewFromAnalysis(item: ToolCallItem, analysis: ToolAnalysis): ToolCallPreviewView {
  const hasDetails =
    hasInput(item) ||
    analysis.text !== undefined ||
    analysis.diffFiles.length > 0 ||
    item.raw !== undefined ||
    analysis.exitCode !== undefined ||
    analysis.todo !== undefined ||
    (analysis.displayKind === 'task' && hasTaskHint(item)) ||
    analysis.preview.diffOversized === true;
  return {
    id: item.id,
    name: displayToolName(item.name),
    ...(analysis.detail === undefined ? {} : { detail: analysis.detail }),
    ...(analysis.description === undefined ? {} : { description: analysis.description }),
    ...(analysis.command === undefined ? {} : { command: analysis.command }),
    kind: item.kind,
    displayKind: analysis.displayKind,
    status: analysis.status,
    isError: analysis.isError,
    ...(analysis.exitCode === undefined ? {} : { exitCode: analysis.exitCode }),
    ...(analysis.additions === undefined ? {} : { additions: analysis.additions }),
    ...(analysis.removals === undefined ? {} : { removals: analysis.removals }),
    ...(analysis.summary === undefined ? {} : { summary: analysis.summary }),
    previewLines: analysis.preview.lines,
    hiddenLineCount: analysis.preview.hidden,
    hasDetails,
    ...(analysis.preview.diffOversized === true ? { diffOversized: true } : {}),
    ...(analysis.preview.diffEstimatedLines === undefined
      ? {}
      : { diffEstimatedLines: analysis.preview.diffEstimatedLines }),
    ...(analysis.preview.diffOversized === true
      ? {
          diffHiddenLineCount:
            analysis.preview.diffEstimatedLines ??
            estimateDiffLines(analysis.diffFiles, resolveToolViewOptions(undefined).diffWrapColumns),
        }
      : {}),
  };
}

/** Build the collapsed preview model without scanning input/raw JSON. */
export function toolCallPreviewView(
  item: ToolCallItem,
  turnStatus?: TurnSummary['status'],
  options?: ToolViewOptions,
): ToolCallPreviewView {
  return previewFromAnalysis(item, analyzeTool(item, turnStatus, options));
}

/** Build the full display model for a tool call. */
export function toolCallView(
  item: ToolCallItem,
  turnStatus?: TurnSummary['status'],
  options?: ToolViewOptions,
): ToolCallView {
  const analysis = analyzeTool(item, turnStatus, options);
  const preview = previewFromAnalysis(item, analysis);
  const subagent =
    analysis.displayKind === 'task' ? subagentView(item, analysis.text) : undefined;
  const inputText = item.input === undefined ? '' : prettyValue(item.input);
  const rawText = item.raw === undefined ? undefined : prettyValue(item.raw);
  return {
    ...preview,
    hasDetails: preview.hasDetails || subagent !== undefined,
    ...(analysis.text === undefined ? {} : { fullText: analysis.text }),
    diffFiles: analysis.diffFiles,
    inputText,
    ...(rawText === undefined ? {} : { rawText }),
    ...(analysis.todo === undefined ? {} : { todo: analysis.todo }),
    ...(subagent === undefined ? {} : { subagent }),
  };
}

function prettyValue(value: unknown): string {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

/** Compose a localized one-line summary for a tool result. */
export function summaryText(
  summary: ToolResultSummary | undefined,
  labels: ToolFormatLabels,
): string | undefined {
  if (summary === undefined) return undefined;
  switch (summary.kind) {
    case 'read':
      return summary.lines === undefined
        ? undefined
        : fillTemplate(labels.readLines, { n: summary.lines });
    case 'write':
      return summary.lines === undefined
        ? undefined
        : fillTemplate(labels.wroteLines, { n: summary.lines });
    case 'edit':
      if (summary.path === undefined) return undefined;
      if (summary.additions !== undefined && summary.removals !== undefined) {
        return fillTemplate(labels.updatedFile, {
          path: displayPath(summary.path),
          add: summary.additions,
          del: summary.removals,
        });
      }
      return fillTemplate(labels.updatedFileNoStats, { path: displayPath(summary.path) });
    case 'search':
      return summary.files === undefined
        ? undefined
        : fillTemplate(labels.searchFiles, { n: summary.files });
    case 'task': {
      if (summary.toolUses === undefined) return undefined;
      const tokens =
        summary.tokens === undefined ? undefined : formatTokenCount(summary.tokens);
      const duration =
        summary.duration === undefined ? undefined : formatDuration(summary.duration);
      if (tokens !== undefined && duration !== undefined) {
        return fillTemplate(labels.taskDoneTokensDuration, {
          toolUses: summary.toolUses,
          tokens,
          duration,
        });
      }
      if (duration !== undefined) {
        return fillTemplate(labels.taskDoneDuration, {
          toolUses: summary.toolUses,
          duration,
        });
      }
      if (tokens !== undefined) {
        return fillTemplate(labels.taskDoneTokens, {
          toolUses: summary.toolUses,
          tokens,
        });
      }
      return fillTemplate(labels.taskDone, { toolUses: summary.toolUses });
    }
    default:
      return undefined;
  }
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** Build per-turn summaries from durable daemon rows. */
export function buildTurnSummaries(rows: readonly TranscriptRow[]): Map<string, TurnSummary> {
  const started = new Map<string, number>();
  const summaries = new Map<string, TurnSummary>();
  for (const row of rows) {
    if (row.rowKind !== 'daemon') continue;
    const payload = isRecord(row.payload) ? row.payload : {};
    const turnId = stringValue(payload.turnId) ?? row.turnId;
    if (turnId === undefined || turnId.length === 0) continue;
    if (row.type === 'turn.started') {
      const createdAt = finiteNumber(row.createdAt);
      if (createdAt !== undefined) started.set(turnId, createdAt);
      continue;
    }
    const status =
      row.type === 'turn.completed'
        ? 'completed'
        : row.type === 'turn.canceled'
          ? 'canceled'
          : row.type === 'turn.failed'
            ? 'failed'
            : undefined;
    if (status === undefined) continue;
    const usage = isRecord(payload.usage) ? payload.usage : undefined;
    const inputTokens = finiteNumber(usage?.inputTokens);
    const outputTokens = finiteNumber(usage?.outputTokens);
    const totalTokens =
      inputTokens === undefined && outputTokens === undefined
        ? undefined
        : (inputTokens ?? 0) + (outputTokens ?? 0);
    const completedAt = finiteNumber(row.createdAt);
    const startedAt = started.get(turnId);
    const duration =
      completedAt !== undefined && startedAt !== undefined && completedAt >= startedAt
        ? completedAt - startedAt
        : undefined;
    summaries.set(turnId, {
      turnId,
      status,
      ...(duration === undefined ? {} : { duration }),
      ...(inputTokens === undefined ? {} : { inputTokens }),
      ...(outputTokens === undefined ? {} : { outputTokens }),
      ...(totalTokens === undefined ? {} : { totalTokens }),
    });
  }
  return summaries;
}

interface GroupableTool {
  type: ToolGroupType;
  key: string;
  server?: string;
}

function groupableTool(item: ToolCallItem): GroupableTool | undefined {
  const kind = resultKind(item.name, item.kind);
  if (kind === 'read' || kind === 'search') return { type: 'readSearch', key: 'readSearch' };
  if (kind === 'mcp') {
    const server = displayToolName(item.name).split('.')[0] ?? item.name;
    return { type: 'mcp', key: `mcp:${server}`, server };
  }
  return undefined;
}

function sameTurn(left: TranscriptItem, right: TranscriptItem): boolean {
  return (left.turnId ?? '') === (right.turnId ?? '');
}

function buildToolGroup(run: readonly ToolCallItem[], info: GroupableTool): ToolCallGroup {
  const first = run[0];
  const turnId = first?.turnId;
  const base: ToolCallGroup = {
    type: info.type,
    id: `group-${first?.id ?? 'unknown'}`,
    items: [...run],
    ...(turnId === undefined ? {} : { turnId }),
  };
  if (info.type === 'mcp') {
    return {
      ...base,
      ...(info.server === undefined ? {} : { server: info.server }),
      count: run.length,
    };
  }
  const patterns = new Set<string>();
  const files = new Set<string>();
  let searchCalls = 0;
  let readCalls = 0;
  for (const member of run) {
    const kind = resultKind(member.name, member.kind);
    const input = isRecord(member.input) ? member.input : undefined;
    if (kind === 'search') {
      searchCalls += 1;
      const pattern = firstString(input?.pattern, input?.query);
      if (pattern !== undefined) patterns.add(pattern);
    } else {
      readCalls += 1;
      const path = firstString(input?.file_path, input?.filePath, input?.path, input?.filename);
      if (path !== undefined) files.add(path);
    }
  }
  return {
    ...base,
    searchCount: patterns.size > 0 ? patterns.size : searchCalls,
    readCount: files.size > 0 ? files.size : readCalls,
  };
}

export interface GroupTranscriptOptions {
  groupTools?: boolean;
  mergeProcessSteps?: boolean;
}

function stageToolEntries(
  items: readonly TranscriptItem[],
  groupTools: boolean,
): TranscriptEntry[] {
  const staged: TranscriptEntry[] = [];
  let run: ToolCallItem[] = [];
  let runInfo: GroupableTool | undefined;
  const flushRun = (): void => {
    if (run.length === 0) return;
    const minimum = runInfo?.type === 'readSearch' ? 1 : 2;
    if (runInfo !== undefined && run.length >= minimum) {
      staged.push({ kind: 'toolGroup', group: buildToolGroup(run, runInfo) });
    } else {
      for (const item of run) staged.push({ kind: 'item', item });
    }
    run = [];
    runInfo = undefined;
  };
  for (const item of items) {
    if (groupTools && item.type === 'toolCall') {
      const info = groupableTool(item);
      if (info !== undefined) {
        const last = run[run.length - 1];
        if (
          last !== undefined &&
          runInfo !== undefined &&
          runInfo.key === info.key &&
          sameTurn(last, item)
        ) {
          run.push(item);
          continue;
        }
        flushRun();
        run = [item];
        runInfo = info;
        continue;
      }
      flushRun();
      staged.push({ kind: 'item', item });
      continue;
    }
    flushRun();
    staged.push({ kind: 'item', item });
  }
  flushRun();
  return staged;
}

function emptyProcessCounts(): ProcessGroupCounts {
  return { command: 0, search: 0, read: 0, edit: 0, mcp: 0, thinking: 0, other: 0 };
}

function isProcessItem(item: TranscriptItem): item is ProcessItem {
  if (item.type === 'reasoning' || item.type === 'raw') return true;
  if (item.type !== 'toolCall') return false;
  const kind = resultKind(item.name, item.kind);
  return kind !== 'todo' && kind !== 'task';
}

function processItemPart(item: ProcessItem): ProcessGroupPart {
  if (item.type === 'reasoning') return 'thinking';
  if (item.type === 'raw') return 'other';
  switch (resultKind(item.name, item.kind)) {
    case 'command':
      return 'command';
    case 'search':
      return 'search';
    case 'read':
      return 'read';
    case 'write':
    case 'edit':
      return 'edit';
    case 'mcp':
      return 'mcp';
    default:
      return 'other';
  }
}

function stageProcessEntries(
  items: readonly TranscriptItem[],
  summaries: ReadonlyMap<string, TurnSummary>,
): TranscriptEntry[] {
  const staged: TranscriptEntry[] = [];
  let run: ProcessItem[] = [];
  let counts = emptyProcessCounts();
  let failedCount = 0;
  let runningCount = 0;
  let hasTool = false;
  let runTurnId: string | undefined;

  const flush = (): void => {
    if (run.length === 0) return;
    const readSearchOnly =
      hasTool &&
      run.every(
        (item, index) =>
          item.type === 'toolCall' &&
          groupableTool(item)?.type === 'readSearch' &&
          (index === 0 || sameTurn(run[index - 1] as TranscriptItem, item)),
      );
    if (readSearchOnly) {
      const tools = run.filter((item): item is ToolCallItem => item.type === 'toolCall');
      staged.push({
        kind: 'toolGroup',
        group: buildToolGroup(tools, { type: 'readSearch', key: 'readSearch' }),
      });
    } else if (hasTool) {
      const first = run[0];
      staged.push({
        kind: 'processGroup',
        group: {
          id: `process-${first?.id ?? 'unknown'}`,
          ...(runTurnId === undefined ? {} : { turnId: runTurnId }),
          items: [...run],
          counts,
          failedCount,
          runningCount,
        },
      });
    } else {
      for (const item of run) staged.push({ kind: 'item', item });
    }
    run = [];
    counts = emptyProcessCounts();
    failedCount = 0;
    runningCount = 0;
    hasTool = false;
    runTurnId = undefined;
  };

  for (const item of items) {
    if (!isProcessItem(item)) {
      flush();
      staged.push({ kind: 'item', item });
      continue;
    }
    const turnId = item.turnId;
    if (
      run.length > 0 &&
      turnId !== undefined &&
      runTurnId !== undefined &&
      turnId !== runTurnId
    ) {
      flush();
    }
    if (runTurnId === undefined && turnId !== undefined) runTurnId = turnId;
    run.push(item);
    counts[processItemPart(item)] += 1;
    if (item.type === 'toolCall') {
      hasTool = true;
      const turnStatus =
        item.turnId === undefined ? undefined : summaries.get(item.turnId)?.status;
      const status = displayStatus(item, turnStatus);
      if (status === 'failed') failedCount += 1;
      else if (status === 'inProgress') runningCount += 1;
    }
  }
  flush();
  return staged;
}

function insertTurnSummaries(
  staged: readonly TranscriptEntry[],
  summaries: ReadonlyMap<string, TurnSummary>,
): TranscriptEntry[] {
  const entries: TranscriptEntry[] = [];
  const flushed = new Set<string>();
  let currentTurn: string | undefined;
  const flush = (turnId: string | undefined): void => {
    if (turnId === undefined || flushed.has(turnId)) return;
    const summary = summaries.get(turnId);
    if (summary === undefined || summary.status !== 'completed') return;
    if (summary.duration === undefined && summary.totalTokens === undefined) return;
    flushed.add(turnId);
    entries.push({ kind: 'turnSummary', summary });
  };
  for (const entry of staged) {
    if (entry.kind === 'item' && entry.item.type === 'agentSwitch') {
      flush(currentTurn);
      currentTurn = undefined;
      entries.push(entry);
      continue;
    }
    const turnId =
      entry.kind === 'item'
        ? entry.item.turnId
        : entry.kind === 'toolGroup' || entry.kind === 'processGroup'
          ? entry.group.turnId
          : undefined;
    if (turnId !== undefined) {
      if (currentTurn !== undefined && turnId !== currentTurn) flush(currentTurn);
      currentTurn = turnId;
    }
    entries.push(entry);
  }
  flush(currentTurn);
  return entries;
}

/**
 * Collapse consecutive Read/Search calls and same-server MCP calls, or merge
 * whole process runs when `mergeProcessSteps` is enabled, then insert
 * turn-summary entries after the last item of each completed turn.
 */
export function groupTranscriptEntries(
  items: readonly TranscriptItem[],
  summaries: ReadonlyMap<string, TurnSummary>,
  options?: GroupTranscriptOptions,
): TranscriptEntry[] {
  const staged =
    options?.mergeProcessSteps === true
      ? stageProcessEntries(items, summaries)
      : stageToolEntries(items, options?.groupTools ?? true);
  return insertTurnSummaries(staged, summaries);
}


/**
 * Keep group IDs stable when an existing run grows at either end. Pagination
 * prepends older events (and may extend the first process group), while live
 * streams append to the last group. Reusing the previous ID preserves React /
 * FlashList keys, scroll anchors and expansion state across those updates.
 */
export function stabilizeTranscriptGroupIds(
  previous: readonly TranscriptEntry[],
  next: readonly TranscriptEntry[],
): TranscriptEntry[] {
  type GroupEntry = Extract<TranscriptEntry, { kind: 'processGroup' | 'toolGroup' }>;
  interface PreviousGroup {
    kind: GroupEntry['kind'];
    id: string;
    members: Set<string>;
    used: boolean;
  }
  const previousByKind: Record<GroupEntry['kind'], PreviousGroup[]> = {
    processGroup: [],
    toolGroup: [],
  };
  for (const entry of previous) {
    if (entry.kind !== 'processGroup' && entry.kind !== 'toolGroup') continue;
    previousByKind[entry.kind].push({
      kind: entry.kind,
      id: entry.group.id,
      members: new Set(entry.group.items.map((item) => item.id)),
      used: false,
    });
  }
  const memberIndex: Record<GroupEntry['kind'], Map<string, PreviousGroup[]>> = {
    processGroup: new Map(),
    toolGroup: new Map(),
  };
  for (const kind of ['processGroup', 'toolGroup'] as const) {
    for (const group of previousByKind[kind]) {
      for (const member of group.members) {
        const list = memberIndex[kind].get(member);
        if (list === undefined) memberIndex[kind].set(member, [group]);
        else list.push(group);
      }
    }
  }
  const assignedIds = new Set<string>();
  let changed = false;
  const stabilized = next.map((entry): TranscriptEntry => {
    if (entry.kind !== 'processGroup' && entry.kind !== 'toolGroup') return entry;
    let best: PreviousGroup | undefined;
    let bestOverlap = 0;
    const counts = new Map<PreviousGroup, number>();
    for (const item of entry.group.items) {
      const candidates = memberIndex[entry.kind].get(item.id);
      if (candidates === undefined) continue;
      for (const candidate of candidates) {
        if (candidate.used) continue;
        const count = (counts.get(candidate) ?? 0) + 1;
        counts.set(candidate, count);
        if (count > bestOverlap) {
          best = candidate;
          bestOverlap = count;
        }
      }
    }
    const reusedId =
      best !== undefined && !assignedIds.has(best.id) ? best.id : entry.group.id;
    if (best !== undefined) best.used = true;
    assignedIds.add(reusedId);
    if (reusedId === entry.group.id) return entry;
    changed = true;
    return {
      ...entry,
      group: { ...entry.group, id: reusedId },
    } as TranscriptEntry;
  });
  return changed ? stabilized : next.slice();
}

function isToolCall(item: TranscriptItem): item is ToolCallItem {
  return item.type === 'toolCall';
}

/**
 * Merge a live item update into an existing item.
 * Tool results usually omit the original name/kind/input; keep the identity
 * that the tool-use event established instead of letting `tool`/`other`
 * placeholders replace it.
 */
export function mergeTranscriptItem(
  existing: TranscriptItem,
  incoming: TranscriptItem,
): TranscriptItem {
  if (existing.type !== incoming.type) return incoming;
  if (existing.id !== incoming.id) return incoming;
  if (!isToolCall(existing) || !isToolCall(incoming)) {
    return { ...existing, ...incoming } as TranscriptItem;
  }
  const left = existing;
  const right = incoming;
  const name = right.name === 'tool' && left.name !== 'tool' ? left.name : right.name;
  const kind = right.kind === 'other' && left.kind !== 'other' ? left.kind : right.kind;
  const status = right.status ?? left.status;
  const isError = right.isError ?? left.isError;
  const completedAt = right.completedAt ?? left.completedAt;
  return {
    ...left,
    ...right,
    name,
    kind,
    ...(right.input !== undefined
      ? { input: right.input }
      : left.input !== undefined
        ? { input: left.input }
        : {}),
    ...(right.result !== undefined
      ? { result: right.result }
      : left.result !== undefined
        ? { result: left.result }
        : {}),
    ...(right.raw !== undefined
      ? { raw: right.raw }
      : left.raw !== undefined
        ? { raw: left.raw }
        : {}),
    ...(status === undefined ? {} : { status }),
    ...(isError === undefined ? {} : { isError }),
    ...(completedAt === undefined ? {} : { completedAt }),
  };
}

/** Format a duration in a compact CLI-like form. */
export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '';
  const seconds = ms / 1000;
  if (seconds < 60) {
    const rounded = Math.round(seconds * 10) / 10;
    return `${Number.isInteger(rounded) ? rounded.toFixed(0) : rounded.toFixed(1)}s`;
  }
  const minutes = Math.floor(seconds / 60);
  const rest = Math.round(seconds % 60);
  return rest === 0 ? `${minutes}m` : `${minutes}m ${rest}s`;
}

/** Format a token count with k/M suffixes. */
export function formatTokenCount(count: number): string {
  if (!Number.isFinite(count) || count < 0) return '0';
  if (count < 1000) return String(Math.round(count));
  if (count < 1_000_000) {
    const value = Math.round((count / 1000) * 10) / 10;
    return `${Number.isInteger(value) ? value.toFixed(0) : value.toFixed(1)}k`;
  }
  const value = Math.round((count / 1_000_000) * 10) / 10;
  return `${Number.isInteger(value) ? value.toFixed(0) : value.toFixed(1)}M`;
}
