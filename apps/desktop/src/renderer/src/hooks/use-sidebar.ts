import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MutableRefObject,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { DEFAULT_SIDEBAR_WIDTH, clampSidebarWidth } from '../shell/layout.js';

export interface UseSidebarOptions {
  /** Persisted width from settings at mount. */
  initialWidth: number | null;
  persistWidth: (width: number | null) => void;
}

export interface SidebarController {
  appRef: MutableRefObject<HTMLDivElement | null>;
  sidebarWidth: number | null;
  onResizerPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onResizerPointerMove: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onResizerPointerUp: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onResizerPointerCancel: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onResizerKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => void;
  onResizerDoubleClick: () => void;
}

/**
 * Owns the sidebar width, CSS variable and pointer/keyboard resizing.
 */
export function useSidebar({
  initialWidth,
  persistWidth,
}: UseSidebarOptions): SidebarController {
  const appRef = useRef<HTMLDivElement | null>(null);
  const resizeStateRef = useRef<{
    pointerId: number;
    startX: number;
    startWidth: number;
    width: number;
  } | null>(null);
  const persistedSidebarWidthRef = useRef<number | null>(initialWidth);
  const [sidebarWidth, setSidebarWidth] = useState<number | null>(() =>
    initialWidth === null ? null : clampSidebarWidth(initialWidth),
  );

  useLayoutEffect(() => {
    const app = appRef.current;
    if (app === null) return;
    if (sidebarWidth === null) app.style.removeProperty('--sidebar-w');
    else app.style.setProperty('--sidebar-w', `${sidebarWidth}px`);
  }, [sidebarWidth]);

  useEffect(() => {
    if (persistedSidebarWidthRef.current === sidebarWidth) return;
    persistedSidebarWidthRef.current = sidebarWidth;
    persistWidth(sidebarWidth);
  }, [sidebarWidth]);

  useEffect(() => {
    const onResize = (): void => {
      setSidebarWidth((current) =>
        current === null ? null : clampSidebarWidth(current),
      );
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => () => document.body.classList.remove('is-resizing-pane'), []);

  const readSidebarWidth = (): number => {
    const app = appRef.current;
    const raw = app === null ? '' : getComputedStyle(app).getPropertyValue('--sidebar-w');
    const parsed = Number.parseFloat(raw);
    return Number.isFinite(parsed) ? parsed : DEFAULT_SIDEBAR_WIDTH;
  };

  const onResizerPointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return;
    const startWidth = readSidebarWidth();
    resizeStateRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startWidth,
      width: startWidth,
    };
    if (typeof event.currentTarget.setPointerCapture === 'function') {
      event.currentTarget.setPointerCapture(event.pointerId);
    }
    document.body.classList.add('is-resizing-pane');
  };

  const onResizerPointerMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const state = resizeStateRef.current;
    if (state === null) return;
    const width = clampSidebarWidth(state.startWidth + event.clientX - state.startX);
    state.width = width;
    appRef.current?.style.setProperty('--sidebar-w', `${width}px`);
  };

  const endResize = (
    event: ReactPointerEvent<HTMLDivElement>,
    cancelled = false,
  ): void => {
    const state = resizeStateRef.current;
    if (state === null) return;
    resizeStateRef.current = null;
    document.body.classList.remove('is-resizing-pane');
    if (typeof event.currentTarget.releasePointerCapture === 'function') {
      try {
        event.currentTarget.releasePointerCapture(state.pointerId);
      } catch {
        // Pointer capture may already be released by the browser.
      }
    }
    const width = cancelled
      ? state.width
      : clampSidebarWidth(state.startWidth + event.clientX - state.startX);
    setSidebarWidth(width);
  };

  const onResizerKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const step = event.shiftKey ? 24 : 8;
    const direction = event.key === 'ArrowRight' ? 1 : -1;
    setSidebarWidth(clampSidebarWidth(readSidebarWidth() + direction * step));
  };

  return {
    appRef,
    sidebarWidth,
    onResizerPointerDown,
    onResizerPointerMove,
    onResizerPointerUp: (event) => endResize(event),
    onResizerPointerCancel: (event) => endResize(event, true),
    onResizerKeyDown,
    onResizerDoubleClick: () => setSidebarWidth(null),
  };
}
