import { useMemo } from 'react';
import {
  buildRelativeTimeLabels,
  formatDateTime,
  type Language,
  type Messages,
  type RelativeTimeLabels,
} from '@agentgo/i18n';
import { useLanguage, useMessages } from '../lib/i18n.js';
import {
  agentBrand,
  agentMarkColor,
  agentMarkLabel,
  projectInitials,
  providerBrand,
  relativeTime as coreRelativeTime,
  type SessionStatusGroup,
} from '@agentgo/core/presentation';
import { AvailabilityState, Protocol, Route, type ModelAvailability } from '@agentgo/proto/daemon';
import type { Project } from '@agentgo/client/daemon';

import type { AgentAction } from '../agents/types.js';
import type { BrandIcon } from '@agentgo/core/presentation';
import type { UiSessionStatus } from '../lib/toolbar.js';

export function useRelativeTimeLabels(): RelativeTimeLabels {
  const language = useLanguage();
  const m = useMessages();
  return useMemo(
    () => buildRelativeTimeLabels(language, m.common.relativeTime),
    [language, m],
  );
}

export function relativeTime(at: number | bigint, labels: RelativeTimeLabels): string {
  return coreRelativeTime(at, labels);
}

export function statusLabel(status: string, m: Messages): string {
  const labels = m.common.sessionStatus;
  if (status === 'completed' || status === 'running' || status === 'pending' || status === 'ended') {
    return labels[status];
  }
  return status;
}

export function sessionStatusGroupLabel(group: SessionStatusGroup, m: Messages): string {
  return m.common.sessionStatus.groups[group];
}

export function agentActionLabel(
  action: AgentAction,
  agentName: string,
  m: Messages,
): string {
  const copy = m.desktop.agents.actions;
  const fill = (template: string): string => template.split('{name}').join(agentName);
  if (action.phase === 'queued') {
    if (action.kind === 'install') return fill(copy.queuedInstall);
    if (action.kind === 'reinstall') return fill(copy.queuedReinstall);
    return fill(copy.queuedUpgrade);
  }
  if (action.phase === 'verify') {
    if (action.kind === 'install') return copy.verifyingInstall;
    if (action.kind === 'reinstall') return copy.verifyingReinstall;
    return copy.verifyingUpgrade;
  }
  if (action.kind === 'install') return fill(copy.installing);
  if (action.kind === 'reinstall') return fill(copy.reinstalling);
  return fill(copy.upgrading);
}

export function agentActionShortLabel(action: AgentAction, m: Messages): string {
  const copy = m.desktop.agents.actions;
  if (action.phase === 'queued') return copy.shortQueued;
  if (action.phase === 'verify') return copy.shortVerifying;
  if (action.kind === 'install') return copy.shortInstalling;
  if (action.kind === 'reinstall') return copy.shortReinstalling;
  return copy.shortUpgrading;
}

function BrandGlyph({
  icon,
  className,
}: {
  icon: BrandIcon;
  className: string;
}): React.ReactElement {
  return (
    <svg className={className} viewBox={icon.viewBox} aria-hidden="true" focusable="false">
      {icon.paths.map((path, index) => (
        <path
          // Path order is stable in the generated data.
          key={index}
          d={path.d}
          fill="currentColor"
          fillRule={path.fillRule}
          clipRule={path.clipRule}
          opacity={path.opacity}
          fillOpacity={path.fillOpacity}
        />
      ))}
    </svg>
  );
}

export function AgentMark({
  agentId,
  size,
  label,
}: {
  agentId: string;
  size?: 'sm' | 'lg';
  label?: string;
}): React.ReactElement {
  const brand = agentBrand(agentId);
  const tint = agentMarkColor(agentId);
  return (
    <span
      className={`agent-mark${size === undefined ? '' : ` ${size}`}${tint === null ? ' is-fallback' : ''}`}
      style={{ '--agent': tint ?? 'var(--text-2)' } as React.CSSProperties}
      title={label ?? agentId}
      aria-hidden="true"
      data-brand={brand?.key}
    >
      {brand === null ? agentMarkLabel(agentId) : <BrandGlyph icon={brand} className="brand-ic" />}
    </span>
  );
}

export function ProviderMark({
  providerId,
  name,
  presetId,
  size,
}: {
  providerId: string;
  name: string;
  presetId?: string;
  size?: 'sm';
}): React.ReactElement {
  const brand = providerBrand({ presetId, providerId });
  const tint = brand?.color ?? 'var(--text)';
  return (
    <span
      className={`provider-logo${size === undefined ? '' : ` ${size}`}`}
      style={{ '--pl': tint } as React.CSSProperties}
      title={name}
      aria-hidden="true"
      data-brand={brand?.key}
    >
      {brand === null ? projectInitials(name) : <BrandGlyph icon={brand} className="brand-ic" />}
    </span>
  );
}

export function ProjectMark({ project }: { project: Project }): React.ReactElement {
  return (
    <span
      className="project-mark"
      style={{ '--project': 'var(--text-2)' } as React.CSSProperties}
    >
      {projectInitials(project.name)}
    </span>
  );
}

export function StatusChip({ status }: { status: string }): React.ReactElement {
  const m = useMessages();
  return (
    <span className={`status-chip rc-${status}`}>
      <span className={`dot dot-${status}`} />
      {statusLabel(status, m)}
    </span>
  );
}

export function formatAbsoluteTime(at: bigint, language: Language): string {
  return formatDateTime(at, language, {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export function projectStatusLabel(status: number): UiSessionStatus {
  if (status === 2) return 'running';
  if (status === 3) return 'pending';
  if (status === 4) return 'ended';
  return 'completed';
}

export function protocolName(protocol: Protocol): string {
  if (protocol === Protocol.ANTHROPIC_MESSAGES) return 'Anthropic Messages';
  if (protocol === Protocol.GEMINI_GENERATE_CONTENT) return 'Gemini generateContent';
  if (protocol === Protocol.OPENAI_CHAT) return 'OpenAI Chat';
  if (protocol === Protocol.OPENAI_RESPONSES) return 'OpenAI Responses';
  return 'unknown';
}

export function routeName(route: ModelAvailability['route']): string {
  switch (route) {
    case Route.NATIVE:
      return 'native';
    case Route.GATEWAY:
      return 'gateway';
    default:
      return 'unavailable';
  }
}

export function stateName(state: AvailabilityState): string {
  if (state === AvailabilityState.AVAILABLE) return 'available';
  if (state === AvailabilityState.DEGRADED) return 'degraded';
  return 'unavailable';
}
