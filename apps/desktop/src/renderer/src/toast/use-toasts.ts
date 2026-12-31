import { useCallback, useRef, useState } from 'react';

export type ToastItem =
  | { id: number; tone: 'message'; message: string }
  | { id: number; tone: 'error'; error: unknown };

export interface UseToastsResult {
  toasts: ToastItem[];
  pushToast(message: string): void;
  pushErrorToast(error: unknown): void;
  dismissToast(id: number): void;
}

function errorText(error: unknown): string {
  if (typeof error === 'string') return error;
  if (
    typeof error === 'object' &&
    error !== null &&
    typeof (error as { message?: unknown }).message === 'string'
  ) {
    return (error as { message: string }).message;
  }
  return String(error);
}

function toastKey(item: ToastItem): string {
  return item.tone === 'message' ? item.message : errorText(item.error);
}

/** State for transient desktop toasts. Timers live in the rendered items. */
export function useToasts(max = 3): UseToastsResult {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const nextId = useRef(0);

  const push = useCallback(
    (build: (id: number) => ToastItem): void => {
      nextId.current += 1;
      const next = build(nextId.current);
      const key = toastKey(next);
      setToasts((previous) =>
        [next, ...previous.filter((item) => toastKey(item) !== key)].slice(0, max),
      );
    },
    [max],
  );

  const pushToast = useCallback(
    (message: string): void => {
      push((id) => ({ id, tone: 'message', message }));
    },
    [push],
  );

  const pushErrorToast = useCallback(
    (error: unknown): void => {
      push((id) => ({ id, tone: 'error', error }));
    },
    [push],
  );

  const dismissToast = useCallback((id: number): void => {
    setToasts((previous) => previous.filter((item) => item.id !== id));
  }, []);

  return { toasts, pushToast, pushErrorToast, dismissToast };
}
