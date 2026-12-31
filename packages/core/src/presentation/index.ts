/** Pure presentation helpers shared by desktop and mobile shells. */

import type { SessionStatus } from '../session/types.js';

export function agentMarkLabel(agentId: string): string {
  switch (agentId) {
    case 'claude':
      return 'CL';
    case 'codex':
      return 'CX';
    case 'gemini':
      return 'GM';
    case 'opencode':
      return 'OC';
    case 'qwen':
      return 'QW';
    case 'kimi':
      return 'KM';
    case 'deepseek':
      return 'DS';
    default:
      return agentId.slice(0, 2).toUpperCase();
  }
}

export function projectInitials(name: string): string {
  const base = name.split('/').pop() ?? name;
  const parts = base.split(/[-_ ]/).filter(Boolean);
  return (parts.length > 1
    ? `${parts[0]?.[0] ?? ''}${parts[1]?.[0] ?? ''}`
    : base.slice(0, 2)
  ).toUpperCase();
}

export interface RelativeTimeLabels {
  justNow: string;
  minutesAgo(count: number): string;
  hoursAgo(count: number): string;
  daysAgo(count: number): string;
}

export function relativeTime(
  at: number | bigint,
  labels: RelativeTimeLabels,
  now = Date.now(),
): string {
  const diff = now - Number(at);
  if (diff < 60_000) return labels.justNow;
  if (diff < 3_600_000) return labels.minutesAgo(Math.floor(diff / 60_000));
  if (diff < 86_400_000) return labels.hoursAgo(Math.floor(diff / 3_600_000));
  return labels.daysAgo(Math.floor(diff / 86_400_000));
}

export interface SessionTimeFields {
  id: string;
  lastUserMessageAt: number | bigint;
  createdAt: number | bigint;
}

/** Total order: last user message desc, creation desc, session id asc. */
export function compareSessionsByLastUserMessage(
  a: SessionTimeFields,
  b: SessionTimeFields,
): number {
  const lastDiff = Number(b.lastUserMessageAt) - Number(a.lastUserMessageAt);
  if (lastDiff !== 0) return lastDiff > 0 ? 1 : -1;
  const createdDiff = Number(b.createdAt) - Number(a.createdAt);
  if (createdDiff !== 0) return createdDiff > 0 ? 1 : -1;
  if (a.id === b.id) return 0;
  return a.id < b.id ? -1 : 1;
}

export function sortSessionsByLastUserMessage<T extends SessionTimeFields>(
  sessions: readonly T[],
): T[] {
  return [...sessions].sort(compareSessionsByLastUserMessage);
}

export interface SessionTitleLabels {
  /** Template with an `{id}` placeholder, e.g. `会话 {id}`. */
  untitled: string;
}

export function sessionTitle(
  session: { id: string; title: string },
  labels: SessionTitleLabels,
): string {
  const text = session.title.trim();
  return text.length > 0
    ? text.slice(0, 34)
    : labels.untitled.split('{id}').join(session.id.slice(0, 8));
}

export type SessionStatusGroup = 'pending' | 'running' | 'completed';

/** Fixed display order for status-grouped session lists. */
export const SESSION_STATUS_GROUP_ORDER: readonly SessionStatusGroup[] = [
  'pending',
  'running',
  'completed',
];

export function sessionStatusGroup(status: SessionStatus): SessionStatusGroup {
  switch (status) {
    case 'pending':
      return 'pending';
    case 'running':
      return 'running';
    case 'completed':
    case 'ended':
      return 'completed';
  }
}

export interface SessionStatusGroupView<T> {
  group: SessionStatusGroup;
  sessions: T[];
}

/** Sort once by the existing total order, then partition into fixed status groups. */
export function groupSessionsByStatus<
  T extends SessionTimeFields & { status: SessionStatus },
>(sessions: readonly T[]): Array<SessionStatusGroupView<T>> {
  const sorted = sortSessionsByLastUserMessage(sessions);
  return SESSION_STATUS_GROUP_ORDER.map((group) => ({
    group,
    sessions: sorted.filter((session) => sessionStatusGroup(session.status) === group),
  }));
}

export { AGENT_MARK_FALLBACK_COLOR, agentBrand, agentMarkColor, providerBrand } from './brand-icons/index.js';
export type {
  BrandGlyph,
  BrandGlyphPath,
  BrandIcon,
  BrandSpec,
} from './brand-icons/index.js';


/** Distance from the bottom (px) still treated as following the latest message. */
export const CHAT_SCROLL_BOTTOM_THRESHOLD_PX = 24;

export interface ChatScrollMetrics {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}

/** True when the scroll position is within the bottom threshold. */
export function isChatNearBottom(
  metrics: ChatScrollMetrics,
  threshold = CHAT_SCROLL_BOTTOM_THRESHOLD_PX,
): boolean {
  return metrics.scrollHeight - metrics.scrollTop - metrics.clientHeight <= threshold;
}
