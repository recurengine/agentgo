import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type MutableRefObject,
} from 'react';
import type {
  LayoutChangeEvent,
  NativeScrollEvent,
  NativeSyntheticEvent,
  ScrollViewInstance,
} from 'react-native';
import {
  CHAT_SCROLL_BOTTOM_THRESHOLD_PX,
  isChatNearBottom,
} from '@agentgo/core/presentation';
import { virtualizationEnabled } from '../../platform/virtualization.js';

/** Load older history when the user scrolls within this distance of the top (dp). */
const SCROLL_TOP_THRESHOLD = CHAT_SCROLL_BOTTOM_THRESHOLD_PX;
/** Ignore sub-pixel/bounce offset jitter when deciding whether the user moved. */
const SCROLL_OFFSET_EPSILON = 1;
/** Ignore sub-pixel viewport height jitter when anchoring the bottom. */
const SCROLL_VIEWPORT_EPSILON = 1;

export interface OlderAnchor {
  offsetY: number;
  contentHeight: number | null;
}

export interface UseTranscriptScrollOptions {
  sessionId: string;
  tab: 'chat' | 'changes' | 'files';
  preview: unknown | null;
  hasOlder: boolean;
  olderLoading: boolean;
  olderError: string | null;
  /** 列表底部 footer（含底部内边距）的实测高度；未测量时为 null。 */
  footerHeight: number | null;
}

export interface TranscriptScrollController {
  messagesRef: MutableRefObject<ScrollViewInstance | null>;
  setMessagesRef: (node: unknown) => void;
  scrollToBottom: () => void;
  /** Immediate jump used after sending/steering and when switching sessions. */
  scrollToLatest: () => void;
  scrollMessagesTo: (offsetY: number) => void;
  rememberChatScroll: () => void;
  handleMessagesScroll: (event: NativeSyntheticEvent<NativeScrollEvent>) => void;
  /** User drag/momentum end: also retriggers older history at an unchanged top offset. */
  handleMessagesScrollEnd: (event: NativeSyntheticEvent<NativeScrollEvent>) => void;
  handleMessagesContentSizeChange: (width: number, height: number) => void;
  handleMessagesLayout: (event: LayoutChangeEvent) => void;
  showScrollToBottom: boolean;
  /** 内容不足一屏：虚拟列表从顶部排布，空白留在底部（与更早历史加载状态无关）。 */
  alignTranscriptTop: boolean;
  /** 当前会话/标签是否已完成内容高度与视口高度的适配测量。 */
  viewportFitMeasured: boolean;
  olderAnchorRef: MutableRefObject<OlderAnchor | null>;
  lastContentHeightRef: MutableRefObject<number | null>;
  scrollMetricsRef: MutableRefObject<{ offsetY: number } | null>;
  requestOlderRef: MutableRefObject<(() => void) | null>;
  /** Drop measurements that a now-unmounted transcript can no longer refresh. */
  resetMeasurements: () => void;
}

/**
 * Owns transcript scroll measurements, follow intent, the scroll-to-bottom
 * affordance and history auto-fill triggers. The screen only renders the
 * events and supplies whether older history is available.
 */
