/** Event coalescing shared by desktop and mobile streaming pipelines. */

export interface CoalescerScheduler {
  schedule(callback: () => void): unknown;
  cancel(handle: unknown): void;
}

export interface EventCoalescerOptions<T> {
  flush(items: readonly T[]): void;
  scheduler: CoalescerScheduler;
  /** Flush synchronously once this many events are buffered. Defaults to 256. */
  maxBatch?: number;
  /** Flush synchronously once this many estimated bytes are buffered. Defaults to 1 MiB. */
  maxBytes?: number;
  /** Estimated serialized bytes per event; defaults to 1 (so `maxBytes` only matters when provided). */
  estimateBytes?: (item: T) => number;
}

export interface EventCoalescer<T> {
  push(item: T): void;
  flush(): void;
  clear(): void;
  readonly pending: number;
}

/** A scheduler backed by `setTimeout`; used by mobile (React Native) and tests. */
export function timeoutScheduler(delay: number): CoalescerScheduler {
  return {
    schedule(callback) {
      return setTimeout(callback, delay);
    },
    cancel(handle) {
      if (handle !== undefined && handle !== null) clearTimeout(handle as ReturnType<typeof setTimeout>);
    },
  };
}

/** A scheduler that runs the callback synchronously; used by tests and immediate mode. */
export const immediateScheduler: CoalescerScheduler = {
  schedule(callback) {
    callback();
    return undefined;
  },
  cancel() {
    // Nothing to cancel: the callback already ran.
  },
};

export function createEventCoalescer<T>(options: EventCoalescerOptions<T>): EventCoalescer<T> {
  const maxBatch = Math.max(1, Math.floor(options.maxBatch ?? 256));
  const maxBytes = Math.max(1, Math.floor(options.maxBytes ?? 1024 * 1024));
  const estimateBytes = options.estimateBytes ?? (() => 1);
  let items: T[] = [];
  let bytes = 0;
  let handle: unknown = null;
  let scheduled = false;

  const cancelScheduled = (): void => {
    if (!scheduled) return;
    scheduled = false;
    const current = handle;
    handle = null;
    options.scheduler.cancel(current);
  };

  const flush = (): void => {
    cancelScheduled();
    if (items.length === 0) return;
    const batch = items;
    items = [];
    bytes = 0;
    options.flush(batch);
  };

  return {
    push(item) {
      items.push(item);
      bytes += Math.max(0, estimateBytes(item));
      if (items.length >= maxBatch || bytes >= maxBytes) {
        flush();
        return;
      }
      if (!scheduled) {
        scheduled = true;
        handle = options.scheduler.schedule(flush);
      }
    },
    flush,
    clear() {
      cancelScheduled();
      items = [];
      bytes = 0;
    },
    get pending() {
      return items.length;
    },
  };
}
