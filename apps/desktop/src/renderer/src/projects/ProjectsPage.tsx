import { useLayoutEffect, useRef, type MouseEvent as ReactMouseEvent, type ReactElement, type ReactNode } from 'react';
import { isFileInboxProject } from '@agentgo/core/projects';
import { fillTemplate, selectPlural } from '@agentgo/i18n';
import { useLanguage, useMessages } from '../lib/i18n.js';
import type { BranchInfo, WorktreeInfo } from '@agentgo/proto/daemon';
import type { Project, Session } from '@agentgo/client/daemon';
import { Icon } from '../shell/icons.js';
import { ProjectMark, sessionStatusGroupLabel } from '../shell/labels.js';
import { SessionGroupLabel, SessionRow } from '../sessions/SessionRow.js';
import { groupDesktopSessionsByStatus } from '../sessions/session-groups.js';
import type { SessionMenuState } from '../sessions/types.js';
import type { ProjectTab } from './types.js';

export interface ProjectsPageProps {
  project: Project | null;
  projectTab: ProjectTab;
  projectSessions: readonly Session[];
  projectBranches: readonly BranchInfo[];
  projectWorktrees: readonly WorktreeInfo[];
  sessionDialogDisabled: boolean;
  importDisabled: boolean;
  onSelectTab: (tab: ProjectTab) => void;
  sessionMenu: SessionMenuState | null;
  initialScrollTop?: number;
  onOpenSession: (sessionId: string, scrollTop: number) => void;
  onOpenSessionMenu: (
    sessionId: string,
    event: ReactMouseEvent<HTMLButtonElement>,
  ) => void;
  onOpenSessionDialog: () => void;
  onImportSessions: () => void;
  settingsPanel?: ReactNode;
  agentName: (agentId: string) => string;
}

