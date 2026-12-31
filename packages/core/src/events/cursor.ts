import type { EventEnvelope } from './types.js';

export function compareCursor(a: number, b: number): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

export function isMonotonic(events: readonly EventEnvelope[]): boolean {
  for (let i = 1; i < events.length; i += 1) {
    const previous = events[i - 1];
    const current = events[i];
    if (previous === undefined || current === undefined) return false;
    if (current.seq <= previous.seq) return false;
  }
  return true;
}

export function eventsAfter(events: readonly EventEnvelope[], cursor: number): EventEnvelope[] {
  return events.filter((event) => event.seq > cursor);
}

export function eventsForSession(
  events: readonly EventEnvelope[],
  sessionId: string,
): EventEnvelope[] {
  return events.filter((event) => event.sessionId === sessionId);
}

export function nextCursor(events: readonly EventEnvelope[]): number {
  const last = events.at(-1);
  return last === undefined ? 0 : last.seq;
}

export function assertCursorAdvance(previous: number, next: number): void {
  if (next <= previous) {
    throw new Error(`event cursor must strictly increase: ${previous} -> ${next}`);
  }
}
