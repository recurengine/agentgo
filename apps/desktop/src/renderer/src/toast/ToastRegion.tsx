import { useEffect, useRef, useState, type ReactElement } from 'react';
import { ErrorNotice } from '../shell/error-notice.js';
import type { ToastItem } from './use-toasts.js';

export const TOAST_DURATION_MS = 4000;
export const ERROR_TOAST_DURATION_MS = 8000;

function ToastItemView({
  toast,
  duration,
  onDismiss,
}: {
  toast: ToastItem;
  duration: number;
  onDismiss: (id: number) => void;
}): ReactElement {
  const isError = toast.tone === 'error';
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const paused = isError && (hovered || focused || expanded);
  const remainingRef = useRef(duration);
  const startedAtRef = useRef<number | null>(null);

  useEffect(() => {
    if (paused) return undefined;
    const remaining = remainingRef.current;
    if (remaining <= 0) return undefined;
    startedAtRef.current = Date.now();
    const timer = window.setTimeout(() => {
      remainingRef.current = 0;
      startedAtRef.current = null;
      onDismiss(toast.id);
    }, remaining);
    return () => {
      window.clearTimeout(timer);
      if (startedAtRef.current !== null) {
        remainingRef.current = Math.max(
          0,
          remainingRef.current - (Date.now() - startedAtRef.current),
        );
        startedAtRef.current = null;
      }
    };
  }, [onDismiss, paused, toast.id]);

  if (toast.tone === 'error') {
    return (
      <div
        className="toast toast--error"
        data-testid="toast"
        onPointerEnter={() => setHovered(true)}
        onPointerLeave={() => setHovered(false)}
        onFocus={() => setFocused(true)}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
            setFocused(false);
          }
        }}
      >
        <ErrorNotice
          error={toast.error}
          testID="toast-error"
          onExpandedChange={setExpanded}
        />
      </div>
    );
  }

  return (
    <div className="toast" data-testid="toast">
      {toast.message}
    </div>
  );
}

export function ToastRegion({
  toasts,
  onDismiss,
  duration = TOAST_DURATION_MS,
  errorDuration = ERROR_TOAST_DURATION_MS,
}: {
  toasts: ToastItem[];
  onDismiss: (id: number) => void;
  duration?: number;
  errorDuration?: number;
}): ReactElement {
  return (
    <div
      className="toast-region"
      data-testid="toast-region"
      role="status"
      aria-live="polite"
      aria-atomic="false"
    >
      {toasts.map((toast) => (
        <ToastItemView
          key={toast.id}
          toast={toast}
          duration={toast.tone === 'error' ? errorDuration : duration}
          onDismiss={onDismiss}
        />
      ))}
    </div>
  );
}
