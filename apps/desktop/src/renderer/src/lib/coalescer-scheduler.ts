import type { CoalescerScheduler } from '@agentgo/core/transcript';

interface SchedulerHandle {
  timer: ReturnType<typeof setTimeout> | null;
  raf: number | null;
}

/**
 * Flush on the next animation frame, with a timer fallback for background
 * windows where rAF is paused. Both callbacks are cancelled on flush.
 */
export function desktopCoalescerScheduler(fallback = 50): CoalescerScheduler {
  return {
    schedule(callback) {
      const handle: SchedulerHandle = { timer: null, raf: null };
      const run = (): void => {
        if (handle.timer !== null) {
          clearTimeout(handle.timer);
          handle.timer = null;
        }
        if (handle.raf !== null && typeof cancelAnimationFrame === 'function') {
          cancelAnimationFrame(handle.raf);
          handle.raf = null;
        }
        callback();
      };
      handle.timer = setTimeout(run, fallback);
      if (typeof requestAnimationFrame === 'function') {
        handle.raf = requestAnimationFrame(run);
      }
      return handle;
    },
    cancel(handle) {
      const value = handle as SchedulerHandle | null;
      if (value === null) return;
      if (value.timer !== null) clearTimeout(value.timer);
      if (value.raf !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(value.raf);
      }
      value.timer = null;
      value.raf = null;
    },
  };
}
