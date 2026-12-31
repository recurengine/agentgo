import { useEffect, useMemo, useState } from 'react';
import type { MouseEvent as ReactMouseEvent, ReactElement } from 'react';
import type { DaemonClient } from '@agentgo/client/daemon';
import type { Messages } from '@agentgo/i18n';
import type { AgentInfo } from '@agentgo/proto/daemon';
import type { Project, Session } from '@agentgo/client/daemon';
import { Icon } from '../shell/icons.js';
import { sessionStatusGroupLabel } from '../shell/labels.js';
import type { SessionMenuState } from './types.js';
import { SessionGroupLabel, SessionRow } from './SessionRow.js';
import {
  VirtualSessionList,
  type SessionListRow,
} from './VirtualSessionList.js';
import { virtualizationEnabled } from '../lib/virtualization.js';
import { groupDesktopSessionsByStatus } from './session-groups.js';

export interface SessionsListPaneProps {
  t: Messages;
  projects: readonly Project[];
  agents: readonly AgentInfo[];
  client: DaemonClient | null;
  sessions: readonly Session[];
  selected: string | null;
  sessionMenu: SessionMenuState | null;
  onSelectSession: (sessionId: string) => void;
  onOpenSessionMenu: (sessionId: string, event: ReactMouseEvent<HTMLButtonElement>) => void;
  onNewChat: () => void;
  onImportSessions: () => void;
}

export function SessionsListPane({
  t,
  projects,
  agents,
  client,
  sessions,
  selected,
  sessionMenu,
  onSelectSession,
  onOpenSessionMenu,
  onNewChat,
  onImportSessions,
}: SessionsListPaneProps): ReactElement {
  // 每分钟刷新一次相对时间，避免“刚刚 / 1 分钟前”长时间停留在旧值。
  const [, setClockTick] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => setClockTick((tick) => tick + 1), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const agentNames = useMemo(
    () => new Map(agents.map((agent) => [agent.id, agent.name])),
    [agents],
  );
  const projectNames = useMemo(
    () => new Map(projects.map((project) => [project.id, project.name])),
    [projects],
  );
  const sessionGroups = useMemo(
    () => groupDesktopSessionsByStatus(sessions),
    [sessions],
  );
  const rows = useMemo(() => {
    const result: SessionListRow[] = [];
    let first = true;
    for (const { group, sessions: grouped } of sessionGroups) {
      result.push({ kind: 'group', group, count: grouped.length, first });
      first = false;
      for (const session of grouped) {
        result.push({
          kind: 'session',
          session,
          projectName: session.projectId ? projectNames.get(session.projectId) : undefined,
        });
      }
    }
    return result;
  }, [sessionGroups, projectNames]);
  const newChatDisabled =
    client === null || agents.length === 0 || projects.length === 0;

  return (
          <>
            <div className="pane-primary-actions" data-testid="pane-primary-actions">
              <span
                className="tooltip-host"
                title={
                  projects.length === 0
                    ? t.desktop.sessions.addProjectToCreate
                    : t.chat.createSession
                }
              >
                <button
                  type="button"
                  className="new-chat-row"
                  data-testid="new-session"
                  aria-label={t.chat.createSession}
                  disabled={newChatDisabled}
                  onClick={onNewChat}
                >
                  <Icon name="plus" />
                  <span>{t.chat.createSession}</span>
                </button>
              </span>
              <button
                type="button"
                className="new-chat-row import-entry"
                data-testid="import-sessions"
                aria-label={t.desktop.importSessions.entry}
                title={t.desktop.importSessions.entry}
                disabled={client === null}
                onClick={onImportSessions}
              >
                <Icon name="download" />
                <span>{t.desktop.importSessions.entry}</span>
              </button>
            </div>
            {sessions.length === 0 ? (
              <div className="pane-scroll session-list">
                <div className="empty-state">
                  <div className="empty-icon">
                    <Icon name="sessions" />
                  </div>
                  <div className="empty-title">{t.chat.empty}</div>
                  <div className="empty-desc">
                    {projects.length === 0
                      ? t.desktop.sessions.addProjectFirst
                      : t.desktop.sessions.sessionListEmptyDesc}
                  </div>
                  <span
                    className="tooltip-host"
                    title={
                      projects.length === 0
                        ? t.desktop.sessions.addProjectToCreate
                        : t.chat.createSession
                    }
                  >
                    <button
                      type="button"
                      className="btn btn-primary"
                      data-testid="empty-create-session"
                      disabled={newChatDisabled}
                      onClick={onNewChat}
                    >
                      <Icon name="plus" />
                      {t.chat.createSession}
                    </button>
                  </span>
                </div>
              </div>
            ) : virtualizationEnabled() ? (
              <VirtualSessionList
                rows={rows}
                agentNames={agentNames}
                selected={selected}
                sessionMenu={sessionMenu}
                onSelectSession={onSelectSession}
                onOpenSessionMenu={onOpenSessionMenu}
              />
            ) : (
              <div className="pane-scroll session-list">
                {sessionGroups.map(({ group, sessions: grouped }, groupIndex) => (
                  <div key={group}>
                    <SessionGroupLabel
                      label={sessionStatusGroupLabel(group, t)}
                      count={grouped.length}
                      first={groupIndex === 0}
                    />
                    {grouped.map((session) => (
                      <SessionRow
                        key={session.id}
                        session={session}
                        projectName={
                          session.projectId
                            ? projectNames.get(session.projectId)
                            : undefined
                        }
                        agentName={agentNames.get(session.agentId) ?? session.agentId}
                        selected={selected === session.id}
                        menuOpen={sessionMenu?.sessionId === session.id}
                        onSelectSession={onSelectSession}
                        onOpenSessionMenu={onOpenSessionMenu}
                      />
                    ))}
                  </div>
                ))}
              </div>
            )}
          </>
  );
}
