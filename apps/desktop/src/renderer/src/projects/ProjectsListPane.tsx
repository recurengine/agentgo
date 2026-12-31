import type { MouseEvent as ReactMouseEvent, ReactElement } from 'react';
import { isFileInboxProject } from '@agentgo/core/projects';
import { fillTemplate, selectPlural } from '@agentgo/i18n';
import { useLanguage, useMessages } from '../lib/i18n.js';
import type { Project } from '@agentgo/client/daemon';
import { Icon } from '../shell/icons.js';
import { ProjectMark } from '../shell/labels.js';
import { projectUnavailableLabel } from './labels.js';
import type { ProjectMenuState } from './types.js';

export interface ProjectsListPaneProps {
  projects: readonly Project[];
  projectId: string | null;
  projectMenu: ProjectMenuState | null;
  addDisabled: boolean;
  onAddProject: () => void;
  onSelectProject: (id: string) => void;
  onOpenMenu: (projectId: string, event: ReactMouseEvent<HTMLButtonElement>) => void;
}

export function ProjectsListPane({
  projects,
  projectId,
  projectMenu,
  addDisabled,
  onAddProject,
  onSelectProject,
  onOpenMenu,
}: ProjectsListPaneProps): ReactElement {
  const m = useMessages();
  const language = useLanguage();
  const copy = m.desktop.projects;
  return (
          <>
          <div className="pane-actions" data-testid="pane-actions">
            <button
              type="button"
              className="pane-add"
              data-testid="add-project"
              aria-label={copy.addProject}
              title={copy.addProject}
              disabled={addDisabled}
              onClick={onAddProject}
            >
              <Icon name="plus" />
            </button>
          </div>
          <div className="pane-scroll">
            {projects.map((project) => (
              <div
                key={project.id}
                className={
                  projectId === project.id
                    ? 'list-item project-item is-active'
                    : 'list-item project-item'
                }
                title={
                  project.available === false
                    ? fillTemplate(copy.unavailable, { reason: projectUnavailableLabel(project.unavailableReason, m) })
                    : undefined
                }
              >
                <button
                  type="button"
                  className="project-select"
                  data-testid={`project-${project.id}`}
                  onClick={() => onSelectProject(project.id)}
                >
                  <ProjectMark project={project} />
                  <div className="li-main">
                    <div className="li-title truncate">{project.name}</div>
                    <div className="li-sub">
                      <code className="truncate">{project.path}</code>
                    </div>
                    <div className="li-sub">
                      {project.available === false ? (
                        <>
                          <span className="tag tag-warn">
                            {projectUnavailableLabel(project.unavailableReason, m)}
                          </span>
                          <span className="sep">·</span>
                        </>
                      ) : project.isGit ? (
                        <>
                          <span className="mono" style={{ fontSize: 9.5 }}>
                            {project.currentBranch || copy.noBranch}
                          </span>
                          <span className="sep">·</span>
                        </>
                      ) : (
                        <>
                          <span className="tag">{copy.localDir}</span>
                          <span className="sep">·</span>
                        </>
                      )}
                      <span>{fillTemplate(selectPlural(language, project.sessionCount, copy.sessionCount), { n: project.sessionCount })}</span>
                    </div>
                  </div>
                </button>
                {!isFileInboxProject(project) && (
                  <div className="project-item-actions">
                    <button
                      type="button"
                      className="project-item-more"
                      data-testid={`project-more-actions-${project.id}`}
                      aria-label={copy.actions}
                      aria-haspopup="menu"
                      aria-expanded={projectMenu?.projectId === project.id}
                      title={copy.moreActions}
                      onClick={(event) => onOpenMenu(project.id, event)}
                    >
                      <Icon name="more-horizontal" />
                    </button>
                  </div>
                )}
              </div>
            ))}
            {projects.length === 0 && (
              <div className="empty-state">
                <div className="empty-icon">
                  <Icon name="projects" />
                </div>
                <div className="empty-title">{copy.emptyTitle}</div>
                <div className="empty-desc">{copy.emptyDesc}</div>
              </div>
            )}
          </div>
          </>
  );
}
