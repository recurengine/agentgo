import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Modal,
  Pressable,
  ScrollView,
  Text,
  View,
} from 'react-native';
import type { NativeScrollEvent, NativeSyntheticEvent } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import type {
  MobileImportAgent,
  MobileImportPage,
  MobileImportProject,
  MobileImportSession,
  MobileSession,
} from '@agentgo/core/mobile';
import { fillTemplate, formatDateTime } from '@agentgo/i18n';
import { compactProjectPath } from './compact-path.js';
import { importSessionDisplay } from './session-display.js';
import type { RelayOptions } from '../../platform/use-relay.js';
import { useRelay } from '../../platform/use-relay.js';
import { useLanguage, useMessages } from '../../ui/i18n.js';
import { ErrorNotice } from '../../ui/error-notice.js';
import { NavIcon } from '../../ui/icons.js';
import { useTheme } from '../../ui/theme.js';

const PAGE_SIZE = 20;
const IMPORT_TIMEOUT_MS = 60_000;
/** 距列表底部小于该距离时自动加载下一页。 */
const AUTO_LOAD_THRESHOLD = 80;

type Step = 'agents' | 'projects' | 'sessions';

export interface ImportSessionSheetProps {
  visible: boolean;
  relayOptions: RelayOptions | null;
  /** 从项目详情打开时固定导入的项目；不传则手动选择原生项目。 */
  projectId?: string;
  onClose(): void;
  onImported(session: MobileSession): void;
}

