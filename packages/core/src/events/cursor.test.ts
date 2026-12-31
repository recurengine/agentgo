import { describe, expect, it } from 'vitest';
import {
  assertCursorAdvance,
  compareCursor,
  eventsAfter,
  eventsForSession,
  isMonotonic,
  nextCursor,
} from './cursor.js';
import type { EventEnvelope } from './types.js';

function event(seq: number, sessionId = 's1'): EventEnvelope {
  return { seq, sessionId, type: 'test', payload: {}, createdAt: seq, rowKind: 'daemon' };
}

describe('[events/cursor-monotonic] 游标单调与过滤', () => {
  it('严格递增的事件序列是单调的', () => {
    expect(isMonotonic([event(1), event(2), event(3)])).toBe(true);
  });

  it('重复或回退的游标不单调', () => {
    expect(isMonotonic([event(1), event(1)])).toBe(false);
    expect(isMonotonic([event(2), event(1)])).toBe(false);
  });

  it('比较游标', () => {
    expect(compareCursor(1, 2)).toBe(-1);
    expect(compareCursor(2, 2)).toBe(0);
    expect(compareCursor(3, 2)).toBe(1);
  });

  it('只返回游标之后的事件', () => {
    const events = [event(1), event(2), event(3)];
    expect(eventsAfter(events, 1).map((e) => e.seq)).toEqual([2, 3]);
    expect(eventsAfter(events, 3)).toEqual([]);
  });

  it('按会话过滤', () => {
    const events = [event(1, 's1'), event(2, 's2'), event(3, 's1')];
    expect(eventsForSession(events, 's1').map((e) => e.seq)).toEqual([1, 3]);
  });

  it('nextCursor 返回最后一个游标，空列表为 0', () => {
    expect(nextCursor([event(1), event(5)])).toBe(5);
    expect(nextCursor([])).toBe(0);
  });

  it('游标必须严格前进', () => {
    expect(() => assertCursorAdvance(1, 2)).not.toThrow();
    expect(() => assertCursorAdvance(2, 2)).toThrow();
    expect(() => assertCursorAdvance(3, 2)).toThrow();
  });
});
