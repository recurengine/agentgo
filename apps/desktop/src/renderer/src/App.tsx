import { useEffect, useMemo, useRef, useState } from 'react';
import type { DaemonClient } from '@agentgo/client/daemon';
import { resolveMessages } from '@agentgo/i18n';
import { MessagesProvider } from './lib/i18n.js';
import { useAgentActions } from './hooks/use-agent-actions.js';
import { useAgentSelection, useNavigation, useSessionList } from './hooks/use-app-state.js';
import { useComposer } from './hooks/use-composer.js';
import {
  createDesktopSessionDraftStore,
  type DesktopSessionDraftStore,
} from './lib/session-draft-store.js';
import {
  useDesktopSettings,
  type DesktopSettingsController,
} from './hooks/use-desktop-settings.js';
import { useProjects } from './hooks/use-projects.js';
import { useSidebar } from './hooks/use-sidebar.js';
import type { DesktopSettings } from './lib/settings.js';
import { adaptDaemonCloud, type CloudUi } from './lib/cloud-ui.js';
import { toolbarState } from './lib/toolbar.js';
import { modelKey } from './lib/model-picker.js';
import {
  useDaemonConnection,
} from './hooks/use-daemon-connection.js';
import { useDaemonCatalogs } from './hooks/use-daemon-catalogs.js';
import { useCloudAccount } from './hooks/use-cloud-account.js';
import { useSessionCreation } from './hooks/use-session-creation.js';
import { sortProjectsForNewSession } from '@agentgo/core/projects';
import { useSessionActions } from './hooks/use-session-actions.js';
import type { ShareWorkspaceFile } from '../../shared/file-share.js';
import type { TrayReport } from '../../shared/tray-status.js';
import type {
  FileContextMenuActionPayload,
  ShowFileContextMenuPayload,
} from '../../shared/file-context-menu.js';
import type { DesktopUpdateApi } from '../../shared/updates.js';
import { useSessionChat } from './hooks/use-session-chat.js';
import { useSessionSync } from './hooks/use-session-sync.js';
import { useSessionTabs } from './hooks/use-session-tabs.js';
import { useSessionFilesView } from './hooks/use-session-files-view.js';
import { buildTurnSummaries, groupTranscriptEntries } from '@agentgo/core/transcript';
import { BUNDLED_PRESET_CATALOG } from '@agentgo/llm/presets';
import { EffortLevel } from '@agentgo/proto/daemon';
import type { Session } from '@agentgo/client/daemon';
import {
  ImportSessionDialog,
  type ImportScopeProject,
} from './imports/ImportSessionDialog.js';
import { upsertSession } from './lib/session-list.js';
import { ProviderDialog } from './providers/ProviderDialog.js';
import { ProviderDeleteDialog } from './providers/ProviderDeleteDialog.js';
import { useProviderUsage } from './providers/usage/use-provider-usage.js';
import { ProviderUsageConfigDialog } from './providers/usage/ProviderUsageConfigDialog.js';
import { ProjectSessionDialog } from './projects/ProjectSessionDialog.js';
import { ProjectSessionSettingsPanel } from './projects/ProjectSessionSettingsPanel.js';
import { ProjectDeleteDialog } from './projects/ProjectDeleteDialog.js';
import { ProjectActionMenu } from './projects/ProjectActionMenu.js';
import { ProjectsListPane } from './projects/ProjectsListPane.js';
import { ProjectsPage } from './projects/ProjectsPage.js';
import { SessionActionMenu } from './sessions/SessionActionMenu.js';
import { SessionDeleteDialog } from './sessions/SessionDeleteDialog.js';
import { SessionRenameDialog } from './sessions/SessionRenameDialog.js';
import { SessionHeader } from './sessions/SessionHeader.js';
import { useTranscriptExpansionState } from './chat/transcript-expansion.js';
import { SessionsListPane } from './sessions/SessionsListPane.js';
import { SessionsPage } from './sessions/SessionsPage.js';
import { ToastRegion } from './toast/ToastRegion.js';
import { useToasts } from './toast/use-toasts.js';
import { StatsPage } from './stats/StatsPage.js';
import { AppShell } from './shell/AppShell.js';
import { WindowChrome } from './shell/WindowChrome.js';
import { NAV, type NavKey } from './shell/nav.js';
import { AgentsListPane } from './agents/AgentsListPane.js';
import { AgentsPage } from './agents/AgentsPage.js';
import { ProvidersListPane } from './providers/ProvidersListPane.js';
import { ProvidersPage } from './providers/ProvidersPage.js';
import { SettingsListPane } from './settings/SettingsListPane.js';
import { SettingsPage } from './settings/SettingsPage.js';
import { DesktopUpdateProvider } from './updates/update-context.js';
import { DesktopUpdateGate } from './updates/DesktopUpdateGate.js';
import type {
  ComposeFeedbackMailPayload,
  DiagnosticLogInfo,
  OpenLogDirectoryResult,
} from '../../shared/diagnostics.js';

