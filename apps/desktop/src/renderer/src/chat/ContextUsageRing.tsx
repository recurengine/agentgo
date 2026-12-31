import { useState } from 'react';
import {
  contextUsageLevel,
  contextUsagePercent,
  fillTemplate,
  formatTokenCount,
  type ContextWindowUsage,
} from '@agentgo/core/transcript';
import type { Messages } from '@agentgo/i18n';

const RADIUS = 9;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

export function ContextUsageRing({
  usage,
  modelLabel,
  labels,
}: {
  usage: ContextWindowUsage | null;
  modelLabel: string;
  labels: Messages['chat'];
}) {
  const [hovered, setHovered] = useState(false);
  if (usage === null) return null;
  const percent = contextUsagePercent(usage);
  const level = contextUsageLevel(percent);
  const arc = (CIRCUMFERENCE * percent) / 100;
  const overflow = usage.usedTokens > usage.windowTokens;

  return (
    <div
      className={`context-usage is-${level}`}
      data-testid="context-usage"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <button
        type="button"
        className="context-usage-button"
        data-testid="context-usage-ring"
        aria-label={`${labels.contextUsage}: ${percent}%`}
      >
        <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
          <circle className="context-usage-track" cx="12" cy="12" r={RADIUS} />
          <circle
            className="context-usage-arc"
            cx="12"
            cy="12"
            r={RADIUS}
            strokeDasharray={`${arc} ${CIRCUMFERENCE - arc}`}
            transform="rotate(-90 12 12)"
          />
        </svg>
      </button>
      {hovered && (
        <div className="context-usage-popover" role="tooltip" data-testid="context-usage-details">
          <div className="context-usage-title">
            {labels.contextUsage} · {percent}%
          </div>
          <div>
            {fillTemplate(labels.contextUsageUsed, {
              used: formatTokenCount(usage.usedTokens),
              window: formatTokenCount(usage.windowTokens),
            })}
          </div>
          <div>
            {fillTemplate(labels.contextUsageRemaining, {
              remaining: formatTokenCount(
                Math.max(0, usage.windowTokens - usage.usedTokens),
              ),
            })}
          </div>
          <div>
            {labels.contextUsageModel}: {modelLabel}
          </div>
          {(percent >= 85 || overflow) && (
            <div className="context-usage-hint">
              {overflow ? labels.contextUsageOverflow : labels.contextUsageCompactHint}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
