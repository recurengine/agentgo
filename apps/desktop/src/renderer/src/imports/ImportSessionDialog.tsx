import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactElement } from 'react';
import type { DaemonClient } from '@agentgo/client/daemon';
import { fillTemplate } from '@agentgo/i18n';
import type { ImportableAgent } from '@agentgo/proto/daemon';
import type { ImportProject, ImportSessionSummary, Session } from '@agentgo/client/daemon';
import { useMessages } from '../lib/i18n.js';
import { ErrorNotice } from '../shell/error-notice.js';
import { localizedErrorInfo, type ErrorInfo } from '../lib/errors.js';

const PAGE_SIZE = 100;
const MAX_SCOPE_PROJECT_PAGES = 20;

export interface ImportScopeProject {
  id: string;
  path: string;
  name: string;
}

export interface ImportSessionDialogProps {
  open: boolean;
  client: DaemonClient | null;
  /** When opened from a project, native projects are matched to this project. */
  scope?: ImportScopeProject | null;
  onClose: () => void;
  onImported: (session: Session) => void;
}

type LoadingStep = 'agents' | 'projects' | 'sessions' | null;

function samePath(left: string, right: string): boolean {
  const normalize = (value: string): string =>
    value.length > 1 ? value.replace(/\/+$/, '') : value;
  return normalize(left) === normalize(right);
}