export function ImportSessionSheet({
  visible,
  relayOptions,
  projectId,
  onClose,
  onImported,
}: ImportSessionSheetProps): React.ReactElement {
  const m = useMessages();
  const copy = m.mobile.importSessions;
  const { styles, colors } = useTheme();
  const language = useLanguage();
  const relay = useRelay(relayOptions);
  const [step, setStep] = useState<Step>('agents');
  const [agents, setAgents] = useState<MobileImportAgent[]>([]);
  const [agentId, setAgentId] = useState('');
  const [projects, setProjects] = useState<MobileImportProject[]>([]);
  const [projectsCursor, setProjectsCursor] = useState<string | undefined>();
  const [projectsHasMore, setProjectsHasMore] = useState(false);
  const [projectKey, setProjectKey] = useState('');
  const [sessions, setSessions] = useState<MobileImportSession[]>([]);
  const [sessionsCursor, setSessionsCursor] = useState<string | undefined>();
  const [sessionsHasMore, setSessionsHasMore] = useState(false);
  const [selectedSession, setSelectedSession] = useState<MobileImportSession | null>(null);
  const [noProjectSessions, setNoProjectSessions] = useState(false);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [submitError, setSubmitError] = useState<unknown>(null);
  /** 防止一帧内多次 scroll 事件重复触发自动加载。 */
  const autoLoadArmedRef = useRef(true);

  const loadAgents = useCallback(async (): Promise<void> => {
    setError(null);
    setLoading(true);
    try {
      const result = await relay.request<{ agents: MobileImportAgent[] }>(
        'list_import_agents',
        {},
      );
      setAgents(result.agents);
    } catch (caught) {
      setError(caught);
    } finally {
      setLoading(false);
    }
  }, [relay]);

  useEffect(() => {
    if (!visible) return;
    setStep('agents');
    setAgents([]);
    setAgentId('');
    setProjects([]);
    setProjectsCursor(undefined);
    setProjectsHasMore(false);
    setProjectKey('');
    setSessions([]);
    setSessionsCursor(undefined);
    setSessionsHasMore(false);
    setSelectedSession(null);
    setNoProjectSessions(false);
    setLoading(false);
    setSubmitting(false);
    setError(null);
    setSubmitError(null);
    autoLoadArmedRef.current = true;
    void loadAgents();
  }, [visible, loadAgents]);

  const loadProjects = async (nextAgentId: string, cursor?: string): Promise<void> => {
    setError(null);
    setLoading(true);
    try {
      const page = await relay.request<MobileImportPage<MobileImportProject>>(
        'list_import_projects',
        {
          agentId: nextAgentId,
          limit: PAGE_SIZE,
          ...(cursor === undefined ? {} : { cursor }),
        },
      );
      setProjects((previous) =>
        cursor === undefined ? page.items : [...previous, ...page.items],
      );
      setProjectsCursor(page.nextCursor);
      setProjectsHasMore(page.hasMore);
    } catch (caught) {
      setError(caught);
    } finally {
      setLoading(false);
    }
  };

  const loadSessions = async (
    nextAgentId: string,
    nextProjectKey: string,
    cursor?: string,
  ): Promise<void> => {
    setError(null);
    setLoading(true);
    try {
      const page = await relay.request<MobileImportPage<MobileImportSession>>(
        'list_import_sessions',
        {
          agentId: nextAgentId,
          projectKey: nextProjectKey,
          limit: PAGE_SIZE,
          ...(cursor === undefined ? {} : { cursor }),
        },
      );
      setSessions((previous) =>
        cursor === undefined ? page.items : [...previous, ...page.items],
      );
      setSessionsCursor(page.nextCursor);
      setSessionsHasMore(page.hasMore);
    } catch (caught) {
      setError(caught);
    } finally {
      setLoading(false);
    }
  };

  const handleListScroll = (event: NativeSyntheticEvent<NativeScrollEvent>): void => {
    if (loading || !autoLoadArmedRef.current) return;
    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
    if (contentSize.height - contentOffset.y - layoutMeasurement.height > AUTO_LOAD_THRESHOLD) {
      return;
    }
    const loadingMore =
      step === 'projects' && projectsHasMore
        ? loadProjects(agentId, projectsCursor)
        : step === 'sessions' && sessionsHasMore
          ? loadSessions(agentId, projectKey, sessionsCursor)
          : null;
    if (loadingMore === null) return;
    autoLoadArmedRef.current = false;
    void loadingMore.finally(() => {
      autoLoadArmedRef.current = true;
    });
  };

  const resetSessions = (): void => {
    setProjectKey('');
    setSessions([]);
    setSessionsCursor(undefined);
    setSessionsHasMore(false);
    setSelectedSession(null);
    setNoProjectSessions(false);
  };

  const loadProjectSessions = async (nextAgentId: string): Promise<void> => {
    if (projectId === undefined) return;
    setError(null);
    setLoading(true);
    setNoProjectSessions(false);
    try {
      let project: MobileImportProject | undefined;
      let cursor: string | undefined;
      do {
        const page = await relay.request<MobileImportPage<MobileImportProject>>(
          'list_import_projects',
          {
            agentId: nextAgentId,
            registeredProjectId: projectId,
            limit: 100,
            ...(cursor === undefined ? {} : { cursor }),
          },
        );
        project = page.items.find(
          (item) => item.registeredProjectId === projectId,
        );
        if (project !== undefined || !page.hasMore || page.nextCursor === undefined) {
          break;
        }
        cursor = page.nextCursor;
      } while (true);
      if (project === undefined) {
        setLoading(false);
        setNoProjectSessions(true);
        return;
      }
      setProjectKey(project.key);
      await loadSessions(nextAgentId, project.key);
    } catch (caught) {
      setError(caught);
      setLoading(false);
    }
  };

  const selectAgent = (agent: MobileImportAgent): void => {
    setAgentId(agent.id);
    setProjects([]);
    setProjectsCursor(undefined);
    setProjectsHasMore(false);
    resetSessions();
    if (projectId !== undefined) {
      setStep('sessions');
      void loadProjectSessions(agent.id);
      return;
    }
    setStep('projects');
    void loadProjects(agent.id);
  };

  const selectProject = (project: MobileImportProject): void => {
    resetSessions();
    setProjectKey(project.key);
    setStep('sessions');
    void loadSessions(agentId, project.key);
  };

  const goBack = (): void => {
    if (submitting) return;
    if (step === 'sessions') {
      setStep(projectId === undefined ? 'projects' : 'agents');
      return;
    }
    if (step === 'projects') {
      setStep('agents');
      return;
    }
    onClose();
  };

  const submit = async (): Promise<void> => {
    if (selectedSession === null || submitting) return;
    setSubmitError(null);
    setSubmitting(true);
    try {
      const result = await relay.request<{
        session: MobileSession;
        created: boolean;
        projectId: string;
      }>(
        'import_session',
        {
          agentId,
          projectKey,
          nativeSessionId: selectedSession.id,
        },
        { timeout: IMPORT_TIMEOUT_MS },
      );
      onImported(result.session);
      onClose();
    } catch (caught) {
      setSubmitError(caught);
    } finally {
      setSubmitting(false);
    }
  };

  const reasonText = (reason: string): string => {
    const map = copy.unavailableReasons as Record<string, string>;
    return map[reason] ?? reason;
  };

  const stepTitle =
    step === 'agents' ? copy.agents : step === 'projects' ? copy.projects : copy.sessions;
  const scoped = projectId !== undefined;
  const stepNumber = step === 'agents' ? 1 : step === 'projects' ? 2 : scoped ? 2 : 3;
  const stepTotal = scoped ? 2 : 3;
  const retry = (): void => {
    if (step === 'agents') {
      void loadAgents();
    } else if (step === 'projects') {
      void loadProjects(agentId);
    } else if (projectKey === '') {
      void loadProjectSessions(agentId);
    } else {
      void loadSessions(agentId, projectKey);
    }
  };

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={goBack}>
      <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg }} testID="import-session-sheet">
        <View style={styles.dialogHeadWrap}>
          <View style={styles.dialogHead}>
            <Pressable
              testID="import-sheet-back"
              accessibilityRole="button"
              accessibilityLabel={step === 'agents' ? copy.close : copy.back}
              hitSlop={6}
              disabled={submitting}
              style={styles.dialogCloseButton}
              onPress={goBack}
            >
              <NavIcon name={step === 'agents' ? 'x' : 'chevron-left'} size={16} color={colors.text2} />
            </Pressable>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={styles.dialogTitle}>{copy.title}</Text>
              <Text style={styles.dialogSubtitle}>
                {fillTemplate(copy.step, { n: stepNumber, total: stepTotal })} · {stepTitle}
              </Text>
            </View>
          </View>
        </View>

        <Text style={styles.importNewSessionHint} testID="import-new-session-hint">
          {scoped ? copy.descScoped : copy.desc}
        </Text>

        <ErrorNotice error={error} onRetry={retry} />
        <ErrorNotice error={submitError} testID="import-sheet-submit-error" />

        <ScrollView
          style={{ flex: 1 }}
          contentContainerStyle={styles.dirPickerList}
          testID={`import-${step}-list`}
          onScroll={handleListScroll}
          scrollEventThrottle={16}
        >
          {step === 'agents' &&
            agents.map((agent) => (
              <Pressable
                key={agent.id}
                testID={`import-agent-${agent.id}`}
                accessibilityRole="button"
                accessibilityState={{ disabled: !agent.importable }}
                disabled={!agent.importable}
                style={styles.importRow}
                onPress={() => selectAgent(agent)}
              >
                <View style={styles.importRowMain}>
                  <Text style={styles.importRowName} numberOfLines={1}>
                    {agent.name}
                  </Text>
                  {agent.importable ? null : (
                    <Text style={styles.importRowDetail} numberOfLines={1}>
                      {reasonText(agent.unavailableReason ?? '')}
                    </Text>
                  )}
                </View>
                {agent.importable ? (
                  <NavIcon name="chevron-right" size={16} color={colors.muted} />
                ) : (
                  <Text style={styles.dirPickerUpText}>{copy.notImportable}</Text>
                )}
              </Pressable>
            ))}
          {step === 'agents' && loading && agents.length === 0 && (
            <Text style={styles.dirPickerEmpty}>{copy.loading}</Text>
          )}
          {step === 'agents' && !loading && agents.length === 0 && (
            <Text style={styles.dirPickerEmpty}>
              {copy.noAgents} · {copy.noAgentsDesc}
            </Text>
          )}

          {step === 'projects' &&
            projects.map((project) => (
              <Pressable
                key={project.key}
                testID={`import-project-${project.key}`}
                accessibilityRole="button"
                accessibilityLabel={`${project.name} ${project.path} ${fillTemplate(copy.projectSessionCount, { n: project.sessionCount })}`}
                style={styles.importRow}
                onPress={() => selectProject(project)}
              >
                <View style={styles.importRowMain}>
                  <View style={styles.importRowTitleLine}>
                    <Text
                      style={[styles.importRowName, styles.importRowTitleText]}
                      numberOfLines={1}
                    >
                      {project.name}
                    </Text>
                    <Text style={styles.importRowCount}>
                      {fillTemplate(copy.projectSessionCount, { n: project.sessionCount })}
                    </Text>
                  </View>
                  <Text
                    style={styles.importRowPath}
                    numberOfLines={1}
                    ellipsizeMode="middle"
                  >
                    {compactProjectPath(project.path)}
                  </Text>
                </View>
                <NavIcon name="chevron-right" size={16} color={colors.muted} />
              </Pressable>
            ))}
          {step === 'projects' && loading && projects.length === 0 && (
            <Text style={styles.dirPickerEmpty}>{copy.loading}</Text>
          )}
          {step === 'projects' && !loading && projects.length === 0 && (
            <Text style={styles.dirPickerEmpty}>{copy.noProjects}</Text>
          )}

          {step === 'sessions' &&
            sessions.map((session) => {
              const display = importSessionDisplay(session);
              const updatedAt =
                session.updatedAt > 0
                  ? formatDateTime(session.updatedAt, language, {
                      month: '2-digit',
                      day: '2-digit',
                      hour: '2-digit',
                      minute: '2-digit',
                      hour12: false,
                    })
                  : '';
              return (
                <Pressable
                  key={session.id}
                  testID={`import-session-${session.id}`}
                  accessibilityRole="button"
                  accessibilityLabel={`${session.title} ${session.preview}`}
                  accessibilityState={{
                    selected: selectedSession?.id === session.id,
                    disabled: session.imported,
                  }}
                  disabled={session.imported}
                  style={[
                    styles.importRow,
                    selectedSession?.id === session.id
                      ? { backgroundColor: colors.surface2 }
                      : null,
                  ]}
                  onPress={() => setSelectedSession(session)}
                >
                  <View style={styles.importRowMain}>
                    <View style={styles.importRowTitleLine}>
                      <Text
                        style={[styles.importRowName, styles.importRowTitleText]}
                        numberOfLines={1}
                      >
                        {display.title}
                      </Text>
                      {updatedAt !== '' && (
                        <Text style={styles.importRowCount}>{updatedAt}</Text>
                      )}
                    </View>
                    {display.detail !== '' && (
                      <Text
                        style={
                          display.detailIsPath
                            ? styles.importRowPath
                            : styles.importRowDetail
                        }
                        numberOfLines={1}
                        ellipsizeMode={display.detailIsPath ? 'middle' : 'tail'}
                      >
                        {display.detail}
                      </Text>
                    )}
                  </View>
                  {session.imported ? (
                    <Text style={styles.dirPickerUpText}>{copy.imported}</Text>
                  ) : selectedSession?.id === session.id ? (
                    <NavIcon name="check" size={16} color={colors.accentFg} />
                  ) : null}
                </Pressable>
              );
            })}
          {step === 'sessions' && !loading && noProjectSessions && (
            <Text style={styles.dirPickerEmpty} testID="import-no-project-sessions">
              {copy.noProjectSessions}
            </Text>
          )}
          {step === 'sessions' && loading && sessions.length === 0 && (
            <Text style={styles.dirPickerEmpty}>{copy.loading}</Text>
          )}
          {step === 'sessions' && !loading && !noProjectSessions && sessions.length === 0 && (
            <Text style={styles.dirPickerEmpty}>{copy.noSessions}</Text>
          )}

          {step === 'projects' && loading && projects.length > 0 && (
            <Text style={styles.dirPickerEmpty}>{copy.loading}</Text>
          )}
          {step === 'sessions' && loading && sessions.length > 0 && (
            <Text style={styles.dirPickerEmpty}>{copy.loading}</Text>
          )}
        </ScrollView>

        {step === 'sessions' && (
          <View style={[styles.dialogFooter, styles.importSheetFooter]}>
            <Text style={[styles.dialogSubtitle, { flex: 1, minWidth: 0 }]} numberOfLines={1}>
              {selectedSession === null
                ? copy.selectSession
                : selectedSession.imported
                  ? copy.importedHint
                  : selectedSession.title}
            </Text>
            <Pressable
              testID="confirm-import-session"
              accessibilityRole="button"
              accessibilityState={{ disabled: submitting || selectedSession === null }}
              disabled={submitting || selectedSession === null}
              style={[
                styles.button,
                styles.importSheetAction,
                submitting || selectedSession === null ? styles.dialogPrimaryDisabled : null,
              ]}
              onPress={() => void submit()}
            >
              <Text
                style={[
                  styles.buttonText,
                  styles.dialogActionText,
                  submitting || selectedSession === null
                    ? styles.dialogPrimaryDisabledText
                    : null,
                ]}
              >
                {submitting ? copy.importing : copy.submit}
              </Text>
            </Pressable>
          </View>
        )}
      </SafeAreaView>
    </Modal>
  );
}
