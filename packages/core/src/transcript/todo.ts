import { isRecord, stringValue } from '../json/index.js';
import type { ToolCallItem } from './types.js';

export type TodoItemStatus = 'pending' | 'in_progress' | 'completed';

export interface TodoEntry {
  content: string;
  status: TodoItemStatus;
  activeForm?: string;
}

export interface TodoListView {
  items: TodoEntry[];
  completed: number;
  total: number;
  inProgress?: TodoEntry;
}

const TODO_NAMES = new Set(['todowrite', 'todo_write']);

/** Exact match for Claude/Codex TodoWrite tool names; avoids `mcp__*__write*`. */
export function isTodoToolName(name: string | undefined): boolean {
  if (name === undefined) return false;
  return TODO_NAMES.has(name.trim().toLowerCase());
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (isRecord(value)) return value;
  if (typeof value !== 'string') return undefined;
  try {
    const parsed = JSON.parse(value) as unknown;
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function nonEmptyString(value: unknown): string | undefined {
  const text = stringValue(value);
  if (text === undefined) return undefined;
  const trimmed = text.trim();
  return trimmed.length > 0 ? text : undefined;
}

function normalizeStatus(value: unknown): TodoItemStatus {
  const raw =
    typeof value === 'string' ? value.trim().toLowerCase().replace(/[\s-]+/g, '_') : '';
  if (raw === 'completed' || raw === 'complete' || raw === 'done') return 'completed';
  if (raw === 'in_progress' || raw === 'inprogress' || raw === 'active' || raw === 'running') {
    return 'in_progress';
  }
  return 'pending';
}

function parseEntry(value: unknown): TodoEntry | undefined {
  if (typeof value === 'string') {
    const content = value.trim();
    return content.length > 0 ? { content, status: 'pending' } : undefined;
  }
  const entry = asRecord(value);
  if (entry === undefined) return undefined;
  const content =
    nonEmptyString(entry.content) ??
    nonEmptyString(entry.text) ??
    nonEmptyString(entry.task) ??
    nonEmptyString(entry.title);
  if (content === undefined) return undefined;
  const activeForm = nonEmptyString(entry.activeForm) ?? nonEmptyString(entry.active_form);
  return {
    content,
    status: normalizeStatus(entry.status),
    ...(activeForm === undefined ? {} : { activeForm }),
  };
}

function candidateArrays(item: Pick<ToolCallItem, 'input' | 'result'>): unknown[] {
  const input = asRecord(item.input);
  const result = asRecord(item.result);
  const structured =
    result !== undefined && isRecord(result.structured) ? result.structured : undefined;
  return [
    input?.todos,
    input?.items,
    structured?.newTodos,
    structured?.todos,
    result?.newTodos,
    result?.todos,
  ];
}

/** Parse a TodoWrite tool call into a display model; undefined when no valid list. */
export function parseTodoList(
  item: Pick<ToolCallItem, 'input' | 'result'>,
): TodoListView | undefined {
  for (const candidate of candidateArrays(item)) {
    if (!Array.isArray(candidate) || candidate.length === 0) continue;
    const items = candidate
      .map(parseEntry)
      .filter((entry): entry is TodoEntry => entry !== undefined);
    if (items.length === 0) continue;
    const completed = items.filter((entry) => entry.status === 'completed').length;
    const inProgress = items.find((entry) => entry.status === 'in_progress');
    return {
      items,
      completed,
      total: items.length,
      ...(inProgress === undefined ? {} : { inProgress }),
    };
  }
  return undefined;
}


export interface TodoStatusLabels {
  todoPending: string;
  todoInProgress: string;
  todoCompleted: string;
}

/** Shared progress glyph for a todo entry. */
export function todoStatusSymbol(status: TodoItemStatus): string {
  if (status === 'completed') return '✓';
  if (status === 'in_progress') return '◐';
  return '○';
}

/** Localized accessibility label for a todo entry status. */
export function todoStatusLabel(
  status: TodoItemStatus,
  labels: TodoStatusLabels,
): string {
  if (status === 'completed') return labels.todoCompleted;
  if (status === 'in_progress') return labels.todoInProgress;
  return labels.todoPending;
}