export { NAV, type NavKey };

declare global {
  interface Window {
    agentgo: {
      platform?: NodeJS.Platform;
      updates?: DesktopUpdateApi;
      getPathForFile?(file: File): string;
      resolveWorkspaceFilePath?(projectPath: string, relativePath: string): string | null;
      showFileContextMenu?(payload: ShowFileContextMenuPayload): void;
      onFileContextMenuAction?(
        callback: (payload: FileContextMenuActionPayload) => void,
      ): () => void;
      shareWorkspaceFile?: ShareWorkspaceFile;
      openWorkspaceFile?(projectPath: string, relativePath: string): void;
      revealWorkspaceFile?(projectPath: string, relativePath: string): void;
      openDirectory?(
        directory: string,
      ): Promise<{ opened: boolean; path: string }>;
      getDaemonEndpoint(): Promise<{ port: number; token: string }>;
      writeClipboardText?(text: string): Promise<boolean>;
      pickDirectory(): Promise<string | null>;
      setKeepAwake(enabled: boolean): Promise<boolean>;
      openPowerSettings(): Promise<boolean>;
      diagnostics?: {
        getLogInfo(): Promise<DiagnosticLogInfo>;
        openLogDirectory(): Promise<OpenLogDirectoryResult>;
        composeMail(payload: ComposeFeedbackMailPayload): Promise<boolean>;
      };
      setLanguage?(language: 'zh-CN' | 'en'): void;
      onNavigate?(callback: (target: 'settings') => void): () => void;
      reportTrayStatus(report: TrayReport): void;
      windowControl: {
        minimize(): void;
        toggleMaximize(): void;
        close(): void;
        isMaximized(): Promise<boolean>;
        onMaximizedChange(callback: (maximized: boolean) => void): () => void;
      };
    };
  }
}

export interface AppProps {
  daemonClient?: DaemonClient;
  createServer?: (options: { baseUrl: string; token?: string }) => CloudUi;
  initialSettings?: DesktopSettings;
  storage?: Pick<Storage, 'getItem' | 'setItem'>;
  draftStore?: DesktopSessionDraftStore;
  /** Dev-only Vite env override; never persisted into settings. */
  serverUrlOverride?: string | null;
}

interface AppContentProps extends Omit<
  AppProps,
  'initialSettings' | 'storage' | 'serverUrlOverride'
> {
  controller: DesktopSettingsController;
  storage: Pick<Storage, 'getItem' | 'setItem'>;
  draftStore: DesktopSessionDraftStore;
}

export function App(props: AppProps = {}): React.ReactElement {
  const storage = props.storage ?? globalThis.localStorage;
  const [fallbackDraftStore] = useState(createDesktopSessionDraftStore);
  const draftStore = props.draftStore ?? fallbackDraftStore;
  const controller = useDesktopSettings({
    initialSettings: props.initialSettings,
    storage,
    serverUrlOverride: props.serverUrlOverride,
  });
  return (
    <MessagesProvider language={controller.settings.language}>
      <DesktopUpdateProvider>
      <AppContent
        {...(props.daemonClient === undefined ? {} : { daemonClient: props.daemonClient })}
        {...(props.createServer === undefined ? {} : { createServer: props.createServer })}
        controller={controller}
        storage={storage}
        draftStore={draftStore}
      />
      </DesktopUpdateProvider>
    </MessagesProvider>
  );
}

