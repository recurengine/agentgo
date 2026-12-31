import { useEffect, useState } from 'react';
import { isFileInboxProject } from '@agentgo/core/projects';
import { fillTemplate } from '@agentgo/i18n';
import { useMessages } from '../lib/i18n.js';
import type { AgentInfo, BranchInfo } from '@agentgo/proto/daemon';
import type { Project } from '@agentgo/client/daemon';
import { projectUnavailableLabel } from './labels.js';
import type { ProjectSessionFormValues, SessionDialogMode } from './types.js';
import { ErrorNotice } from '../shell/error-notice.js';
import { displayError, localizedErrorInfo, type ErrorInfo } from '../lib/errors.js';

export interface ProjectSessionDialogProps {
  open: boolean;
  mode: SessionDialogMode;
  project: Project | undefined;
  projects: Project[];
  branches: BranchInfo[];
  branchesLoading: boolean;
  agents: AgentInfo[];
  value: ProjectSessionFormValues;
  error: string | null;
  onChange(value: ProjectSessionFormValues): void;
  onProjectChange(projectId: string): void;
  onClose(): void;
  onSubmit(): Promise<void>;
}

export function ProjectSessionDialog({
  open,
  mode,
  project,
  projects,
  branches,
  branchesLoading,
  agents,
  value,
  error,
  onChange,
  onProjectChange,
  onClose,
  onSubmit,
}: ProjectSessionDialogProps) {
  const m = useMessages();
  const copy = m.desktop.projects;
  const [submitError, setSubmitError] = useState<string | ErrorInfo | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setSubmitError(null);
    setSaving(false);
  }, [open, value.projectId]);

  useEffect(() => {
    if (!open) return;
    const handler = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !saving) onClose();
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [open, saving, onClose]);

  if (!open) return null;

  const isUnavailable = project !== undefined && project.available === false;
  const isGit = project !== undefined && !isUnavailable && project.isGit;
  const title = m.chat.createSession;
  const subtitle =
    mode === 'project' && !isGit && project !== undefined && !isFileInboxProject(project)
      ? copy.directHint
      : null;
  const shownError = submitError ?? error;

  const branchOptions =
    value.baseBranch.length > 0 && !branches.some((branch) => branch.name === value.baseBranch)
      ? [{ name: value.baseBranch, current: project?.currentBranch === value.baseBranch }, ...branches]
      : branches;

  const worktreeReady =
    !isGit ||
    !value.syncWorktree ||
    (!branchesLoading && value.baseBranch.length > 0 && value.newBranch.trim().length > 0);
  const canSubmit =
    !saving &&
    project !== undefined &&
    !isUnavailable &&
    value.projectId.length > 0 &&
    value.agentId.length > 0 &&
    worktreeReady;

  const close = (): void => {
    if (!saving) onClose();
  };

  const submit = async (): Promise<void> => {
    setSubmitError(null);
    if (project === undefined || value.projectId.length === 0) {
      setSubmitError(localizedErrorInfo(copy.selectProject));
      return;
    }
    if (isUnavailable) {
      setSubmitError(localizedErrorInfo(copy.pathUnavailable));
      return;
    }
    if (isGit && value.syncWorktree) {
      if (value.newBranch.trim().length === 0) {
        setSubmitError(localizedErrorInfo(copy.newBranchRequired));
        return;
      }
      if (value.baseBranch.length === 0) {
        setSubmitError(localizedErrorInfo(copy.selectBaseBranch));
        return;
      }
    }
    setSaving(true);
    try {
      await onSubmit();
    } catch (caught) {
      setSubmitError(displayError(caught, copy.createFailed));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="modal-layer is-open"
      data-testid="project-session-dialog"
      data-mode={mode}
      onClick={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <div className="modal" role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-head">
          <div>
            <div className="modal-title">{title}</div>
            {subtitle !== null && (
              <div className="modal-sub" data-testid="project-session-subtitle">
                {subtitle}
              </div>
            )}
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            data-testid="close-project-session"
            onClick={close}
          >
            {m.common.close}
          </button>
        </div>
        <div className="modal-body">
          <div className="setting-card">
            {mode === 'new-chat' && (
              <div className="setting-row">
                <div className="setting-main">
                  <div className="setting-label">{copy.project}</div>
                </div>
                <div className="setting-control">
                  <select
                    className="select"
                    data-testid="project-session-project"
                    value={value.projectId}
                    onChange={(event) => onProjectChange(event.target.value)}
                  >
                    {projects.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name}
                        {item.available === false
                          ? `（${projectUnavailableLabel(item.unavailableReason, m)}）`
                          : ''}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            )}
            <div className="setting-row">
              <div className="setting-main">
                <div className="setting-label">Agent</div>
              </div>
              <div className="setting-control">
                <select
                  className="select"
                  data-testid="project-agent"
                  value={value.agentId}
                  onChange={(event) => onChange({ ...value, agentId: event.target.value, agentTouched: true })}
                >
                  {agents.map((agent) => (
                    <option key={agent.id} value={agent.id}>
                      {agent.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            {isGit && (
              <>
                <div className="setting-row">
                  <div className="setting-main">
                    <div className="setting-label">{copy.baseBranch}</div>
                  </div>
                  <div className="setting-control">
                    <select
                      className="select"
                      data-testid="project-base-branch"
                      value={value.baseBranch}
                      disabled={!value.syncWorktree || branchesLoading || branchOptions.length === 0}
                      onChange={(event) => onChange({ ...value, baseBranch: event.target.value })}
                    >
                      {branchOptions.length === 0 ? (
                        <option value="">
                          {branchesLoading ? m.common.loading : copy.noBranchesAvailable}
                        </option>
                      ) : (
                        branchOptions.map((branch) => (
                          <option key={branch.name} value={branch.name}>
                            {branch.name}
                          </option>
                        ))
                      )}
                    </select>
                  </div>
                </div>
                <div className="setting-row">
                  <div className="setting-main">
                    <div className="setting-label">{copy.syncWorktree}</div>
                    <div className="setting-desc">
                      {copy.syncWorktreeDesc}
                    </div>
                  </div>
                  <div className="setting-control">
                    <input
                      type="checkbox"
                      className="switch-input"
                      data-testid="project-sync-worktree"
                      checked={value.syncWorktree}
                      onChange={(event) =>
                        onChange({ ...value, syncWorktree: event.target.checked, syncWorktreeTouched: true })
                      }
                    />
                  </div>
                </div>
                {value.syncWorktree && (
                  <>
                    <div className="setting-row">
                      <div className="setting-main">
                        <div className="setting-label">{copy.newBranch}</div>
                        <div className="setting-desc">{copy.newBranchHint}</div>
                      </div>
                      <div className="setting-control">
                        <input
                          className="input"
                          data-testid="project-new-branch"
                          placeholder={copy.newBranchPlaceholder}
                          value={value.newBranch}
                          onChange={(event) =>
                            onChange({ ...value, newBranch: event.target.value })
                          }
                        />
                      </div>
                    </div>
                    <div className="setting-row">
                      <div className="setting-main">
                        <div className="setting-label">{copy.worktreeName}</div>
                      </div>
                      <div className="setting-control">
                        <input
                          className="input"
                          data-testid="project-worktree-name"
                          placeholder={copy.worktreePlaceholder}
                          value={value.worktreeName}
                          onChange={(event) =>
                            onChange({ ...value, worktreeName: event.target.value })
                          }
                        />
                      </div>
                    </div>
                  </>
                )}
                {value.syncWorktree && branchOptions.length === 0 && !branchesLoading && (
                  <div className="field-hint" data-testid="session-no-branch-hint">
                    {copy.noBranchesHint}
                  </div>
                )}
              </>
            )}
            {isUnavailable && project !== undefined && (
              <div className="field-hint" data-testid="session-unavailable-hint">
                {fillTemplate(copy.pathUnavailableReason, {
                  reason: projectUnavailableLabel(project.unavailableReason, m),
                })}
              </div>
            )}
          </div>
          {shownError !== null && (
            <ErrorNotice
              error={shownError}
              testID="project-session-error"
              variant="compact"
              className="field-error"
            />
          )}
        </div>
        <div className="modal-foot">
          <button
            type="button"
            className="btn btn-ghost"
            data-testid="cancel-project-session"
            onClick={close}
          >
            {m.common.cancel}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            data-testid="create-project-session"
            disabled={!canSubmit}
            onClick={() => void submit()}
          >
            {saving ? copy.creating : mode === 'new-chat' ? copy.startChat : m.chat.createSession}
          </button>
        </div>
      </div>
    </div>
  );
}