export function ProjectsPage({
  project,
  projectTab,
  projectSessions,
  projectBranches,
  projectWorktrees,
  sessionDialogDisabled,
  importDisabled,
  onSelectTab,
  sessionMenu,
  initialScrollTop = 0,
  onOpenSession,
  onOpenSessionMenu,
  onOpenSessionDialog,
  onImportSessions,
  settingsPanel,
  agentName,
}: ProjectsPageProps): ReactElement {
  const scrollRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (scrollRef.current !== null) scrollRef.current.scrollTop = initialScrollTop;
  }, [initialScrollTop]);

  const openSession = (id: string): void => onOpenSession(id, scrollRef.current?.scrollTop ?? 0);
  const m = useMessages();
  const language = useLanguage();
  const projectsCopy = m.desktop.projects;
  const countLabel = (
    forms: { one: string; other: string },
    count: number,
  ): string => fillTemplate(selectPlural(language, count, forms), { n: count });
  const activeProjectTab =
    project !== null && project.isGit !== true && projectTab === 'refs'
      ? 'sessions'
      : projectTab;
  const projectTabs: Array<{ key: ProjectTab; label: string; count?: number }> = [
    { key: 'sessions', label: projectsCopy.tabs.sessions, count: projectSessions.length },
    ...(project?.isGit === true
      ? [
          {
            key: 'refs' as const,
            label: projectsCopy.tabs.refs,
            count: projectBranches.length + projectWorktrees.length,
          },
        ]
      : []),
    { key: 'settings', label: projectsCopy.config.open },
  ];
  const projectSessionGroups = groupDesktopSessionsByStatus(projectSessions);

  return (
          <section data-testid="projects-page" className="session-view">
            {project === null ? (
              <div className="empty-detail">
                <div className="empty-state">
                  <div className="empty-icon">
                    <Icon name="projects" />
                  </div>
                  <div className="empty-title" data-testid="project-empty">
                    {projectsCopy.chooseProject}
                  </div>
                  <div className="empty-desc">{projectsCopy.chooseProjectDesc}</div>
                </div>
              </div>
            ) : (
              <>
                <div className="detail-head" data-testid="project-header">
                  <div className="detail-title-wrap">
                    <div className="eyebrow">{projectsCopy.eyebrow}</div>
                    <div className="detail-title">
                      <ProjectMark project={project} />
                      <span className="truncate">{project.name}</span>
                    </div>
                    <div className="detail-sub">
                      <code>{project.path}</code>
                      {project.isGit && (
                        <>
                          <span className="sep">·</span>
                          <span className="meta-branch">
                            <Icon name="git-branch" />
                            {project.currentBranch || projectsCopy.noBranch}
                          </span>
                          <span className="sep">·</span>
                          <span>{countLabel(projectsCopy.branchCount, project.branchCount)}</span>
                          <span className="sep">·</span>
                          <span>{countLabel(projectsCopy.worktreeCount, project.worktreeCount)}</span>
                        </>
                      )}
                      <span className="sep">·</span>
                      <span>{countLabel(projectsCopy.sessionCount, project.sessionCount)}</span>
                    </div>
                  </div>
                  <div className="head-actions">
                    <button
                      type="button"
                      className="btn btn-primary"
                      data-testid="open-project-session"
                      aria-haspopup="dialog"
                      disabled={sessionDialogDisabled}
                      title={
                        project.available === false
                          ? projectsCopy.pathUnavailable
                          : undefined
                      }
                      onClick={onOpenSessionDialog}
                    >
                      <Icon name="plus" />
                      {m.chat.createSession}
                    </button>
                    {!isFileInboxProject(project) && (
                      <button
                        type="button"
                        className="btn btn-primary"
                        data-testid="import-projects"
                        aria-haspopup="dialog"
                        disabled={importDisabled}
                        title={m.desktop.importSessions.entry}
                        onClick={onImportSessions}
                      >
                        <Icon name="download" />
                        {m.desktop.importSessions.entry}
                      </button>
                    )}
                  </div>
                </div>
                <div className="tabs project-tabs">
                  {projectTabs.map(({ key, label, count }) => (
                    <button
                      key={key}
                      type="button"
                      data-testid={`project-tab-${key}`}
                      className={activeProjectTab === key ? 'tab is-active' : 'tab'}
                      onClick={() => onSelectTab(key)}
                    >
                      {label}
                      {count !== undefined && <span className="tab-count">{count}</span>}
                    </button>
                  ))}
                </div>
                <div className="detail-scroll" ref={scrollRef}>
                  {activeProjectTab === 'sessions' && (
                    <div className="project-tab-panel">
                      <div className="project-session-list">
                        {projectSessionGroups.map(({ group, sessions }, groupIndex) => (
                          <div key={group}>
                            <SessionGroupLabel
                              label={sessionStatusGroupLabel(group, m)}
                              count={sessions.length}
                              first={groupIndex === 0}
                            />
                            {sessions.map((session) => (
                              <SessionRow
                                key={session.id}
                                session={session}
                                projectName={undefined}
                                agentName={agentName(session.agentId)}
                                selected={false}
                                menuOpen={sessionMenu?.sessionId === session.id}
                                testId={`project-session-${session.id}`}
                                onSelectSession={openSession}
                                onOpenSessionMenu={onOpenSessionMenu}
                              />
                            ))}
                          </div>
                        ))}
                      </div>
                      {projectSessions.length === 0 && (
                        <div className="empty-state project-empty">
                          <div className="empty-icon">
                            <Icon name="sessions" />
                          </div>
                          <div className="empty-title">{projectsCopy.emptySessions}</div>
                          <div className="empty-desc">{projectsCopy.emptySessionsDesc}</div>
                        </div>
                      )}
                    </div>
                  )}
                  {project.isGit && activeProjectTab === 'refs' && (
                    <div className="project-tab-panel">
                      <section className="project-section">
                        <div className="worktree-card">
                          {projectBranches.map((branch) => (
                            <div key={branch.name} className="wt-row">
                              <div className="wt-icon">
                                <Icon name="git-branch" />
                              </div>
                              <div className="wt-main">
                                <div className="wt-path branch-title">
                                  <span className="branch-name-text">{branch.name}</span>
                                  {branch.current && <span className="tag tag-accent">{projectsCopy.current}</span>}
                                </div>
                              </div>
                            </div>
                          ))}
                          {projectBranches.length === 0 && (
                            <div className="wt-row">
                              <span className="row-sub">{projectsCopy.noBranches}</span>
                            </div>
                          )}
                        </div>
                      </section>
                      <section className="project-section">
                        <div className="section-head">
                          <div>
                            <div className="section-title">
                              Worktree
                              <span className="section-count">{projectWorktrees.length}</span>
                            </div>
                            <div className="section-desc">{projectsCopy.worktreesDesc}</div>
                          </div>
                        </div>
                        <div className="worktree-card">
                          {projectWorktrees.map((worktree) => (
                            <div key={worktree.path} className="wt-row">
                              <div className="wt-icon">
                                <Icon name="git-fork" />
                              </div>
                              <div className="wt-main">
                                <div className="wt-path" title={worktree.path}>
                                  {worktree.path}
                                </div>
                                <div className="wt-meta">
                                  <span className="branch-pill">
                                    <Icon name="git-branch" />
                                    {worktree.branch}
                                  </span>
                                  {worktree.current && <span className="tag tag-accent">{projectsCopy.current}</span>}
                                </div>
                              </div>
                            </div>
                          ))}
                          {projectWorktrees.length === 0 && (
                            <div className="wt-row">
                              <span className="row-sub">{projectsCopy.noWorktrees}</span>
                            </div>
                          )}
                        </div>
                      </section>
                    </div>
                  )}
                  {activeProjectTab === 'settings' && settingsPanel}
                </div>
              </>
            )}
          </section>
  );
}