function AppContent({
  daemonClient,
  createServer,
  controller,
  storage,
  draftStore,
}: AppContentProps): React.ReactElement {
  const {
    settings,
    updateSettings,
    updateRuntimeServerUrl,
    updateSidebarWidth,
    serverUrl,
    devServerUrlOverride,
  } = controller;
  const t = resolveMessages(settings.language);
  const {
    nav,
    setNav,
    settingsGroup,
    setSettingsGroup,
  } = useNavigation();
  useEffect(() => {
    window.agentgo?.setLanguage?.(settings.language);
  }, [settings.language]);
  useEffect(() => {
    return window.agentgo?.onNavigate?.((target) => {
      if (target === 'settings') {
        setNav('settings');
        setSettingsGroup('general');
      }
    });
  }, [setNav, setSettingsGroup]);
  const { sessions, setSessions, selected, setSelected } = useSessionList();
  const {
    agents,
    setAgents,
    agentId,
    setAgentId,
    mode,
    setMode,
    viewedAgentId,
    setViewedAgentId,
  } = useAgentSelection();
  const { toasts, pushToast, pushErrorToast, dismissToast } = useToasts();
  const {
    appRef,
    sidebarWidth,
    onResizerPointerDown,
    onResizerPointerMove,
    onResizerPointerUp,
    onResizerPointerCancel,
    onResizerKeyDown,
    onResizerDoubleClick,
  } = useSidebar({
    initialWidth: settings.sidebarWidth,
    persistWidth: updateSidebarWidth,
  });
  const defaultAgentId = agents.find((agent) => agent.isDefault)?.id ?? '';

  const {
    client,
    daemonError,
    recoverDaemon,
    setDaemonReachable,
    invalidateSessionList,
  } = useDaemonConnection({
    daemonClient,
    language: settings.language,
    setAgents,
    setSessions,
    setAgentId,
  });

  const {
    tab,
    setTab,
    changes,
    sessionFiles,
    tabError,
  } = useSessionTabs({ client, selected });

  const {
    projects,
    projectId,
    setProjectId,
    projectBranches,
    projectBranchesProjectId,
    projectWorktrees,
    projectSessions,
    setProjectSessions,
    projectTab,
    setProjectTab,
    projectMenu,
    setProjectMenu,
    projectDeleteTargetId,
    setProjectDeleteTargetId,
    loadProjects,
    recordProjectSelection,
    addProject,
    openProjectMenu,
    deleteProject,
  } = useProjects({
    client,
    nav,
    sessions,
    setSessions,
    setSelected,
    reportError: pushErrorToast,
    pushToast,
  });

  const [projectSession, setProjectSession] = useState<{
    projectId: string;
    sessionId: string | null;
    scrollTop: number;
  } | null>(null);
  const inProjectSession =
    nav === 'projects' &&
    selected !== null &&
    projectSession?.projectId === projectId &&
    projectSession.sessionId === selected;
  const showSession = nav === 'sessions' || inProjectSession;
  const transcriptExpansion = useTranscriptExpansionState(showSession ? selected : null);

  useEffect(() => {
    if (projectSession && (nav !== 'projects' || projectSession.projectId !== projectId)) {
      setProjectSession(null);
    }
  }, [nav, projectId, projectSession]);

  const backToProject = (): void => {
    setProjectSession((current) => current && { ...current, sessionId: null });
  };

  const filesView = useSessionFilesView({
    client,
    sessionId: selected,
    files: sessionFiles,
  });

  const {
    chat,
    setChat,
    lastSeqRef,
    scrollRef: chatScrollRef,
    stickToBottomRef,
    lastScrollTopRef,
    onScroll: handleChatScroll,
    showScrollToBottom,
    scrollToBottom,
    interrupt,
    respondPermission,
    respondPlanApproval,
  } = useSessionChat({ client, selected, visible: showSession, tab });

  const selectSession = (sessionId: string): void => {
    scrollToBottom();
    setSelected(sessionId);
    setTab('chat');
  };

  const [promptSuggestion, setPromptSuggestion] = useState<{
    sessionId: string;
    text: string;
  } | null>(null);
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  useEffect(() => {
    setPromptSuggestion(null);
  }, [selected]);
  useEffect(() => {
    if (chat.status !== 'completed') setPromptSuggestion(null);
  }, [chat.status]);

  const daemonCloud = useMemo<CloudUi | null>(
    () => (client === null ? null : adaptDaemonCloud(client)),
    [client],
  );
  // 登录与轮询始终经 Daemon；createServer 仅用于测试注入手机/目录 fake。
  const cloudUi = useMemo<CloudUi | null>(() => {
    if (daemonCloud === null) return null;
    if (createServer === undefined) return daemonCloud;
    const testServer = createServer({ baseUrl: serverUrl });
    return {
      auth: daemonCloud.auth,
      mobile: testServer.mobile,
      llm: testServer.llm,
    };
  }, [daemonCloud, createServer, serverUrl]);

  const catalogs = useDaemonCatalogs({
    client,
    nav,
    setAgents,
    agentId,
    sessions,
    selected,
    setChat,
    reportError: pushErrorToast,
    cloudUi,
    serverUrl,
    storage,
  });
  const {
    models,
    modelsAgentId,
    model,
    modelProviderId,
    effort,
    setModel,
    setModelProviderId,
    setEffort,
    modelGroups,
    hiddenUnauthenticatedModels,
    sendBlockedReason,
    configuredDefaultKey,
    selectModel,
    selectModelProvider,
    applyEffortToSession,
    updateDefaultModel,
    clearDefaultModel,
    providers,
    providerId,
    officialSubscriptions,
    officialAgentId,
    providerRevision,
    bumpProviderRevision,
    presetCatalog,
    providerDialog,
    providerDeleteTargetId,
    usageConfigProviderId,
    setProviderDialog,
    setProviderDeleteTargetId,
    setUsageConfigProviderId,
    openAddProvider,
    selectProvider,
    selectOfficialSubscription,
    openEditProvider,
    saveProvider,
    startProviderOAuth,
    pollProviderOAuth,
    deleteProvider,
    detectAgents,
    resetPresetCatalog,
  } = catalogs;

  const {
    agentActions,
    installAgent,
    upgradeAgent,
    reinstallAgent,
    makeDefaultAgent,
    clearDefaultAgent,
  } = useAgentActions({
    client,
    detectAgents,
    pushToast,
    reportError: pushErrorToast,
    setAgents,
    setAgentId,
  });

  const providerUsage = useProviderUsage({
    client,
    active: nav === 'providers',
    revision: providerRevision,
  });

  // 服务器运行时地址变化时，清理由页面 hook 持有的服务端派生状态。
  const handleServerRuntimeChanged = (): void => {
    resetPresetCatalog();
  };

  const {
    loggedIn,
    user,
    serverHealth,
    setServerHealth,
    serverHealthNonce,
    setServerHealthNonce,
    serverUrlDraft,
    setServerUrlDraft,
    serverUrlError,
    setServerUrlError,
    saveServerUrl,
    loginBusy,
    loginError,
    loginFlow,
    loginCopied,
    startGitHubLogin,
    copyLoginCode,
    openGitHubVerification,
    cancelLogin,
    logout,
    mobileAccessEnabled,
    mobileRelay,
    mobileBusy,
    mobileError,
    enableMobileAccess,
    refreshMobileLoginCredential,
    createPermanentLoginCredential,
    revokePermanentLoginCredential,
    hasPermanentCredential,
    permanentCredentialMissing,
    disableMobileAccess,
    loginCredentialPayload,
    loginCredentialExpiresAt,
    pairedDevices,
    revokeMobileDevice,
    resetMobilePairingKey,
    mobileNotice,
  } = useCloudAccount({
    client,
    cloudUi,
    settings,
    serverUrl,
    devServerUrlOverride,
    updateRuntimeServerUrl,
    t,
    settingsGroup,
    nav,
    onServerRuntimeChanged: handleServerRuntimeChanged,
  });

  useEffect(() => {
    if (client === null && daemonError !== null) {
      window.agentgo?.updates?.serverReady?.();
    }
  }, [client, daemonError]);

  const {
    sessionMenu,
    sessionDeleteTargetId,
    sessionRenameTargetId,
    openSessionMenu,
    requestDeleteSession,
    requestRenameSession,
    openWorkingDirectory,
    closeSessionDeleteDialog,
    closeSessionRenameDialog,
    deleteSession,
    renameSession,
  } = useSessionActions({
    client,
    nav,
    sessions,
    setSessions,
    setProjectSessions,
    setSelected,
    pushToast,
    invalidateSessionList,
  });

  const { loading: chatLoading } = useSessionSync({
    client,
    selected,
    chat,
    setChat,
    lastSeqRef,
    setSessions,
    setProjectSessions,
    setAgentId,
    setModel,
    setModelProviderId,
    setEffort,
    setMode,
    setDaemonReachable,
    recoverDaemon,
    onPromptSuggestion: (payload, sessionId) => {
      if (sessionId !== selectedRef.current) return;
      setPromptSuggestion({ sessionId, text: payload.suggestion });
    },
  });

  const {
    sessionDialogMode,
    setSessionDialogMode,
    sessionBranches,
    sessionBranchesProjectId,
    sessionBranchesLoading,
    sessionDialogError,
    projectForm,
    openProjectSessionDialog,
    openNewChatDialog,
    changeSessionProject,
    changeSessionForm,
    createSessionFromDialog,
    cancelBranchRequests,
  } = useSessionCreation({
    client,
    nav,
    projectId,
    selected,
    sessions,
    projects,
    agents,
    agentId,
    projectBranches,
    projectBranchesProjectId,
    model,
    modelsAgentId,
    models,
    effort,
    setAgentId,
    setModel,
    setModelProviderId,
    setEffort,
    setMode,
    setChat,
    setSessions,
    setSelected,
    setTab,
    setNav,
    setProjectId,
    reportError: pushErrorToast,
    setProjectMenu,
    setProjectDeleteTargetId,
    loadProjects,
    recordProjectSelection,
  });

  const toolbar = toolbarState(chat.status);
  const turnSummaries = useMemo(
    () => buildTurnSummaries(chat.durableRows),
    [chat.durableRows],
  );
  const transcriptEntries = useMemo(
    () =>
      groupTranscriptEntries(chat.items, turnSummaries, {
        mergeProcessSteps: !settings.showToolCallBlocks,
      }),
    [chat.items, turnSummaries, settings.showToolCallBlocks],
  );
  const selectedProject = projects.find((project) => project.id === projectId) ?? null;

  const [importOpen, setImportOpen] = useState(false);
  const [importScope, setImportScope] = useState<ImportScopeProject | null>(null);

  const openImportDialog = (scope: ImportScopeProject | null): void => {
    setImportScope(scope);
    setImportOpen(true);
  };

  const handleImportedSession = (session: Session): void => {
    if (session.agentId.length > 0) setAgentId(session.agentId);
    if (session.desiredModel !== undefined) {
      setModel({
        providerId: session.desiredModel.providerId,
        modelId: session.desiredModel.modelId,
      });
      setModelProviderId(session.desiredModel.providerId);
    }
    if (session.desiredEffort !== EffortLevel.UNSPECIFIED) {
      setEffort(session.desiredEffort);
    }
    if (session.desiredMode.length > 0) setMode(session.desiredMode);
    setSessions((previous) => upsertSession(previous, session));
    setSelected(session.id);
    setTab('chat');
    setNav('sessions');
    void loadProjects().catch((error: unknown) =>
      pushErrorToast(error instanceof Error ? error : 'load projects failed'),
    );
  };

  const selectedSession =
    selected === null ? undefined : sessions.find((session) => session.id === selected);
  const currentAgentId = selectedSession?.agentId ?? agentId;

  const composer = useComposer({
    client,
    selected,
    projectPath: selectedSession?.projectPath,
    chat,
    setChat,
    stickToBottomRef,
    agents,
    agentId,
    mode,
    currentAgentId,
    sendBlockedReason,
    toolbar,
    t,
    language: settings.language,
    models,
    model,
    effort,
    setAgentId,
    setMode,
    setModel,
    setModelProviderId,
    setEffort,
    setSessions,
    reportError: pushErrorToast,
    draftStore,
    draftScope: serverUrl.length > 0 ? serverUrl : 'local',
    promptSuggestion:
      promptSuggestion !== null && promptSuggestion.sessionId === selected
        ? promptSuggestion.text
        : null,
    onDismissPromptSuggestion: () => setPromptSuggestion(null),
  });
  const {
    input,
    composerRef,
    fileInputRef,
    commandIndex,
    setCommandIndex,
    pendingImages,
    attachmentUrls,
    composerDragActive,
    attachmentFallbackHint,
    readyCount,
    attachmentsBusy,
    commandDraft,
    commandItems,
    slashState,
    refreshSlashCommands,
    agentModes,
    effectiveMode,
    onInputChange,
    onCompositionStart,
    onCompositionEnd,
    onBlur,
    onPaste,
    onKeyDown,
    selectAgentCommand,
    onFileInput,
    onRemoveImage,
    onRetryImage,
    onSend,
    onDragOver,
    onDragLeave,
    onDrop,
    switchAgent,
    switchMode,
    promptSuggestionText,
    queuedPrompts,
    queuedPromptError,
    removeQueuedPrompt,
    retryQueuedPrompt,
  } = composer;
  const installedAgents = agents.filter((agent) => agent.installed);

  const agentName = (id: string): string => agents.find((agent) => agent.id === id)?.name ?? id;

  if (daemonError !== null) {
    return (
      <WindowChrome>
        <div className="boot-error" data-testid="daemon-error">
          <h1>agentgo</h1>
          <p>{daemonError}</p>
        </div>
      </WindowChrome>
    );
  }

  const userLabel =
    !loggedIn ? '' : user?.name?.trim() || user?.email?.trim() || '';
  const userInitial =
    userLabel === '' ? '' : ([...userLabel][0] ?? '').toUpperCase();

  const openAccountSettings = (): void => {
    setNav('settings');
    setSettingsGroup('user');
  };

  return (
    <WindowChrome>
      <AppShell
      appRef={appRef}
      wide={nav === 'statistics'}
      nav={nav}
      labels={{
        nav: t.desktop.nav,
        closeWindow: t.desktop.shell.closeWindow,
        minimizeWindow: t.desktop.shell.minimizeWindow,
        maximizeWindow: t.desktop.shell.maximizeWindow,
        resizeSidebar: t.desktop.shell.resizeSidebar,
        mainNavigation: t.desktop.shell.mainNavigation,
        login: t.common.login,
        account: t.common.account,
      }}
      loggedIn={loggedIn}
      userLabel={userLabel}
      userInitial={userInitial}
      onNavigate={(key) => {
        setNav(key);
      }}
      onAccountClick={openAccountSettings}
      showSidebar={nav !== 'statistics'}
      sidebarWidth={sidebarWidth}
      onResizerPointerDown={onResizerPointerDown}
      onResizerPointerMove={onResizerPointerMove}
      onResizerPointerUp={onResizerPointerUp}
      onResizerPointerCancel={onResizerPointerCancel}
      onResizerKeyDown={onResizerKeyDown}
      onResizerDoubleClick={onResizerDoubleClick}
      list={
        nav === 'statistics' ? null : (
        <>
        {nav === 'sessions' && (
          <SessionsListPane
            t={t}
            projects={projects}
            agents={agents}
            client={client}
            sessions={sessions}
            selected={selected}
            sessionMenu={sessionMenu}
            onSelectSession={selectSession}
            onOpenSessionMenu={openSessionMenu}
            onNewChat={() => void openNewChatDialog()}
            onImportSessions={() => openImportDialog(null)}
          />
        )}
        {nav === 'projects' && (
          <ProjectsListPane
            projects={projects}
            projectId={projectId}
            projectMenu={projectMenu}
            addDisabled={client === null}
            onAddProject={() => void addProject()}
            onSelectProject={(id) => {
              if (id === projectId) backToProject();
              else setProjectId(id);
            }}
            onOpenMenu={openProjectMenu}
          />
        )}
        {nav === 'agents' && (
          <AgentsListPane
            agents={agents}
            agentId={agentId}
            viewedAgentId={viewedAgentId}
            agentActions={agentActions}
            onSelect={setViewedAgentId}
          />
        )}
        {nav === 'providers' && (
          <ProvidersListPane
            providers={providers}
            officialSubscriptions={officialSubscriptions}
            providerId={providerId}
            officialAgentId={officialAgentId}
            usage={providerUsage}
            onSelectProvider={selectProvider}
            onSelectOfficial={selectOfficialSubscription}
            onAddProvider={openAddProvider}
          />
        )}
        {nav === 'settings' && (
          <SettingsListPane
            settingsGroup={settingsGroup}
            setSettingsGroup={setSettingsGroup}
          />
        )}
        </>
        )
      }
      contentHead={
        <>
          {showSession && selected !== null ? (
            <SessionHeader
              t={t}
              selectedId={selected}
              onBack={inProjectSession ? backToProject : undefined}
              selectedSession={selectedSession}
              status={chat.status}
              tab={tab}
              changesCount={changes.length}
              filesCount={sessionFiles.length}
              contextUsage={chat.contextUsage}
              onSelectTab={setTab}
            />
          ) : (
            <span className="content-head-label">{t.desktop.nav[nav]}</span>
          )}
        </>
      }
      detail={
        <>
        {nav === 'statistics' && <StatsPage client={client} />}
        {showSession && (
          <SessionsPage
            t={t}
            projects={projects}
            selected={selected}
            tab={tab}
            projectPath={selectedSession?.projectPath}
            insertFilePaths={composer.insertFilePaths}
            fileDragProps={composer.fileDragProps}
            showScrollToBottom={showScrollToBottom}
            onScrollToBottom={scrollToBottom}
            onSelectTab={setTab}
            transcript={{
              t,
              sessionId: selected ?? '',
              client,
              chat,
              loading: chatLoading,
              entries: transcriptEntries,
              turnSummaries,
              attachmentUrls,
              scrollRef: chatScrollRef,
              stickToBottomRef,
              lastScrollTopRef,
              onScroll: handleChatScroll,
              onRespondPermission: respondPermission,
              onRespondPlanApproval: respondPlanApproval,
              expansion: transcriptExpansion,
            }}
            composer={{
              t,
              toolbar,
              suggestion: promptSuggestionText,
              input: {
                value: input,
                textareaRef: composerRef,
                onChange: onInputChange,
                onCompositionStart,
                onCompositionEnd,
                onBlur,
                onPaste,
                onKeyDown,
              },
              slash: {
                draft: commandDraft,
                items: commandItems,
                index: commandIndex,
                status: slashState.status,
                ...(slashState.code === undefined ? {} : { code: slashState.code }),
                ...(slashState.detail === undefined ? {} : { detail: slashState.detail }),
                onSelect: selectAgentCommand,
                onHover: setCommandIndex,
                onRetry: refreshSlashCommands,
              },
              attachments: {
                images: pendingImages,
                hint: attachmentFallbackHint,
                fileInputRef,
                onFileInput,
                onRemove: onRemoveImage,
                onRetry: onRetryImage,
              },
              agent: {
                id: agentId,
                currentId: currentAgentId,
                installed: installedAgents,
                name: agentName,
                modes: agentModes,
                effectiveMode,
                onSwitch: switchAgent,
                onSwitchMode: switchMode,
              },
              model: {
                groups: modelGroups,
                hiddenUnauthenticatedCount: hiddenUnauthenticatedModels,
                providerId: model?.providerId ?? modelProviderId,
                model,
                effort,
                onSelectProvider: selectModelProvider,
                onSelectModel: (ref) => void selectModel(modelKey(ref)),
                onSelectEffort: (level) => void applyEffortToSession(level),
              },
              send: {
                blockedReason: sendBlockedReason,
                readyCount,
                attachmentsBusy,
                onSend,
                onInterrupt: () => void interrupt(),
                canSteer: composer.canSteer,
                hasQueuedPrompt: queuedPrompts.length > 0,
              },
              drag: {
                active: composerDragActive,
                onDragOver,
                onDragLeave,
                onDrop,
              },
              queued: {
                prompts: queuedPrompts,
                error: queuedPromptError,
                client,
                sessionId: selected ?? '',
                previewUrls: attachmentUrls,
                onRemove: removeQueuedPrompt,
                onRetry: retryQueuedPrompt,
              },
            }}
            changes={changes}
            sessionFiles={sessionFiles}
            filesView={filesView}
            tabError={tabError}
          />
        )}

        {nav === 'projects' && !inProjectSession && (
          <ProjectsPage
            key={projectId}
            initialScrollTop={projectSession?.projectId === projectId ? projectSession.scrollTop : 0}
            project={selectedProject}
            projectTab={projectTab}
            projectSessions={projectBranchesProjectId === projectId ? projectSessions : []}
            projectBranches={projectBranches}
            projectWorktrees={projectWorktrees}
            sessionDialogDisabled={client === null || selectedProject?.available === false}
            importDisabled={client === null}
            onSelectTab={setProjectTab}
            sessionMenu={sessionMenu}
            onOpenSession={(sessionId, scrollTop) => {
              if (projectId === null) return;
              setProjectSession({ projectId, sessionId, scrollTop });
              selectSession(sessionId);
            }}
            onOpenSessionMenu={openSessionMenu}
            onOpenSessionDialog={() => void openProjectSessionDialog()}
            settingsPanel={
              projectTab === 'settings' && selectedProject !== null ? (
                <ProjectSessionSettingsPanel
                  projectId={selectedProject.id}
                  isGit={selectedProject.isGit === true}
                  agents={agents}
                  client={client}
                />
              ) : null
            }
            onImportSessions={() =>
              openImportDialog(
                selectedProject === null
                  ? null
                  : {
                      id: selectedProject.id,
                      path: selectedProject.path,
                      name: selectedProject.name,
                    },
              )
            }
            agentName={agentName}
          />
        )}

        {nav === 'agents' && (
          <AgentsPage
            agents={agents}
            agentId={agentId}
            viewedAgentId={viewedAgentId}
            agentActions={agentActions}
            sessions={sessions}
            makeDefaultAgent={makeDefaultAgent}
            detectAgents={detectAgents}
            installAgent={installAgent}
            upgradeAgent={upgradeAgent}
            reinstallAgent={reinstallAgent}
          />
        )}

        {nav === 'providers' && (
          <ProvidersPage
            providers={providers}
            officialSubscriptions={officialSubscriptions}
            providerId={providerId}
            officialAgentId={officialAgentId}
            models={models}
            usage={providerUsage}
            onEditProvider={openEditProvider}
            onDeleteProvider={setProviderDeleteTargetId}
            onOpenUsageConfig={setUsageConfigProviderId}
            onAddProvider={openAddProvider}
          />
        )}


        {nav === 'settings' && (
          <SettingsPage
            settingsGroup={settingsGroup}
            onOpenAccount={openAccountSettings}
            settings={settings}
            updateSettings={updateSettings}
            agents={agents}
            defaultAgentId={defaultAgentId}
            makeDefaultAgent={makeDefaultAgent}
            clearDefaultAgent={clearDefaultAgent}
            models={models}
            configuredDefaultKey={configuredDefaultKey}
            updateDefaultModel={updateDefaultModel}
            clearDefaultModel={clearDefaultModel}
            loggedIn={loggedIn}
            user={user}
            t={t}
            loginFlow={loginFlow}
            loginBusy={loginBusy}
            loginError={loginError}
            loginCopied={loginCopied}
            startGitHubLogin={startGitHubLogin}
            copyLoginCode={copyLoginCode}
            openGitHubVerification={openGitHubVerification}
            cancelLogin={cancelLogin}
            logout={logout}
            serverUrl={serverUrl}
            serverUrlDraft={serverUrlDraft}
            setServerUrlDraft={setServerUrlDraft}
            serverUrlError={serverUrlError}
            setServerUrlError={setServerUrlError}
            saveServerUrl={saveServerUrl}
            serverHealth={serverHealth}
            setServerHealth={setServerHealth}
            serverHealthNonce={serverHealthNonce}
            setServerHealthNonce={setServerHealthNonce}
            client={client}
            mobileAccessEnabled={mobileAccessEnabled}
            mobileRelay={mobileRelay}
            mobileBusy={mobileBusy}
            enableMobileAccess={enableMobileAccess}
            refreshMobileLoginCredential={refreshMobileLoginCredential}
            createPermanentLoginCredential={createPermanentLoginCredential}
            revokePermanentLoginCredential={revokePermanentLoginCredential}
            hasPermanentCredential={hasPermanentCredential}
            permanentCredentialMissing={permanentCredentialMissing}
            disableMobileAccess={disableMobileAccess}
            loginCredentialPayload={loginCredentialPayload}
            loginCredentialExpiresAt={loginCredentialExpiresAt}
            pairedDevices={pairedDevices}
            revokeMobileDevice={revokeMobileDevice}
            resetMobilePairingKey={resetMobilePairingKey}
            mobileNotice={mobileNotice}
            mobileError={mobileError}
          />
        )}

        <ToastRegion toasts={toasts} onDismiss={dismissToast} />
        </>
      }
      overlays={
        <>
      <ProviderDeleteDialog
        open={providerDeleteTargetId !== null}
        provider={providers.find((item) => item.providerId === providerDeleteTargetId)}
        onClose={() => setProviderDeleteTargetId(null)}
        onConfirm={deleteProvider}
      />
      <ProviderUsageConfigDialog
        open={usageConfigProviderId !== null}
        providerId={usageConfigProviderId}
        providerName={
          providers.find((item) => item.providerId === usageConfigProviderId)?.name ?? ''
        }
        client={client}
        onClose={() => setUsageConfigProviderId(null)}
        onSaved={bumpProviderRevision}
      />
      <ProviderDialog
        open={providerDialog !== null}
        mode={providerDialog?.mode ?? 'create'}
        catalog={presetCatalog?.catalog ?? BUNDLED_PRESET_CATALOG}
        source={presetCatalog?.source ?? 'bundled'}
        editing={providerDialog?.editing ?? null}
        onClose={() => setProviderDialog(null)}
        onSave={saveProvider}
        onStartOAuth={startProviderOAuth}
        onPollOAuth={pollProviderOAuth}
      />
      <ImportSessionDialog
        open={importOpen}
        client={client}
        scope={importScope}
        onClose={() => setImportOpen(false)}
        onImported={handleImportedSession}
      />
      <ProjectSessionDialog
        open={
          sessionDialogMode !== null &&
          (sessionDialogMode === 'project'
            ? nav === 'projects' && selectedProject !== null
            : nav === 'sessions')
        }
        mode={sessionDialogMode ?? 'project'}
        project={projects.find((project) => project.id === projectForm.projectId)}
        projects={sortProjectsForNewSession(projects)}
        branches={sessionBranchesProjectId === projectForm.projectId ? sessionBranches : []}
        branchesLoading={sessionBranchesLoading}
        agents={agents}
        value={projectForm}
        error={sessionDialogError}
        onChange={changeSessionForm}
        onProjectChange={(id) => void changeSessionProject(id)}
        onClose={() => setSessionDialogMode(null)}
        onSubmit={createSessionFromDialog}
      />
      {nav === 'projects' && (
        <ProjectActionMenu
          menu={projectMenu}
          onRemoveProject={(targetId) => {
            setProjectMenu(null);
            setProjectDeleteTargetId(targetId);
          }}
        />
      )}
      {(nav === 'sessions' || nav === 'projects') && (
        <SessionActionMenu
          menu={sessionMenu}
          session={
            sessionMenu === null
              ? undefined
              : sessions.find((session) => session.id === sessionMenu.sessionId)
          }
          onRename={requestRenameSession}
          onOpenWorkingDirectory={openWorkingDirectory}
          onDelete={requestDeleteSession}
        />
      )}
      <SessionRenameDialog
        open={sessionRenameTargetId !== null}
        session={
          sessionRenameTargetId === null
            ? undefined
            : sessions.find((session) => session.id === sessionRenameTargetId)
        }
        onClose={closeSessionRenameDialog}
        onConfirm={renameSession}
      />
      <SessionDeleteDialog
        open={sessionDeleteTargetId !== null}
        session={
          sessionDeleteTargetId === null
            ? undefined
            : sessions.find((session) => session.id === sessionDeleteTargetId)
        }
        onClose={closeSessionDeleteDialog}
        onConfirm={deleteSession}
      />
      <ProjectDeleteDialog
        open={projectDeleteTargetId !== null}
        project={projects.find((project) => project.id === projectDeleteTargetId)}
        onClose={() => setProjectDeleteTargetId(null)}
        onConfirm={(options) =>
          deleteProject(options, {
            closeSessionDialog: () => setSessionDialogMode(null),
            cancelBranchRequests,
          })
        }
      />
        </>
      }
      />
      <DesktopUpdateGate />
    </WindowChrome>
  );
}

