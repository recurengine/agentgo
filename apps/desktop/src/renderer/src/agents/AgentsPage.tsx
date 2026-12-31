import type { ReactElement } from 'react';
import { useMessages } from '../lib/i18n.js';
import type { Session } from '@agentgo/client/daemon';
import { loginStatusLabel } from '../lib/agent-status.js';
import { Icon } from '../shell/icons.js';
import { agentActionLabel } from '../shell/labels.js';
import type { AgentsViewState } from './types.js';

export interface AgentsPageProps extends AgentsViewState {
  sessions: readonly Session[];
  makeDefaultAgent: (value: string) => void;
  detectAgents: () => Promise<void>;
  installAgent: (id: string) => void;
  upgradeAgent: (id: string) => void;
  reinstallAgent: (id: string) => void;
}

export function AgentsPage({
  agents,
  agentId,
  viewedAgentId,
  agentActions,
  sessions,
  makeDefaultAgent,
  detectAgents,
  installAgent,
  upgradeAgent,
  reinstallAgent,
}: AgentsPageProps): ReactElement {
  const m = useMessages();
  const copy = m.desktop.agents;
  const installedAgents = agents.filter((agent) => agent.installed);
  return (
          <section data-testid="agents-page" className="session-view">
            <div className="detail-scroll">
              <div className="settings-wrap">
                {(() => {
                  const agent =
                    agents.find((item) => item.id === (viewedAgentId ?? agentId)) ??
                    installedAgents[0] ??
                    agents[0];
                  if (agent === undefined) {
                    return (
                      <div className="empty-state">
                        <div className="empty-icon">
                          <Icon name="agents" />
                        </div>
                        <div className="empty-title">{copy.empty}</div>
                      </div>
                    );
                  }
                  const isDefault = agent.isDefault;
                  const action = agentActions.find((item) => item.id === agent.id) ?? null;
                  const queued = action?.phase === 'queued';
                  const installing = action !== null && action.kind === 'install';
                  const upgrading = action !== null && action.kind === 'upgrade';
                  const reinstalling = action !== null && action.kind === 'reinstall';
                  return (
                    <>
                      <div data-testid={`agent-${agent.id}`}>
                      <div
                        className="settings-group-head"
                      >
                        <h2 className="settings-group-title">{agent.name}</h2>
                        <p className="settings-group-desc">
                          {agent.inboundProtocol} · {agent.switchMode}
                          {agent.installed ? '' : ` · ${copy.notInstalled}`}
                        </p>
                      </div>
                      <div className="settings-block">
                        <div className="setting-card">
                          <div className="setting-row">
                            <div className="setting-main">
                              <div className="setting-label">{copy.connectionStatus}</div>
                            </div>
                            <div className="setting-control">
                              <span
                                className={
                                  agent.installed ? 'tag tag-ok' : 'tag tag-warn'
                                }
                              >
                                {agent.installed ? copy.connected : copy.notInstalled}
                              </span>
                            </div>
                          </div>
                          <div className="setting-row">
                            <div className="setting-main">
                              <div className="setting-label">{copy.currentVersion}</div>
                            </div>
                            <div className="setting-control">
                              {agent.version || '—'}
                            </div>
                          </div>
                          <div className="setting-row">
                            <div className="setting-main">
                              <div className="setting-label">{copy.latestVersion}</div>
                              {action !== null && (
                                <div
                                  className="setting-desc agent-progress"
                                  data-testid="agent-progress"
                                  role="status"
                                  aria-live="polite"
                                >
                                  {agentActionLabel(action, agent.name, m)}
                                </div>
                              )}
                            </div>
                            <div className="setting-control">
                              {agent.latestVersion || copy.unchecked}
                              {agent.installed ? (
                                agent.version === '' ? (
                                  <button
                                    type="button"
                                    className="btn btn-primary btn-sm"
                                    data-testid={`reinstall-${agent.id}`}
                                    disabled={action !== null}
                                    onClick={() => void reinstallAgent(agent.id)}
                                  >
                                    {queued ? (
                                      <Icon name="clock" />
                                    ) : reinstalling ? (
                                      <span
                                        className="agent-spinner"
                                        data-testid="agent-progress-spinner"
                                        aria-hidden="true"
                                      />
                                    ) : (
                                      <Icon name="refresh" />
                                    )}
                                    {queued
                                      ? copy.queued
                                      : reinstalling
                                        ? copy.reinstalling
                                        : copy.reinstall}
                                  </button>
                                ) : (
                                  agent.updateAvailable && (
                                    <button
                                      type="button"
                                      className="btn btn-ghost btn-sm"
                                      data-testid={`upgrade-${agent.id}`}
                                      disabled={action !== null}
                                      onClick={() => void upgradeAgent(agent.id)}
                                    >
                                      {queued ? (
                                        <Icon name="clock" />
                                      ) : upgrading ? (
                                        <span
                                          className="agent-spinner"
                                          data-testid="agent-progress-spinner"
                                          aria-hidden="true"
                                        />
                                      ) : (
                                        <Icon name="arrow-up" />
                                      )}
                                      {queued ? copy.queued : upgrading ? copy.upgrading : copy.upgrade}
                                    </button>
                                  )
                                )
                              ) : (
                                <button
                                  type="button"
                                  className="btn btn-primary btn-sm"
                                  data-testid={`install-${agent.id}`}
                                  disabled={action !== null}
                                  onClick={() => void installAgent(agent.id)}
                                >
                                  {queued ? (
                                    <Icon name="clock" />
                                  ) : installing ? (
                                    <span
                                      className="agent-spinner"
                                      data-testid="agent-progress-spinner"
                                      aria-hidden="true"
                                    />
                                  ) : (
                                    <Icon name="plus" />
                                  )}
                                  {queued ? copy.queued : installing ? copy.installing : copy.install}
                                </button>
                              )}
                            </div>
                          </div>
                          <div className="setting-row">
                            <div className="setting-main">
                              <div className="setting-label">{copy.executable}</div>
                            </div>
                            <div className="setting-control">
                              <code className="code-inline">
                                {agent.executablePath || 'unknown'}
                              </code>
                            </div>
                          </div>
                          <div className="setting-row">
                            <div className="setting-main">
                              <div className="setting-label">{copy.loginStatus}</div>
                            </div>
                            <div className="setting-control">
                              <span className="tag">
                                {loginStatusLabel(agent.loginStatus, m)}
                              </span>
                            </div>
                          </div>
                          <div className="setting-row">
                            <div className="setting-main">
                              <div className="setting-label">{copy.relatedSessions}</div>
                            </div>
                            <div className="setting-control">
                              {sessions.filter((session) => session.agentId === agent.id).length}
                            </div>
                          </div>
                          <div className="setting-row">
                            <div className="setting-main">
                              <div className="setting-label">{copy.defaultAgent}</div>
                            </div>
                            <div className="setting-control">
                              {agent.installed &&
                                (isDefault ? (
                                  <span className="tag tag-accent">{copy.enabled}</span>
                                ) : (
                                  <button
                                    type="button"
                                    className="btn btn-ghost btn-sm"
                                    data-testid={`make-default-${agent.id}`}
                                    onClick={() => makeDefaultAgent(agent.id)}
                                  >
                                    <Icon name="check" />
                                    {copy.setDefault}
                                  </button>
                                ))}
                            </div>
                          </div>
                          <div className="setting-row">
                            <div className="setting-main">
                              <div className="setting-label">{copy.recheck}</div>
                              <div className="setting-desc">{copy.recheckDesc}</div>
                            </div>
                            <div className="setting-control">
                              <button
                                type="button"
                                className="btn btn-ghost btn-sm"
                                data-testid="detect-agents"
                                onClick={() => void detectAgents()}
                              >
                                <Icon name="refresh" />
                                {copy.recheck}
                              </button>
                            </div>
                          </div>
                        </div>
                      </div>
                      </div>
                    </>
                  );
                })()}
              </div>
            </div>
          </section>
  );
}
