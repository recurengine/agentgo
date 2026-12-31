import { useEffect, useRef } from 'react';
import { isCommandStatusRetryable } from '@agentgo/core/agent-command';
import type { AgentCommand } from '@agentgo/core/agent-command';
import type { SlashCommandsStatus } from '../lib/slash-command';

export interface CommandMenuProps {
  items: readonly AgentCommand[];
  selected: number;
  status: SlashCommandsStatus;
  code?: string;
  detail?: string;
  agentId: string;
  labels: Record<string, string>;
  onSelect(command: AgentCommand): void;
  onHover(index: number): void;
  onRetry(): void;
}

function statusText(
  status: SlashCommandsStatus,
  code: string | undefined,
  agentId: string,
  labels: Record<string, string>,
): string {
  switch (status) {
    case 'idle':
    case 'loading':
      return labels.loading ?? 'Loading commands…';
    case 'unsupported':
      return labels.unsupported ?? 'This agent does not support slash commands';
    case 'unavailable':
      switch (code) {
        case 'turn_running':
          return labels.turnRunning ?? 'Available after this turn';
        case 'session_ended':
          return labels.sessionEnded ?? 'Session ended';
        case 'probe_requires_turn':
          return labels.requiresTurn ?? 'Available after a normal message is sent';
        case 'commands_not_announced':
          return labels.notAnnounced ?? 'This agent has not announced any commands yet';
        case 'probe_disabled':
          return labels.probeDisabled ?? 'Command probing is disabled';
        case 'model_unavailable':
          return labels.modelUnavailable ?? 'The current model is unavailable';
        case 'model_retired':
          return labels.modelRetired ?? 'The current model is no longer available';
        case 'credential_missing':
          return labels.credentialMissing ?? 'Provider credentials are missing or unusable';
        case 'command_probe_timeout':
          return labels.commandProbeTimeout ?? 'Command probe timed out; try again';
        case 'worker_unavailable':
        case 'worker_not_open':
        case 'worker_closed':
        case 'session_not_open':
        case 'remote_timeout':
          return labels.workerUnavailable ?? 'The session runtime is unavailable; try again';
        case 'agent_no_endpoint_override':
          return (
            labels.endpointOverride ??
            'Project settings override the agent endpoint, so commands cannot be probed'
          );
        default:
          return labels.unavailable ?? 'Commands are temporarily unavailable';
      }
    case 'error':
      if (code === 'unauthenticated') {
        return labels.unauthenticated ?? 'Sign in to this agent first';
      }
      if (code === 'timeout' || code === 'command_probe_timeout') {
        return labels.timeout ?? 'Command probe timed out; try again';
      }
      return labels.error ?? 'Failed to load commands';
    case 'ready':
    default:
      return agentId === 'codex'
        ? labels.codexHint ?? labels.empty ?? 'No commands'
        : labels.empty ?? 'This agent provides no slash commands';
  }
}

export function CommandMenu({
  items,
  selected,
  status,
  code,
  detail,
  agentId,
  labels,
  onSelect,
  onHover,
  onRetry,
}: CommandMenuProps): React.ReactElement {
  const selectedRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    selectedRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [selected]);

  return (
    <div
      className="command-menu"
      id="slash-command-menu"
      role="listbox"
      data-testid="command-menu"
      onMouseDown={(event) => event.preventDefault()}
    >
      {items.length > 0 ? (
        <div className="command-menu-list">
          {items.map((command, index) => (
            <div
              key={command.name}
              id={`slash-command-option-${index}`}
              role="option"
              aria-selected={index === selected}
              tabIndex={-1}
              className={`command-item${index === selected ? ' is-selected' : ''}`}
              data-testid={`command-item-${command.name}`}
              ref={index === selected ? selectedRef : undefined}
              onMouseEnter={() => onHover(index)}
              onClick={() => onSelect(command)}
            >
              <span className="command-name">/{command.name}</span>
              {command.argumentHint !== undefined && (
                <span className="command-hint">{command.argumentHint}</span>
              )}
              {command.description.length > 0 && (
                <span className="command-desc">{command.description}</span>
              )}
            </div>
          ))}
        </div>
      ) : (
        <div className="command-status" role="status" aria-live="polite">
          <span>{statusText(status, code, agentId, labels)}</span>
          {isCommandStatusRetryable(status, code) && (
            <button
              type="button"
              className="command-retry"
              onClick={onRetry}
              data-testid="command-retry"
            >
              {labels.retry ?? 'Retry'}
            </button>
          )}
          {detail !== undefined && status === 'error' && (
            <span className="command-detail">{detail}</span>
          )}
        </div>
      )}
      {items.length > 0 && (
        <div className="command-footer">{labels.keyboardHint ?? '↑↓ select · ↵ insert'}</div>
      )}
    </div>
  );
}
