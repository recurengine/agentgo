import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
  type ReactNode,
  type RefObject,
} from 'react';
import { useVirtualizer, type VirtualItem } from '@tanstack/react-virtual';
import { transcriptEntryKey, type TranscriptEntry } from '@agentgo/core/transcript';

export { transcriptEntryKey };

/** Measurements survive tab switches so returning to chat restores the same offset. */
const measurementCache = new Map<string, VirtualItem[]>();

function initialMeasurements(
  sessionId: string,
  entries: readonly TranscriptEntry[],
): VirtualItem[] | undefined {
  const cached = measurementCache.get(sessionId);
  if (cached === undefined || cached.length === 0) return undefined;
  for (const item of cached) {
    const entry = entries[item.index];
    if (entry === undefined || transcriptEntryKey(entry) !== item.key) return undefined;
  }
  return cached;
}

export function VirtualTranscript({
  entries,
  sessionId,
  scrollRef,
  stickToBottomRef,
  lastScrollTopRef,
  renderEntry,
}: {
  entries: readonly TranscriptEntry[];
  sessionId: string;
  scrollRef: RefObject<HTMLDivElement | null>;
  stickToBottomRef: RefObject<boolean>;
  lastScrollTopRef: MutableRefObject<number>;
  renderEntry: (entry: TranscriptEntry) => ReactNode;
}) {
  const innerRef = useRef<HTMLDivElement | null>(null);
  const [scrollElement, setScrollElement] = useState<HTMLDivElement | null>(null);
  const [scrollMargin, setScrollMargin] = useState(0);
  useEffect(() => {
    setScrollElement(scrollRef.current);
  }, [scrollRef]);
  const cached = useMemo(
    () => initialMeasurements(sessionId, entries),
    // The cache is only read when the virtual list mounts for this session.
    [sessionId],
  );
  const virtualizer = useVirtualizer({
    count: entries.length,
    getScrollElement: () => scrollElement,
    estimateSize: () => 120,
    overscan: 8,
    getItemKey: (index) => {
      const entry = entries[index];
      return entry === undefined ? index : transcriptEntryKey(entry);
    },
    ...(cached === undefined ? {} : { initialMeasurementsCache: cached }),
    scrollMargin,
  });
  const virtualizerRef = useRef(virtualizer);
  virtualizerRef.current = virtualizer;

  useLayoutEffect(() => {
    const inner = innerRef.current;
    const scroll = scrollElement;
    if (inner === null || scroll === null) return;
    const top =
      inner.getBoundingClientRect().top - scroll.getBoundingClientRect().top + scroll.scrollTop;
    if (top !== scrollMargin) setScrollMargin(top);
  }, [scrollElement, scrollMargin]);

  const totalSize = virtualizer.getTotalSize();
  // Re-anchor after measurements change while following the bottom. The
  // existing scrollTop=scrollHeight logic stays in the host hook for parity.
  useLayoutEffect(() => {
    if (!stickToBottomRef.current) return;
    const element = scrollRef.current;
    if (element === null) return;
    element.scrollTop = element.scrollHeight;
    lastScrollTopRef.current = element.scrollTop;
  }, [
    entries,
    lastScrollTopRef,
    scrollElement,
    stickToBottomRef,
    scrollRef,
    totalSize,
  ]);

  useEffect(() => {
    return () => {
      measurementCache.set(sessionId, [...virtualizerRef.current.measurementsCache]);
    };
  }, [sessionId]);

  return (
    <div
      ref={innerRef}
      className="messages-virtual-list"
      data-testid="messages-virtual-list"
      style={{ height: totalSize, position: 'relative' }}
    >
      {virtualizer.getVirtualItems().map((virtualRow) => {
        const entry = entries[virtualRow.index];
        if (entry === undefined) return null;
        return (
          <div
            key={virtualRow.key}
            data-index={virtualRow.index}
            ref={virtualizer.measureElement}
            style={{
              position: 'absolute',
              top: 0,
              left: 0,
              width: '100%',
              // Mirrors the 2px gap the full list gets from flex layout.
              paddingBottom: virtualRow.index === entries.length - 1 ? 0 : 2,
              transform: `translateY(${virtualRow.start - scrollMargin}px)`,
            }}
          >
            {renderEntry(entry)}
          </div>
        );
      })}
    </div>
  );
}