export function useTranscriptScroll({
  sessionId,
  tab,
  preview,
  hasOlder,
  olderLoading,
  olderError,
  footerHeight,
}: UseTranscriptScrollOptions): TranscriptScrollController {
  const messagesRef = useRef<ScrollViewInstance | null>(null);
  const setMessagesRef = useCallback((node: unknown): void => {
    messagesRef.current = node as ScrollViewInstance | null;
  }, []);
  const atBottomRef = useRef(true);
  const scrollMetricsRef = useRef<{ offsetY: number } | null>(null);
  const savedPreviewScrollRef = useRef<{ offsetY: number; atBottom: boolean } | null>(null);
  const messagesViewportHeightRef = useRef<number | null>(null);
  const olderAnchorRef = useRef<OlderAnchor | null>(null);
  const lastContentHeightRef = useRef<number | null>(null);
  const requestOlderRef = useRef<(() => void) | null>(null);
  const [showScrollToBottom, setShowScrollToBottom] = useState(false);
  const showScrollToBottomRef = useRef(false);
  const [viewportFitState, setViewportFitState] = useState<{
    sessionId: string;
    tab: 'chat' | 'changes' | 'files';
    contentHeight: number;
    viewportHeight: number;
  } | null>(null);
  const updateShowScrollToBottom = useCallback((next: boolean): void => {
    if (showScrollToBottomRef.current === next) return;
    showScrollToBottomRef.current = next;
    setShowScrollToBottom(next);
  }, []);

  const scrollMessagesTo = useCallback((offsetY: number): void => {
    const current = messagesRef.current as unknown as {
      scrollTo?: (params: { y: number; animated?: boolean }) => void;
      scrollToOffset?: (params: { offset: number; animated?: boolean }) => void;
    } | null;
    if (current === null) return;
    if (current.scrollTo !== undefined) current.scrollTo({ y: offsetY, animated: false });
    else current.scrollToOffset?.({ offset: offsetY, animated: false });
  }, []);

  const scrollToBottom = useCallback((): void => {
    atBottomRef.current = true;
    scrollMetricsRef.current = null;
    updateShowScrollToBottom(false);
    messagesRef.current?.scrollToEnd({ animated: true });
  }, [updateShowScrollToBottom]);

  const scrollToLatest = useCallback((): void => {
    atBottomRef.current = true;
    scrollMetricsRef.current = null;
    updateShowScrollToBottom(false);
    messagesRef.current?.scrollToEnd({ animated: false });
  }, [updateShowScrollToBottom]);

  const recordViewportMeasurement = useCallback(
    (contentHeight: number, viewportHeight: number): void => {
      setViewportFitState((previous) => {
        if (
          previous !== null &&
          previous.sessionId === sessionId &&
          previous.tab === tab &&
          previous.contentHeight === contentHeight &&
          previous.viewportHeight === viewportHeight
        ) {
          return previous;
        }
        return { sessionId, tab, contentHeight, viewportHeight };
      });
    },
    [sessionId, tab],
  );

  const resetMeasurements = useCallback((): void => {
    olderAnchorRef.current = null;
    lastContentHeightRef.current = null;
    messagesViewportHeightRef.current = null;
    setViewportFitState(null);
  }, []);

  // 最新一页不足一屏时列表无法滚动，上翻触发不存在；自动逐页补齐到可滚动
  // 或历史耗尽。失败后 olderError 非空，自动补齐停止，等待用户重试。
  const maybeAutoLoadOlder = useCallback((): void => {
    if (tab !== 'chat' || preview !== null) return;
    if (!hasOlder || olderLoading || olderError !== null) return;
    const contentHeight = lastContentHeightRef.current;
    const viewportHeight = messagesViewportHeightRef.current;
    if (contentHeight === null || viewportHeight === null) return;
    const bottomAdjustment = virtualizationEnabled() ? footerHeight : 0;
    if (bottomAdjustment === null) return;
    if (contentHeight > viewportHeight + bottomAdjustment + SCROLL_VIEWPORT_EPSILON) {
      return;
    }
    requestOlderRef.current?.();
  }, [hasOlder, olderLoading, olderError, tab, preview, footerHeight]);

  useEffect(() => {
    maybeAutoLoadOlder();
  }, [maybeAutoLoadOlder]);

  const applyScrollEvent = (
    event: NativeSyntheticEvent<NativeScrollEvent>,
    userGestureEnded: boolean,
  ): void => {
    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
    const previous = scrollMetricsRef.current;
    const offsetUnchanged =
      previous !== null &&
      Math.abs(contentOffset.y - previous.offsetY) <= SCROLL_OFFSET_EPSILON;
    // Content growth changes contentSize but not contentOffset; a layout-driven
    // scroll event must not clear the user's follow intent. Only an actual
    // position change (user drag or our own scrollToEnd) re-evaluates it.
    if (!offsetUnchanged) {
      const atBottom = isChatNearBottom({
        scrollTop: contentOffset.y,
        scrollHeight: contentSize.height,
        clientHeight: layoutMeasurement.height,
      });
      atBottomRef.current = atBottom;
      updateShowScrollToBottom(!atBottom);
    }
    scrollMetricsRef.current = { offsetY: contentOffset.y };
    lastContentHeightRef.current = contentSize.height;
    // Only a real position change near the top means the user scrolled up.
    // The first observed event (open/scrollToEnd) must not auto-load history;
    // short content that cannot scroll is filled by maybeAutoLoadOlder.
    // A user drag ending at an already-observed top offset still counts:
    // Android does not report negative offsets, so repeated pulls at the top
    // would otherwise never request the next older page.
    const atTop = contentOffset.y <= SCROLL_TOP_THRESHOLD;
    const canScroll = contentSize.height > layoutMeasurement.height;
    if (
      atTop &&
      canScroll &&
      ((!offsetUnchanged && previous !== null) || userGestureEnded)
    ) {
      requestOlderRef.current?.();
    }
  };

  const handleMessagesScroll = (event: NativeSyntheticEvent<NativeScrollEvent>): void => {
    applyScrollEvent(event, false);
  };

  const handleMessagesScrollEnd = (event: NativeSyntheticEvent<NativeScrollEvent>): void => {
    applyScrollEvent(event, true);
  };

  const anchorMessagesBottom = useCallback((): void => {
    if (atBottomRef.current) messagesRef.current?.scrollToEnd({ animated: false });
  }, []);

  const handleMessagesContentSizeChange = (_width: number, height: number): void => {
    lastContentHeightRef.current = height;
    const viewportHeight = messagesViewportHeightRef.current;
    if (viewportHeight !== null) {
      recordViewportMeasurement(height, viewportHeight);
    }
    maybeAutoLoadOlder();
    const anchor = olderAnchorRef.current;
    if (anchor !== null && !virtualizationEnabled()) {
      olderAnchorRef.current = null;
      const previousHeight = anchor.contentHeight;
      const delta = previousHeight === null ? 0 : Math.max(0, height - previousHeight);
      scrollMessagesTo(anchor.offsetY + delta);
      return;
    }
    anchorMessagesBottom();
    // Fabric reports the new content size to JS (this callback is the content
    // view's onLayout) during the shadow-tree commit, often before the pending
    // layout mount items are applied on the UI thread. Android executes queued
    // view commands before queued mount items, so the immediate scrollToEnd can
    // compute the bottom from the previous content height and become a no-op;
    // no further content-size event arrives to recover it. Re-anchor after the
    // next frame, when the new content height is in effect.
    requestAnimationFrame(anchorMessagesBottom);
  };

  const handleMessagesLayout = (event: LayoutChangeEvent): void => {
    const height = event.nativeEvent.layout.height;
    const previous = messagesViewportHeightRef.current;
    messagesViewportHeightRef.current = height;
    const contentHeight = lastContentHeightRef.current;
    if (contentHeight !== null) {
      recordViewportMeasurement(contentHeight, height);
    }
    maybeAutoLoadOlder();
    // First layout only establishes a baseline; opening/switching a session
    // already lands at the end via the effect below.
    if (previous === null || Math.abs(height - previous) <= SCROLL_VIEWPORT_EPSILON) return;
    // The keyboard opening or another composer/layout change alters the
    // viewport height without changing content size or offset.
    // Re-anchor the bottom so the latest content (e.g. the turn summary) is
    // not clipped and no down-then-up jump is visible.
    if (!atBottomRef.current) return;
    anchorMessagesBottom();
    // Android/Fabric can deliver onLayout before the native ScrollView has
    // applied its new frame; the immediate scrollToEnd then targets the old
    // viewport and is a no-op. Repeat after the next frame so the clipping
    // lasts at most one frame instead of until the next content update.
    requestAnimationFrame(anchorMessagesBottom);
  };

  const rememberChatScroll = useCallback((): void => {
    savedPreviewScrollRef.current = {
      offsetY: scrollMetricsRef.current?.offsetY ?? 0,
      atBottom: atBottomRef.current,
    };
  }, []);

  // Opening or switching chats lands on the latest message.
  useEffect(() => {
    atBottomRef.current = true;
    scrollMetricsRef.current = null;
    updateShowScrollToBottom(false);
    resetMeasurements();
    if (tab === 'chat') messagesRef.current?.scrollToEnd({ animated: false });
  }, [sessionId, tab, updateShowScrollToBottom, resetMeasurements]);

  // Closing a workspace preview returns to the same chat scroll position.
  useEffect(() => {
    if (preview !== null) {
      resetMeasurements();
      return;
    }
    const saved = savedPreviewScrollRef.current;
    if (saved === null) return;
    savedPreviewScrollRef.current = null;
    const restore = (): void => {
      if (saved.atBottom) messagesRef.current?.scrollToEnd({ animated: false });
      else scrollMessagesTo(saved.offsetY);
    };
    restore();
    requestAnimationFrame(restore);
  }, [preview, resetMeasurements, scrollMessagesTo]);

  const currentMeasurement =
    viewportFitState !== null &&
    viewportFitState.sessionId === sessionId &&
    viewportFitState.tab === tab
      ? viewportFitState
      : null;
  const usesBottomAdjustment = virtualizationEnabled();
  // 虚拟化列表在贴底渲染时会用顶部调整边距补齐视口高度，onContentSizeChange
  // 报出的高度因此恒为 viewport + footer；footer 高度已并入底部内边距。
  const bottomAdjustment = usesBottomAdjustment ? footerHeight : 0;
  const viewportFitMeasured =
    currentMeasurement !== null && bottomAdjustment !== null;
  const contentFitsViewport =
    currentMeasurement !== null &&
    bottomAdjustment !== null &&
    currentMeasurement.contentHeight <=
      currentMeasurement.viewportHeight +
        bottomAdjustment +
        SCROLL_VIEWPORT_EPSILON;
  // 对齐只取决于当前内容是否装得进视口。hasOlder / 加载状态在打开会话后会
  // 很快变化（缓存打开时 firstSeq 未知先为 true，随后网络 hydrate 纠正），
  // 不能让它引发已可见列表从贴底翻到顶部。
  const alignTranscriptTop = contentFitsViewport;

  return {
    messagesRef,
    setMessagesRef,
    scrollToBottom,
    scrollToLatest,
    scrollMessagesTo,
    rememberChatScroll,
    handleMessagesScroll,
    handleMessagesScrollEnd,
    handleMessagesContentSizeChange,
    handleMessagesLayout,
    showScrollToBottom,
    alignTranscriptTop,
    viewportFitMeasured,
    olderAnchorRef,
    lastContentHeightRef,
    scrollMetricsRef,
    requestOlderRef,
    resetMeasurements,
  };
}