export function ImportSessionDialog({
  open,
  client,
  scope = null,
  onClose,
  onImported,
}: ImportSessionDialogProps): ReactElement | null {
  const m = useMessages();
  const copy = m.desktop.importSessions;
  const loadFailed = copy.loadFailed;
  const [agents, setAgents] = useState<ImportableAgent[]>([]);
  const [agentId, setAgentId] = useState('');
  const [projects, setProjects] = useState<ImportProject[]>([]);
  const [projectKey, setProjectKey] = useState('');
  const [sessions, setSessions] = useState<ImportSessionSummary[]>([]);
  const [sessionId, setSessionId] = useState('');
  const [loading, setLoading] = useState<LoadingStep>(null);
  const [resolvingScope, setResolvingScope] = useState(false);
  const [scopeMissing, setScopeMissing] = useState(false);
  const [error, setError] = useState<ErrorInfo | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const agentRef = useRef('');
  const projectRef = useRef('');

  const reset = useCallback(() => {
    setAgents([]);
    setAgentId('');
    setProjects([]);
    setProjectKey('');
    setSessions([]);
    setSessionId('');
    setLoading(null);
    setResolvingScope(false);
    setScopeMissing(false);
    setError(null);
    setSubmitting(false);
    agentRef.current = '';
    projectRef.current = '';
  }, []);

  const loadSessions = useCallback(
    async (nextAgentId: string, nextProjectKey: string): Promise<void> => {
      if (client === null) return;
      setError(null);
      setLoading('sessions');
      try {
        const all: ImportSessionSummary[] = [];
        let cursor: string | undefined;
        for (;;) {
          const reply = await client.listImportSessions({
            agentId: nextAgentId,
            projectKey: nextProjectKey,
            ...(cursor === undefined ? {} : { cursor }),
            limit: PAGE_SIZE,
          });
          if (agentRef.current !== nextAgentId || projectRef.current !== nextProjectKey) {
            return;
          }
          all.push(...reply.sessions);
          const next = reply.nextCursor;
          if (!reply.hasMore || next === '' || next === undefined || next === cursor) break;
          cursor = next;
        }
        setSessions(all);
      } catch (caught) {
        if (agentRef.current !== nextAgentId || projectRef.current !== nextProjectKey) {
          return;
        }
        setError(localizedErrorInfo(
          fillTemplate(loadFailed, {
            error: caught instanceof Error ? caught.message : String(caught),
          }),
        ));
      } finally {
        if (agentRef.current === nextAgentId && projectRef.current === nextProjectKey) {
          setLoading(null);
        }
      }
    },
    [client, loadFailed],
  );

  const loadProjects = useCallback(
    async (nextAgentId: string): Promise<void> => {
      if (client === null) return;
      setError(null);
      setLoading('projects');
      try {
        const all: ImportProject[] = [];
        let cursor: string | undefined;
        for (;;) {
          const reply = await client.listImportProjects({
            agentId: nextAgentId,
            ...(cursor === undefined ? {} : { cursor }),
            limit: PAGE_SIZE,
          });
          if (agentRef.current !== nextAgentId) return;
          all.push(...reply.projects);
          const next = reply.nextCursor;
          if (!reply.hasMore || next === '' || next === undefined || next === cursor) break;
          cursor = next;
        }
        setProjects(all);
      } catch (caught) {
        if (agentRef.current !== nextAgentId) return;
        setError(localizedErrorInfo(
          fillTemplate(loadFailed, {
            error: caught instanceof Error ? caught.message : String(caught),
          }),
        ));
      } finally {
        if (agentRef.current === nextAgentId) setLoading(null);
      }
    },
    [client, loadFailed],
  );

  const resolveScope = useCallback(
    async (nextAgentId: string): Promise<void> => {
      if (client === null || scope === null) return;
      setResolvingScope(true);
      setScopeMissing(false);
      setError(null);
      try {
        let cursor: string | undefined;
        for (let page = 0; page < MAX_SCOPE_PROJECT_PAGES; page += 1) {
          const reply = await client.listImportProjects({
            agentId: nextAgentId,
            ...(cursor === undefined ? {} : { cursor }),
            limit: 100,
          });
          if (agentRef.current !== nextAgentId) return;
          const match = reply.projects.find(
            (project) =>
              project.registeredProjectId === scope.id || samePath(project.path, scope.path),
          );
          if (match !== undefined) {
            projectRef.current = match.key;
            setProjectKey(match.key);
            await loadSessions(nextAgentId, match.key);
            return;
          }
          if (!reply.hasMore || reply.nextCursor === '' || reply.nextCursor === undefined) {
            break;
          }
          cursor = reply.nextCursor;
        }
        if (agentRef.current === nextAgentId) setScopeMissing(true);
      } catch (caught) {
        if (agentRef.current !== nextAgentId) return;
        setError(localizedErrorInfo(
          fillTemplate(loadFailed, {
            error: caught instanceof Error ? caught.message : String(caught),
          }),
        ));
      } finally {
        if (agentRef.current === nextAgentId) setResolvingScope(false);
      }
    },
    [client, loadFailed, loadSessions, scope],
  );

  useEffect(() => {
    if (!open) {
      reset();
      return;
    }
    reset();
    if (client === null) return;
    let cancelled = false;
    setLoading('agents');
    client
      .listImportAgents({})
      .then((reply) => {
        if (cancelled) return;
        setAgents(reply.agents);
      })
      .catch((caught: unknown) => {
        if (cancelled) return;
        setError(localizedErrorInfo(
          fillTemplate(copy.loadFailed, {
            error: caught instanceof Error ? caught.message : String(caught),
          }),
        ));
      })
      .finally(() => {
        if (!cancelled) setLoading(null);
      });
    return () => {
      cancelled = true;
    };
  }, [open, client, reset, copy.loadFailed]);

  useEffect(() => {
    if (!open || client === null || agentId === '') return;
    agentRef.current = agentId;
    projectRef.current = '';
    setProjectKey('');
    setSessions([]);
    setSessionId('');
    setScopeMissing(false);
    if (scope !== null) {
      void resolveScope(agentId);
      return;
    }
    void loadProjects(agentId);
  }, [open, client, agentId, scope, resolveScope, loadProjects]);

  useEffect(() => {
    if (!open) return;
    const handler = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !submitting) onClose();
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [open, submitting, onClose]);

  if (!open) return null;

  const changeAgent = (nextAgentId: string): void => {
    setAgentId(nextAgentId);
    agentRef.current = nextAgentId;
    setProjects([]);
    projectRef.current = '';
    setProjectKey('');
    setSessions([]);
    setSessionId('');
  };

  const selectProject = (nextProjectKey: string): void => {
    projectRef.current = nextProjectKey;
    setProjectKey(nextProjectKey);
    setSessions([]);
    setSessionId('');
    void loadSessions(agentId, nextProjectKey);
  };

  const submit = async (): Promise<void> => {
    if (client === null || agentId === '' || projectKey === '' || sessionId === '') return;
    setError(null);
    setSubmitting(true);
    try {
      const reply = await client.importSession({
        agentId,
        projectKey,
        nativeSessionId: sessionId,
      });
      if (reply.session === undefined) throw new Error(copy.importFailed);
      onImported(reply.session);
      onClose();
    } catch (caught) {
      setError(localizedErrorInfo(
        fillTemplate(copy.importFailed, {
          error: caught instanceof Error ? caught.message : String(caught),
        }),
      ));
    } finally {
      setSubmitting(false);
    }
  };

  const reasonText = (reason: string): string => {
    const map = copy.unavailableReasons as Record<string, string>;
    return map[reason] ?? reason;
  };

  const busy =
    loading === 'agents' || loading === 'projects' || loading === 'sessions' || resolvingScope;
  const sessionsLoading = loading === 'sessions' || resolvingScope;
  const selectedSession = sessions.find((session) => session.id === sessionId);
  const canSubmit =
    !submitting && agentId !== '' && projectKey !== '' && selectedSession !== undefined;

  return (
    <div
      className="modal-layer is-open"
      data-testid="import-session-dialog"
      onClick={(event) => {
        if (event.target === event.currentTarget && !submitting) onClose();
      }}
    >
      <div className="modal import-dialog" role="dialog" aria-modal="true" aria-label={copy.title}>
        <div className="modal-head">
          <div className="modal-title">{copy.title}</div>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            data-testid="close-import-session"
            disabled={submitting}
            onClick={onClose}
          >
            {m.common.close}
          </button>
        </div>
        <div className="modal-body">
          <div className="import-hint" data-testid="import-new-session-hint">
            {copy.desc}
          </div>
          <div className="setting-card">
            <div className="setting-row">
              <div className="setting-main">
                <div className="setting-label">{copy.agents}</div>
              </div>
              <div className="setting-control">
                <select
                  className="select"
                  data-testid="import-agent-select"
                  value={agentId}
                  disabled={loading === 'agents' || submitting}
                  onChange={(event) => changeAgent(event.target.value)}
                >
                  <option value="">{copy.selectAgent}</option>
                  {agents.map((agent) => (
                    <option key={agent.id} value={agent.id} disabled={!agent.importable}>
                      {agent.name}
                      {agent.importable ? '' : ` · ${reasonText(agent.unavailableReason)}`}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            {scope !== null ? (
              <div className="setting-row" data-testid="import-scope-project">
                <div className="setting-main">
                  <div className="setting-label">{copy.projects}</div>
                  <div className="setting-desc">{scope.path}</div>
                </div>
                <div className="setting-control">
                  <span className="truncate import-scope-name">{scope.name}</span>
                </div>
              </div>
            ) : (
              <div className="setting-row">
                <div className="setting-main">
                  <div className="setting-label">{copy.projects}</div>
                </div>
                <div className="setting-control">
                  <select
                    className="select"
                    data-testid="import-project-select"
                    value={projectKey}
                    disabled={agentId === '' || loading === 'projects' || submitting}
                    onChange={(event) => selectProject(event.target.value)}
                  >
                    <option value="">{copy.selectProject}</option>
                    {projects.map((project) => (
                      <option key={project.key} value={project.key}>
                        {project.name} · {project.path}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            )}
          </div>
          {!busy && agents.length === 0 && (
            <div className="field-hint">
              {copy.noAgents} {copy.noAgentsDesc}
            </div>
          )}
          {!busy && !scope && agentId !== '' && projects.length === 0 && (
            <div className="field-hint">{copy.noProjects}</div>
          )}

          <div className="import-session-field" data-testid="import-sessions-section">
            <div className="setting-label">{copy.sessions}</div>
            <div className="import-list import-session-list">
              {sessions.map((session) => (
                <button
                  key={session.id}
                  type="button"
                  className={[
                    'import-row',
                    sessionId === session.id ? 'is-active' : '',
                    session.imported ? 'is-disabled' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  data-testid={`import-session-${session.id}`}
                  disabled={session.imported}
                  onClick={() => {
                    if (!session.imported) setSessionId(session.id);
                  }}
                >
                  <div className="li-main">
                    <div className="li-title truncate">{session.title}</div>
                    {session.preview !== '' && (
                      <div className="li-sub truncate">{session.preview}</div>
                    )}
                  </div>
                  {session.imported && <span className="tag">{copy.imported}</span>}
                </button>
              ))}
              {sessionsLoading && <div className="import-hint">{copy.loading}</div>}
              {!sessionsLoading && scopeMissing && (
                <div className="import-hint" data-testid="import-scope-missing">
                  {copy.scopeMissing}
                </div>
              )}
              {!sessionsLoading && !scopeMissing && sessions.length === 0 && (
                <div className="import-hint">
                  {agentId === ''
                    ? copy.selectAgent
                    : !scope && projectKey === ''
                      ? copy.selectProject
                      : copy.noSessions}
                </div>
              )}
            </div>
          </div>

          {error !== null && (
            <ErrorNotice
              error={error}
              testID="import-session-error"
              variant="compact"
              className="field-error"
            />
          )}
        </div>
        <div className="modal-foot">
          <button
            type="button"
            className="btn btn-ghost"
            data-testid="cancel-import-session"
            disabled={submitting}
            onClick={onClose}
          >
            {m.common.cancel}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            data-testid="confirm-import-session"
            disabled={!canSubmit}
            onClick={() => void submit()}
          >
            {submitting ? copy.importing : copy.submit}
          </button>
        </div>
      </div>
    </div>
  );
}
