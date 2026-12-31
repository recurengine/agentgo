import { describe, expect, it, vi } from 'vitest';
import { createEventCoalescer, timeoutScheduler } from './coalesce.js';

describe('event coalescer', () => {
  it('flushes scheduled batches once', () => {
    const flush = vi.fn();
    let scheduled: (() => void) | null = null;
    const coalescer = createEventCoalescer<number>({
      flush,
      scheduler: {
        schedule(callback) {
          scheduled = callback;
          return 1;
        },
        cancel() {
          scheduled = null;
        },
      },
    });
    coalescer.push(1);
    coalescer.push(2);
    expect(coalescer.pending).toBe(2);
    expect(flush).not.toHaveBeenCalled();
    (scheduled as (() => void) | null)?.();
    expect(flush).toHaveBeenCalledWith([1, 2]);
    expect(coalescer.pending).toBe(0);
  });

  it('flushes synchronously at the batch limit', () => {
    const flush = vi.fn();
    const coalescer = createEventCoalescer<number>({
      flush,
      scheduler: { schedule: () => 1, cancel: () => undefined },
      maxBatch: 2,
    });
    coalescer.push(1);
    expect(flush).not.toHaveBeenCalled();
    coalescer.push(2);
    expect(flush).toHaveBeenCalledWith([1, 2]);
    coalescer.push(3);
    coalescer.push(4);
    expect(flush).toHaveBeenLastCalledWith([3, 4]);
  });

  it('flushes synchronously at the byte limit using the estimator', () => {
    const flush = vi.fn();
    const coalescer = createEventCoalescer<string>({
      flush,
      scheduler: { schedule: () => 1, cancel: () => undefined },
      maxBytes: 5,
      estimateBytes: (item) => item.length,
    });
    coalescer.push('ab');
    coalescer.push('cd');
    expect(flush).not.toHaveBeenCalled();
    coalescer.push('e');
    expect(flush).toHaveBeenCalledWith(['ab', 'cd', 'e']);
  });

  it('clears pending events without flushing', () => {
    const flush = vi.fn();
    const coalescer = createEventCoalescer<number>({
      flush,
      scheduler: {
        schedule: () => 1,
        cancel: vi.fn(),
      },
    });
    coalescer.push(1);
    coalescer.clear();
    expect(coalescer.pending).toBe(0);
    expect(flush).not.toHaveBeenCalled();
  });

  it('timeout scheduler flushes on a timer', async () => {
    const flush = vi.fn();
    const coalescer = createEventCoalescer<number>({
      flush,
      scheduler: timeoutScheduler(0),
    });
    coalescer.push(7);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(flush).toHaveBeenCalledWith([7]);
  });
});
