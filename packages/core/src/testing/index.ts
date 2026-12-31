import { assertCursorAdvance } from '../events/cursor.js';
import type { EventEnvelope, EventSink } from '../events/types.js';

export class InMemoryEventSink implements EventSink {
  private readonly events: EventEnvelope[] = [];

  append<T>(event: Omit<EventEnvelope<T>, 'seq' | 'createdAt'>): EventEnvelope<T> {
    const previous = this.events.at(-1)?.seq ?? 0;
    const seq = previous + 1;
    assertCursorAdvance(previous, seq);
    const envelope: EventEnvelope<T> = {
      ...event,
      seq,
      createdAt: seq,
    };
    this.events.push(envelope);
    return envelope;
  }

  readAfter(sessionId: string, cursor: number): EventEnvelope[] {
    return this.events.filter((event) => event.sessionId === sessionId && event.seq > cursor);
  }

  lastSeq(sessionId: string): number {
    const last = this.events.filter((event) => event.sessionId === sessionId).at(-1);
    return last?.seq ?? 0;
  }

  all(): readonly EventEnvelope[] {
    return this.events;
  }
}

export { MemoryVault } from './memory-vault.js';

export class FakeClock {
  private nowValue: number;

  constructor(start = 0) {
    this.nowValue = start;
  }

  now(): number {
    return this.nowValue;
  }

  advance(ms: number): void {
    this.nowValue += ms;
  }
}
