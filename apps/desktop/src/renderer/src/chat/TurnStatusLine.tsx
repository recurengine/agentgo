import { memo, useEffect, useState } from 'react';
import type {
  LiveTurnUsage,
  TranscriptItem,
  TurnSummary,
} from '@agentgo/core/transcript';
import {
  currentRunningStatus,
  fillTemplate,
  formatDuration,
  formatTokenCount,
  runningStatusMeta,
} from '@agentgo/core/transcript';
import type { TranscriptLabels } from './labels.js';

const SPINNER_FRAMES = ['✻', '✶', '✳', '✢', '·', '✢', '✳', '✶', '✻', '✽'] as const;
const SPINNER_FRAME_MS = 120;

export const TurnSummaryLine = memo(function TurnSummaryLine({
  summary,
  labels,
}: {
  summary: TurnSummary;
  labels: TranscriptLabels;
}) {
  const parts: string[] = [];
  if (summary.duration !== undefined) {
    parts.push(
      fillTemplate(labels.workedFor, { duration: formatDuration(summary.duration) }),
    );
  }
  if (summary.totalTokens !== undefined) {
    parts.push(fillTemplate(labels.tokens, { tokens: formatTokenCount(summary.totalTokens) }));
  }
  if (parts.length === 0) return null;
  return (
    <div
      className="transcript-turn-summary"
      data-testid={`turn-summary-${summary.turnId}`}
    >
      <span className="transcript-marker">✻</span>
      <span>{parts.join(' · ')}</span>
    </div>
  );
});

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(
    () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false,
  );
  useEffect(() => {
    const media = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    if (media === undefined) return;
    const onChange = (): void => setReduced(media.matches);
    onChange();
    media.addEventListener?.('change', onChange);
    return () => media.removeEventListener?.('change', onChange);
  }, []);
  return reduced;
}

function useSpinnerFrame(): string {
  const reduced = usePrefersReducedMotion();
  const [frame, setFrame] = useState(0);
  useEffect(() => {
    if (reduced) {
      setFrame(0);
      return;
    }
    const timer = window.setInterval(
      () => setFrame((current) => (current + 1) % SPINNER_FRAMES.length),
      SPINNER_FRAME_MS,
    );
    return () => window.clearInterval(timer);
  }, [reduced]);
  return SPINNER_FRAMES[frame] ?? SPINNER_FRAMES[0];
}

function useElapsed(startedAt: number | null): number | undefined {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (startedAt === null) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [startedAt]);
  return startedAt === null ? undefined : Math.max(0, now - startedAt);
}

export const RunningLine = memo(function RunningLine({
  items,
  activeTurnId,
  streamingId,
  activeTurnStartedAt,
  liveUsage,
  labels,
}: {
  items: readonly TranscriptItem[];
  activeTurnId: string | null;
  streamingId: string | null;
  activeTurnStartedAt: number | null;
  liveUsage: LiveTurnUsage | null;
  labels: TranscriptLabels;
}) {
  const elapsed = useElapsed(activeTurnStartedAt);
  const frame = useSpinnerFrame();
  const status = currentRunningStatus(items, activeTurnId, streamingId);
  const outputTokens =
    liveUsage !== null && liveUsage.turnId === activeTurnId
      ? liveUsage.outputTokens
      : undefined;
  const meta = runningStatusMeta(
    status,
    {
      ...(elapsed === undefined ? {} : { elapsed }),
      ...(outputTokens === undefined ? {} : { outputTokens }),
    },
    labels,
  );
  return (
    <div className="transcript-running" data-testid="running-line" role="status">
      <span className="transcript-marker transcript-running-star" aria-hidden="true">
        {frame}
      </span>
      <div className="transcript-running-head">
        <span className="transcript-running-text">{labels.runningStatusLabel}</span>
        {meta !== undefined && <span className="transcript-running-meta">({meta})</span>}
      </div>
    </div>
  );
});
