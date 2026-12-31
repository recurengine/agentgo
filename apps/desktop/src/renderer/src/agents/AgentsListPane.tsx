import type { ReactElement } from 'react';
import { fillTemplate } from '@agentgo/i18n';
import { useMessages } from '../lib/i18n.js';
import { Icon } from '../shell/icons.js';
import { AgentMark, agentActionShortLabel } from '../shell/labels.js';
import type { AgentAction } from './types.js';
import type { AgentsViewState } from './types.js';

export interface AgentsListPaneProps extends AgentsViewState {
  onSelect: (id: string) => void;
}

function agentStatusChip(action: AgentAction): ReactElement {
  const m = useMessages();
  return (
    <span className={action.phase === 'queued' ? 'status-chip' : 'status-chip rc-running'}>
      {action.phase === 'queued' ? (
        <Icon name="clock" className="ic-sm" />
      ) : (
        <span className="agent-spinner" aria-hidden="true" />
      )}
      {agentActionShortLabel(action, m)}
    </span>
  );
}

export function AgentsListPane({
  agents,
  agentId,
  viewedAgentId,
  agentActions,
  onSelect,
}: AgentsListPaneProps): ReactElement {
  const copy = useMessages().desktop.agents;
  const installedAgents = agents.filter((agent) => agent.installed);
  const availableAgents = agents.filter((agent) => !agent.installed);
  return (
          <div className="pane-scroll">
            {installedAgents.length > 0 && (
              <div className="group-label">
                {copy.installed}
                <span className="count">{installedAgents.length}</span>
              </div>
            )}
            {installedAgents.map((agent) => {
              const action = agentActions.find((item) => item.id === agent.id);
              return (
                <button
                  key={agent.id}
                  type="button"
                  className={
                    (viewedAgentId ?? agentId) === agent.id ? 'list-item is-active' : 'list-item'
                  }
                  data-testid={`agent-item-${agent.id}`}
                  onClick={() => onSelect(agent.id)}
                >
                  <AgentMark agentId={agent.id} />
                  <div className="li-main">
                    <div className="li-title truncate">{agent.name}</div>
                    <div className="li-sub">
                      <span>{agent.version || copy.versionUnknown}</span>
                    </div>
                  </div>
                  <span className="li-status">
                    {action !== undefined ? (
                      agentStatusChip(action)
                    ) : agent.updateAvailable ? (
                      <span className="tag tag-accent">{copy.upgradable}</span>
                    ) : (
                      <span className="status-chip rc-running">
                        <span className="dot dot-running" />
                        {copy.connected}
                      </span>
                    )}
                  </span>
                </button>
              );
            })}
            {availableAgents.length > 0 && (
              <div className="group-label">
                {copy.notInstalled}
                <span className="count">{availableAgents.length}</span>
              </div>
            )}
            {availableAgents.map((agent) => {
              const action = agentActions.find((item) => item.id === agent.id);
              return (
                <button
                  key={agent.id}
                  type="button"
                  className={
                    (viewedAgentId ?? agentId) === agent.id ? 'list-item is-active' : 'list-item'
                  }
                  data-testid={`agent-item-${agent.id}`}
                  onClick={() => onSelect(agent.id)}
                >
                  <AgentMark agentId={agent.id} />
                  <div className="li-main">
                    <div className="li-title truncate">{agent.name}</div>
                    <div className="li-sub">
                      <span>{fillTemplate(copy.latest, { version: agent.latestVersion || copy.unchecked })}</span>
                    </div>
                  </div>
                  <span className="li-status">
                    {action !== undefined ? (
                      agentStatusChip(action)
                    ) : (
                      <span className="tag">{copy.notInstalled}</span>
                    )}
                  </span>
                </button>
              );
            })}
          </div>
  );
}
