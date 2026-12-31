import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentRef,
} from 'react';
import { resolveChatLocalFileHref, workspaceFileAddress } from '@agentgo/core/files';
import type { MarkdownImage } from '@agentgo/markdown';
import * as Clipboard from 'expo-clipboard';
import {
  ActivityIndicator,
  Alert,
  BackHandler,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';
import { FlashList } from '@shopify/flash-list';
import type {
  MobileAgent,
  MobileLiveEvent,
  MobileModelAvailability,
  MobileProviderModelDefaults,
  MobileSession,
} from '@agentgo/core/mobile';
import { defaultAgentMode, supportedAgentMode } from '@agentgo/core/agent-mode';
import {
  buildTurnSummaries,
  groupTranscriptEntries,
  hasUserMessageForTurn,
  planApprovalCardFromItem,
  stabilizeTranscriptGroupIds,
  transcriptEntryKey,
  type TranscriptAttachment,
  type TranscriptEntry,
} from '@agentgo/core/transcript';
import { SharingCancelled, useAiSharing } from '../privacy/AiSharing.js';
import { fillTemplate } from '@agentgo/i18n';
import { useLanguage, useMessages } from '../../ui/i18n.js';
import type { MobileRelayClient, MobileRelayOptions } from '../../platform/relay.js';
import type { SessionCache } from '../../platform/session-cache.js';
import { virtualizationEnabled } from '../../platform/virtualization.js';
import type { PreviewCache } from '../../platform/preview-cache.js';
import type { WorkspaceTransferPort } from '../../platform/workspace-transfer.js';
import { AgentMark, LoadingState, mobileSessionTitle } from '../../ui/kit.js';
import { AppBar } from '../../ui/AppBar.js';
import {
  BACK_ACTION_PRIORITY,
  useRegisterBackAction,
} from '../../ui/back-actions.js';
import { ConnectionNotice } from '../shell/ConnectionNotice.js';
import { PageLoadErrorNotice } from '../shell/PageLoadErrorNotice.js';
import { useAppBarSync } from '../shell/use-app-bar-sync.js';
import { ErrorNotice } from '../../ui/error-notice.js';
import { describeError, errorLabels } from '../../platform/errors.js';
import { NavIcon } from '../../ui/icons.js';
import { useTheme } from '../../ui/theme.js';
import { TranscriptItemView, RunningLine, TurnSummaryLine } from './TranscriptItem.js';
import { ContextUsageRing } from './ContextUsageRing.js';
import { PermissionCard } from './PermissionCard.js';
import { PlanApprovalCard } from './PlanApprovalCard.js';
import { Toast } from '../../ui/toast.js';
import { ProcessGroupBlock } from './ProcessGroupBlock.js';
import { ToolGroupBlock } from './ToolGroupBlock.js';
import {
  TranscriptExpansionProvider,
  useTranscriptExpansionState,
} from './transcript-expansion.js';
import { CommandPanel } from './CommandPanel.js';
import { useWorkspaceLists } from './use-workspace-lists.js';
import { useTranscriptScroll } from './use-transcript-scroll.js';
import { useSessionSync } from './use-session-sync.js';
import type { SessionHeaderSnapshot } from '../../navigation.js';
import type { SessionDraftStore } from '../../platform/session-drafts.js';
import { useSessionComposer } from './use-session-composer.js';
import { QueuedPrompts } from './QueuedPrompts.js';
import { ChatMarkdownImage } from './ChatMarkdownImage.js';
import { ZoomableImage } from './ZoomableImage.js';
import { FileTree } from './FileTree.js';
import { WorkspacePreviewScreen, type WorkspacePreview } from './WorkspacePreviewScreen.js';
import { AttachmentGrid, PendingImages } from './AttachmentViews.js';
import {
  clampMobileEffort,
  countHiddenMobileModels,
  groupVisibleMobileModelsByProvider,
  isUnauthenticatedOfficialModel,
  mobileEffortOptions,
  mobileModelKey,
  mobileProviderLabel,
  pickMobileFallbackModel,
  pickMobileProviderSelection,
  type MobileEffort,
  type MobileModelGroup,
} from './model-tree.js';

export interface SessionScreenProps {
  sessionId: string;
  relayOptions: Omit<MobileRelayOptions, 'onSessionEventsChanged' | 'onSessionsChanged' | 'onLiveEvent' | 'onConnected' | 'onDisconnected' | 'onReconnectAttempt' | 'onHeartbeatResult'> | null;
  createRelay?: (options: MobileRelayOptions) => MobileRelayClient;
  previewCache?: PreviewCache;
  transfer?: WorkspaceTransferPort | null;
  sessionCache?: SessionCache | null;
  draftStore?: SessionDraftStore | undefined;
  draftScope?: string | undefined;
  /** 打开入口已知的会话标题与所属项目，用于首帧展示最终头部。 */
  initialHeader?: SessionHeaderSnapshot | undefined;
  /** 首次挂载时打开的页签，默认聊天。 */
  initialTab?: 'chat' | 'changes' | 'files' | undefined;
  /** 显示工具调用块；false（默认）时将命令/编辑等折叠进过程组摘要。 */
  showToolCallBlocks?: boolean;
  onBack?: () => void;
  /** App-level error rendered below this screen's AppBar via ConnectionNotice. */
  appError?: string | null;
  appBusy?: boolean;
  onRetryApp?: () => void;
  onClearAppError?: () => void;
}

type SessionTab = 'chat' | 'changes' | 'files';
type PickerKind = 'agent' | 'mode' | 'model' | null;
export function SessionScreen({
  sessionId,
  relayOptions,
  createRelay,
  previewCache,
  transfer,
  sessionCache = null,
  draftStore,
  draftScope,
  initialHeader,
  initialTab,
  showToolCallBlocks = false,
  onBack,
  appError = null,
  appBusy = false,
  onRetryApp,
  onClearAppError,
}: SessionScreenProps): React.ReactElement {
  const { styles, colors } = useTheme();
  const m = useMessages();
  const { authorize } = useAiSharing();
  const language = useLanguage();
  const sk = m.mobile.session;

  const inputRef = useRef<ComponentRef<typeof TextInput> | null>(null);
  const [tab, setTab] = useState<SessionTab>(initialTab ?? 'chat');
  const [preview, setPreview] = useState<WorkspacePreview | null>(null);
  const [chatImageViewer, setChatImageViewer] = useState<{
    uri: string;
    alt: string;
  } | null>(null);
  const [localPathNotice, setLocalPathNotice] = useState<string | null>(null);
  const [promptSuggestion, setPromptSuggestion] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showToast = useCallback((message: string): void => {
    setToast(message);
    if (toastTimer.current !== null) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => {
      toastTimer.current = null;
      setToast(null);
    }, 4000);
  }, []);
  useEffect(
    () => () => {
      if (toastTimer.current !== null) clearTimeout(toastTimer.current);
    },
    [],
  );
  const [viewMenuOpen, setViewMenuOpen] = useState(false);
  const { syncing, begin: beginSync } = useAppBarSync();
  const [barHeight, setBarHeight] = useState(56);
  const [picker, setPicker] = useState<PickerKind>(null);
  const [hasOlder, setHasOlder] = useState(false);
  const [olderLoading, setOlderLoading] = useState(false);
  const [olderError, setOlderError] = useState<string | null>(null);
  const [transcriptFooterHeight, setTranscriptFooterHeight] = useState<number | null>(null);
  const {
    messagesRef,
    setMessagesRef,
    scrollToBottom,
    scrollToLatest,
    rememberChatScroll,
    handleMessagesScroll,
    handleMessagesScrollEnd,
    handleMessagesContentSizeChange,
    handleMessagesLayout,
    showScrollToBottom,
    alignTranscriptTop,
    viewportFitMeasured,
    olderAnchorRef,
    lastContentHeightRef,
    scrollMetricsRef,
    requestOlderRef,
    resetMeasurements,
  } = useTranscriptScroll({
    sessionId,
    tab,
    preview,
    hasOlder,
    olderLoading,
    olderError,
    footerHeight: transcriptFooterHeight,
  });
  const workspaceLiveRef = useRef<(event: MobileLiveEvent) => boolean>(() => false);
  const {
    view,
    setView,
    session,
    projectName,
    connection,
    loadingInitial,
    error,
    agents,
    models,
    setModels,
    providerDefaults,
    setProviderDefaults,
    modelsForAgent,
    setModelsForAgent,
    autoAppliedModelKey,
    agentId,
    setAgentId,
    model,
    setModel,
    providerId,
    setProviderId,
    effort,
    setEffort,
    mode,
    setMode,
    relayRef,
  } = useSessionSync({
    sessionId,
    relayOptions,
    ...(createRelay === undefined ? {} : { createRelay }),
    sessionCache,
    ...(initialHeader?.projectId === undefined
      ? {}
      : { initialProjectId: initialHeader.projectId }),
    beginSync,
    copy: sk,
    scroll: {
      olderAnchorRef,
      lastContentHeightRef,
      scrollMetricsRef,
      requestOlderRef,
      resetMeasurements,
    },
    older: { setHasOlder, setOlderLoading, setOlderError },
    workspaceLiveRef,
    onPromptSuggestion: (payload) => setPromptSuggestion(payload.suggestion),
  });
  const notifySendFailure = useCallback(
    (caught: unknown, overrideMessage?: string): void => {
      if (overrideMessage !== undefined) {
        showToast(overrideMessage);
        return;
      }
      if (caught instanceof Error && caught.message.includes('ai_recipient_changed')) {
        showToast(m.mobile.privacy.aiChanged);
        return;
      }
      const info = describeError(caught, {}, errorLabels(m, language));
      const detail =
        info.kind === 'workspace' && info.hint !== undefined
          ? `${info.title} ${info.hint}`
          : info.title;
      showToast(`${sk.sendFailed}：${detail}`);
    },
    [language, m, showToast, sk.sendFailed],
  );
  const workspace = useWorkspaceLists({
    sessionId,
    computerId: relayOptions?.computerId ?? '',
    tab,
    connection,
    relayRef,
    ...(previewCache === undefined ? {} : { previewCache }),
    transfer: transfer ?? null,
  });
  workspaceLiveRef.current = workspace.handleLiveEvent;
  const rootDirState = workspace.dirStates.get('');
  const previewChange =
    preview?.kind === 'change'
      ? (workspace.changes.find((change) => change.path === preview.path) ?? null)
      : null;
  const previewFile =
    preview?.kind === 'file'
      ? (workspace.filesByPath.get(preview.path) ?? null)
      : null;
  const filePath = previewFile !== null && session?.id === sessionId
    ? workspaceFileAddress(session.projectPath, previewFile.path)
    : null;
  const openChangePreview = useCallback(
    (path: string) => {
      rememberChatScroll();
      setPreview({ kind: 'change', path });
      workspace.openChange(path);
    },
    [rememberChatScroll, workspace.openChange],
  );
  const openFilePreview = useCallback(
    (path: string) => {
      rememberChatScroll();
      setPreview({ kind: 'file', path });
      workspace.openFile(path);
    },
    [rememberChatScroll, workspace.openFile],
  );
  const openLocalPath = useCallback(
    (href: string) => {
      const relative = resolveChatLocalFileHref(session?.projectPath, href);
      if (relative === null) {
        setLocalPathNotice(m.mobile.sessions.pathOutsideNotice);
        return;
      }
      setLocalPathNotice(null);
      void (async () => {
        if (await workspace.isDirectory(relative)) {
          setPreview(null);
          setTab('files');
          workspace.revealFolder(relative);
          return;
        }
        rememberChatScroll();
        workspace.openLinkedFile(relative);
        setPreview({ kind: 'file', path: relative });
      })();
    },
    [
      rememberChatScroll,
      session?.projectPath,
      workspace.isDirectory,
      workspace.openLinkedFile,
      workspace.revealFolder,
    ],
  );
  const openLocalServiceUrl = useCallback(
    (url: string) => {
      Alert.alert(m.mobile.files.localServiceTitle, url, [
        { text: m.common.cancel, style: 'cancel' },
        {
          text: m.mobile.files.copyLink,
          onPress: () => {
            void Clipboard.setStringAsync(url);
          },
        },
        {
          text: m.mobile.files.openOnComputer,
          onPress: () => {
            void workspace.openUrlOnComputer(url).then((ok) => {
              if (!ok) setLocalPathNotice(m.mobile.files.openOnComputerFailed);
            });
          },
        },
      ]);
    },
    [m, workspace.openUrlOnComputer],
  );
  const openWorkspaceRelativePath = useCallback(
    (path: string) => {
      setLocalPathNotice(null);
      rememberChatScroll();
      workspace.openLinkedFile(path);
      setPreview({ kind: 'file', path });
    },
    [rememberChatScroll, workspace.openLinkedFile],
  );
  const renderChatImage = useCallback(
    (image: MarkdownImage): React.ReactElement => (
      <ChatMarkdownImage
        image={image}
        projectPath={session?.projectPath}
        loadImage={workspace.loadChatImage}
        onOpenImage={(viewer) => setChatImageViewer(viewer)}
        onOpenPath={openWorkspaceRelativePath}
      />
    ),
    [session?.projectPath, workspace.loadChatImage, openWorkspaceRelativePath],
  );
  const closePreview = useCallback(() => {
    if (preview === null) return;
    if (preview.kind === 'change') workspace.closeChange(preview.path);
    else workspace.closeFile(preview.path);
    setPreview(null);
  }, [preview, workspace.closeChange, workspace.closeFile]);
  // 手势返回优先关闭会话内层：文件/变更预览 → 视图菜单 → 变更/文件视图 → 退出会话。
  useRegisterBackAction(() => setViewMenuOpen(false), {
    enabled: viewMenuOpen,
    priority: BACK_ACTION_PRIORITY.viewMenu,
  });
  useRegisterBackAction(closePreview, {
    enabled: preview !== null,
    priority: BACK_ACTION_PRIORITY.preview,
  });
  useRegisterBackAction(() => setTab('chat'), {
    enabled: tab !== 'chat',
    priority: BACK_ACTION_PRIORITY.sessionTab,
  });
  useEffect(() => {
    setPreview(null);
  }, [sessionId]);
  useEffect(() => {
    if (preview === null) return;
    const exists =
      preview.kind === 'change'
        ? workspace.changes.some((change) => change.path === preview.path)
        : workspace.filesByPath.has(preview.path);
    if (exists) return;
    if (preview.kind === 'change') workspace.closeChange(preview.path);
    else workspace.closeFile(preview.path);
    setPreview(null);
  }, [
    preview,
    workspace.changes,
    workspace.filesByPath,
    workspace.closeChange,
    workspace.closeFile,
  ]);
  useEffect(() => {
    setViewMenuOpen(false);
  }, [sessionId]);

  useEffect(() => {
    if (!viewMenuOpen) return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      setViewMenuOpen(false);
      return true;
    });
    return () => subscription.remove();
  }, [viewMenuOpen]);

  useEffect(() => {
    if (preview === null) return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      closePreview();
      return true;
    });
    return () => subscription.remove();
  }, [preview, closePreview]);

  const agentName =
    agents.find((agent) => agent.id === agentId)?.name ?? (agentId.length > 0 ? agentId : 'Agent');
  const agentModes = (agents.find((agent) => agent.id === agentId)?.modes ?? []).map((id) => ({
    id,
  }));
  const effectiveMode = supportedAgentMode(mode, agentModes);

  const modelsReady = modelsForAgent === agentId;
  const modelGroups = useMemo(
    () => groupVisibleMobileModelsByProvider(models),
    [models],
  );
  const providerDefaultsById = useMemo(() => {
    const map = new Map<string, { modelId: string; effort?: MobileEffort }>();
    for (const item of providerDefaults) {
      if (item.providerId.length === 0 || item.modelId.length === 0) continue;
      map.set(item.providerId, {
        modelId: item.modelId,
        ...(item.effort === undefined ? {} : { effort: item.effort }),
      });
    }
    return map;
  }, [providerDefaults]);
  /** 本次会话用户按供应商显式选过的模型与强度。 */
  const explicitSelections = useRef(
    new Map<string, { modelId: string; effort: MobileEffort }>(),
  );
  useEffect(() => {
    explicitSelections.current.clear();
  }, [sessionId]);
  const hiddenUnauthenticatedCount = useMemo(
    () => (modelsReady ? countHiddenMobileModels(models) : 0),
    [models, modelsReady],
  );
  const modelVisible = useMemo(
    () =>
      model !== null &&
      modelGroups.some((group) =>
        group.models.some(
          (item) => mobileModelKey(item.model) === mobileModelKey(model),
        ),
      ),
    [model, modelGroups],
  );
  const modelHidden = model !== null && modelsReady && !modelVisible;
  const modelBlockedReason = useMemo(() => {
    if (!modelsReady || hiddenUnauthenticatedCount === 0 || model === null) return null;
    const selected = models.find(
      (item) => mobileModelKey(item.model) === mobileModelKey(model),
    );
    if (selected === undefined || !isUnauthenticatedOfficialModel(selected)) return null;
    return sk.loginRequiredModel;
  }, [hiddenUnauthenticatedCount, model, models, modelsReady]);
  const activeGroup = useMemo(() => {
    const byModel =
      model === null
        ? undefined
        : modelGroups.find((group) =>
            group.models.some(
              (item) => mobileModelKey(item.model) === mobileModelKey(model),
            ),
          );
    return (
      modelGroups.find((group) => group.providerId === providerId) ??
      byModel ??
      modelGroups[0]
    );
  }, [model, modelGroups, providerId]);
  const activeModels = activeGroup?.models ?? [];
  const activeModelItem =
    model === null
      ? undefined
      : activeModels.find(
          (item) => mobileModelKey(item.model) === mobileModelKey(model),
        );
  const effortLevels = mobileEffortOptions(activeModelItem?.effectiveEffortLevels);
  const modelTriggerLabel =
    model === null
      ? `${activeGroup?.name ?? sk.defaultModel} · ${effort}`
      : modelHidden && modelGroups.length === 0
        ? `${sk.officialModelNotSignedIn} · ${effort}`
        : modelHidden
          ? fillTemplate(
            `${activeGroup?.name ?? model.providerId} · {model} · ${effort}`,
            { model: fillTemplate(sk.hiddenModel, { model: model.modelId }) },
          )
          : `${activeGroup?.name ?? model.providerId} · ${model.modelId} · ${effort}`;

  useEffect(() => {
    if (!modelsReady || model === null) return;
    if (modelGroups.length === 0) {
      // All models are hidden by the unauthenticated rule; keep the current
      // ref so the send gate can explain why sending is blocked.
      if (providerId !== '') setProviderId('');
      return;
    }
    const currentGroup = modelGroups.find((group) =>
      group.models.some(
        (item) => mobileModelKey(item.model) === mobileModelKey(model),
      ),
    );
    if (currentGroup !== undefined) {
      if (currentGroup.providerId !== providerId) {
        setProviderId(currentGroup.providerId);
      }
      autoAppliedModelKey.current = '';
      return;
    }
    // Never restart a running task on a different provider in the background.
    if (Platform.OS === 'ios' && (view.activeTurnId !== null || view.status === 'running' || view.status === 'pending')) return;
    const fallback = pickMobileFallbackModel(modelGroups, providerId);
    if (fallback === null) return;
    const key = `${agentId}|${mobileModelKey(model)}|${mobileModelKey(fallback.model.model)}`;
    if (autoAppliedModelKey.current === key) return;
    autoAppliedModelKey.current = key;
    const effectiveEffort = clampMobileEffort(
      effort,
      fallback.model.effectiveEffortLevels,
    );
    setModel(fallback.model.model);
    setProviderId(fallback.model.model.providerId);
    setEffort(effectiveEffort);
    if (relayRef.current === null) return;
    void relayRef.current
      .request('set_session_model', {
        sessionId,
        model: fallback.model.model,
        effort: effectiveEffort,
        clientRequestId: `mobile-model-auto-${Date.now()}`,
        autoFallback: true,
        ...(Platform.OS === 'ios' ? { aiRecipientId: 'idle' } : {}),
      })
      .catch((caught: unknown) => {
        // Do not roll back to the hidden model; wait for the next model list
        // refresh before retrying.
        autoAppliedModelKey.current = '';
        setActionError(caught instanceof Error ? caught.message : sk.switchModelFailed);
      });
  }, [agentId, effort, model, modelGroups, modelsReady, providerId, sessionId, view.activeTurnId, view.status]);

  const pendingFilePicker = useRef<string | null>(null);
  const {
    input,
    changeInput,
    insertFilePath,
    pendingImages,
    attachmentUrls,
    imageSheetOpen,
    setImageSheetOpen,
    commandDraft,
    commandItems,
    commandStatus,
    commandCode,
    commandDetail,
    selectCommand,
    retryCommands,
    pickImages,
    removePendingImage,
    retryPendingImage,
    loadAttachment,
    interrupt,
    send,
    interruptible,
    sendControlDisabled,
    attachmentHint,
    queuedPrompts,
    queuedPromptError,
    removeQueuedPrompt,
    retryQueuedPrompt,
  } = useSessionComposer({
    sessionId,
    relayRef,
    connection,
    view,
    setView,
    setError: setActionError,
    onSendFailure: notifySendFailure,
    agents,
    agentId,
    models,
    model,
    modelBlockedReason,
    scrollToLatest,
    messages: m,
    inputRef,
    draftStore,
    draftScope,
    promptSuggestion,
    onUsePromptSuggestion: () => setPromptSuggestion(null),
  });

  useEffect(() => {
    if (view.status !== 'completed') setPromptSuggestion(null);
  }, [view.status]);

  const focusAfterPreview = useRef<string | null>(null);
  useEffect(() => {
    if (preview !== null || tab !== 'chat') return;
    if (focusAfterPreview.current === sessionId) inputRef.current?.focus();
    focusAfterPreview.current = null;
  }, [preview, tab, sessionId]);

  const sendFileToSession = filePath !== null && insertFilePath !== undefined
    ? () => {
        insertFilePath(filePath);
        focusAfterPreview.current = sessionId;
        closePreview();
        setTab('chat');
      }
    : undefined;

  const suggestionVisible =
    promptSuggestion !== null &&
    input.length === 0 &&
    view.status === 'completed' &&
    commandDraft === null &&
    pendingImages.length === 0;

  const guardedRequest = async (
    action: 'respond_permission' | 'respond_plan_approval' | 'set_session_mode' | 'set_session_model',
    params: Record<string, unknown>,
    reject = false,
  ): Promise<unknown> => {
    const relay = relayRef.current;
    if (!relay) throw new Error(m.mobile.privacy.aiUnavailable);
    const target = action === 'set_session_model' ? params.model as MobileModelAvailability['model'] : undefined;
    // Refusing an operation must remain available even when the model is offline.
    const guard = reject ? {} : await authorize(relay, sessionId, action, target);
    if (relay !== relayRef.current) throw new SharingCancelled(m.mobile.privacy.aiCancelled);
    return relay.request(action, { ...params, ...guard }).catch((error: unknown) => {
      if (error instanceof Error && error.message.includes('ai_recipient_changed')) {
        throw new Error(m.mobile.privacy.aiChanged);
      }
      throw error;
    });
  };

  const respond = async (allow: boolean): Promise<void> => {
    const permission = view.permission;
    if (permission === null) return;
    try {
      await guardedRequest('respond_permission', {
        sessionId, permissionId: permission.permissionId, allow,
      }, !allow);
      setView((previous) => previous.permission?.permissionId === permission.permissionId
        ? { ...previous, permission: null }
        : previous);
    } catch (error) {
      if (!(error instanceof SharingCancelled)) notifySendFailure(error);
    }
  };

  const respondPlanApproval = async (
    approvalId: string,
    optionId: string,
    feedback: string,
    reject: boolean,
  ): Promise<void> => {
    const result = (await guardedRequest('respond_plan_approval', {
      sessionId,
      approvalId,
      optionId,
      feedback,
    }, reject && feedback === '')) as { accepted?: boolean; error?: string } | undefined;
    if (result !== undefined && result.accepted === false) {
      throw new Error(result.error ?? 'plan approval failed');
    }
  };

  const selectAgent = async (nextAgentId: string): Promise<void> => {
    setPicker(null);
    if (relayRef.current === null || nextAgentId === agentId) return;
    const nextModes = (agents.find((agent) => agent.id === nextAgentId)?.modes ?? []).map((id) => ({
      id,
    }));
    try {
      const response = (await relayRef.current.request('set_session_agent', {
        sessionId,
        agentId: nextAgentId,
      })) as { session?: MobileSession };
      setAgentId(nextAgentId);
      setModel(null);
      setProviderId('');
      setModelsForAgent(null);
      autoAppliedModelKey.current = '';
      setMode(
        response.session === undefined
          ? defaultAgentMode(nextModes)
          : supportedAgentMode(response.session.desiredMode, nextModes),
      );
      const result = (await relayRef.current.request('list_models', {
        agentId: nextAgentId,
      })) as {
        models?: MobileModelAvailability[];
        providerDefaults?: MobileProviderModelDefaults[];
      };
      setModels(result.models ?? []);
      setProviderDefaults(result.providerDefaults ?? []);
      setModelsForAgent(nextAgentId);
    } catch (caught) {
      setActionError(caught instanceof Error ? caught.message : sk.switchAgentFailed);
    }
  };

  const selectMode = async (nextMode: string): Promise<void> => {
    const previous = mode;
    setPicker(null);
    setMode(nextMode);
    if (relayRef.current === null) return;
    try {
      await guardedRequest('set_session_mode', {
        sessionId,
        mode: nextMode,
      });
    } catch (caught) {
      setMode(previous);
      if (!(caught instanceof SharingCancelled)) setActionError(caught instanceof Error ? caught.message : sk.switchModeFailed);
    }
  };

  const selectModelOption = async (
    option: MobileModelAvailability,
    options: {
      keepOpen: boolean;
      effortOverride?: MobileEffort;
      rememberEffort?: boolean;
      explicit?: boolean;
    },
  ): Promise<void> => {
    const previous = { model, providerId, effort };
    const effectiveEffort = clampMobileEffort(
      options.effortOverride ?? effort,
      option.effectiveEffortLevels,
    );
    setModel(option.model);
    setProviderId(option.model.providerId);
    setEffort(effectiveEffort);
    if (!options.keepOpen) setPicker(null);
    if (relayRef.current === null) return;
    try {
      await guardedRequest('set_session_model', {
        sessionId,
        model: option.model,
        effort: effectiveEffort,
        clientRequestId: `mobile-model-${Date.now()}`,
        rememberModel: true,
        ...(options.rememberEffort === true ? { rememberEffort: true } : {}),
      });
      if (options.explicit === true) {
        explicitSelections.current.set(option.model.providerId, {
          modelId: option.model.modelId,
          effort: effectiveEffort,
        });
      }
    } catch (caught) {
      setModel(previous.model);
      setProviderId(previous.providerId);
      setEffort(previous.effort);
      if (!(caught instanceof SharingCancelled)) setActionError(caught instanceof Error ? caught.message : sk.switchModelFailed);
    }
  };

  const selectProvider = (group: MobileModelGroup): void => {
    if (activeGroup?.providerId === group.providerId) return;
    setProviderId(group.providerId);
    const explicit = explicitSelections.current.get(group.providerId);
    const defaults = providerDefaultsById.get(group.providerId);
    const selection = pickMobileProviderSelection(group, {
      currentEffort: effort,
      ...(explicit === undefined ? {} : { explicit }),
      ...(defaults === undefined ? {} : { defaults }),
    });
    if (selection === null) {
      setModel(null);
      return;
    }
    void selectModelOption(selection.model, {
      keepOpen: true,
      effortOverride: selection.effort,
      rememberEffort: true,
    });
  };

  const selectEffort = async (nextEffort: MobileEffort): Promise<void> => {
    const previous = effort;
    const effectiveEffort = clampMobileEffort(
      nextEffort,
      activeModelItem?.effectiveEffortLevels,
    );
    setPicker(null);
    setEffort(effectiveEffort);
    if (model === null) return;
    const appliedModel = model;
    if (modelHidden || relayRef.current === null) {
      explicitSelections.current.set(appliedModel.providerId, {
        modelId: appliedModel.modelId,
        effort: effectiveEffort,
      });
      return;
    }
    try {
      await guardedRequest('set_session_model', {
        sessionId,
        model: appliedModel,
        effort: effectiveEffort,
        clientRequestId: `mobile-effort-${Date.now()}`,
        rememberEffort: true,
      });
      explicitSelections.current.set(appliedModel.providerId, {
        modelId: appliedModel.modelId,
        effort: effectiveEffort,
      });
    } catch (caught) {
      setEffort(previous);
      if (!(caught instanceof SharingCancelled)) setActionError(caught instanceof Error ? caught.message : sk.switchEffortFailed);
    }
  };

  const turnSummaries = useMemo(
    () => buildTurnSummaries(view.durableRows),
    [view.durableRows],
  );
  const previousTranscriptEntriesRef = useRef<{
    sessionId: string;
    entries: readonly TranscriptEntry[];
  }>({ sessionId, entries: [] });
  const transcriptEntries = useMemo(() => {
    const grouped = groupTranscriptEntries(view.items, turnSummaries, {
      mergeProcessSteps: !showToolCallBlocks,
    });
    const previous =
      previousTranscriptEntriesRef.current.sessionId === sessionId
        ? previousTranscriptEntriesRef.current.entries
        : [];
    const stabilized = stabilizeTranscriptGroupIds(previous, grouped);
    previousTranscriptEntriesRef.current = { sessionId, entries: stabilized };
    return stabilized;
  }, [sessionId, view.items, turnSummaries, showToolCallBlocks]);
  const transcriptExpansion = useTranscriptExpansionState(sessionId);
  const renderAttachments = useCallback(
    (attachments: TranscriptAttachment[]) => (
      <AttachmentGrid
        attachments={attachments}
        previewUrls={attachmentUrls}
        loadAttachment={loadAttachment}
        labels={{
          viewImage: m.chat.attachments.viewImage,
          close: m.chat.attachments.close,
          loadFailed: m.chat.attachments.loadFailed,
        }}
      />
    ),
    [attachmentUrls, loadAttachment],
  );
  const changesTotals = useMemo(() => {
    let additions = 0;
    let removals = 0;
    for (const change of workspace.changes) {
      additions += change.additions;
      removals += change.deletions;
    }
    return { additions, removals };
  }, [workspace.changes]);
  const viewItems: Array<{
    key: SessionTab;
    label: string;
    count?: number;
    testID: string;
  }> = [
    { key: 'chat', label: m.mobile.tabs.sessions, testID: 'session-tab-chat' },
    {
      key: 'changes',
      label: m.chat.changes,
      ...(workspace.changesCount === undefined ? {} : { count: workspace.changesCount }),
      testID: 'session-tab-changes',
    },
    {
      key: 'files',
      label: m.chat.files,
      ...(workspace.filesCount === undefined ? {} : { count: workspace.filesCount }),
      testID: 'session-tab-files',
    },
  ];
  const viewLabel =
    viewItems.find((item) => item.key === tab)?.label ?? m.mobile.tabs.sessions;
  const headerSession =
    session !== null
      ? session
      : initialHeader === undefined
        ? null
        : { id: sessionId, title: initialHeader.title };
  const headerTitle =
    headerSession === null
      ? m.common.untitledSession.split('{id}').join(sessionId.slice(0, 8))
      : mobileSessionTitle(headerSession, m);
  const displayProjectName =
    projectName ?? initialHeader?.projectName ?? '';
  const handleAppBarBack = (): void => {
    if (viewMenuOpen) {
      setViewMenuOpen(false);
      return;
    }
    if (tab !== 'chat') {
      setTab('chat');
      return;
    }
    onBack?.();
  };
  const renderTranscriptEntry = ({ item: entry }: { item: TranscriptEntry }): React.ReactElement => {
    if (entry.kind === 'turnSummary') {
      return <TurnSummaryLine summary={entry.summary} />;
    }
    if (entry.kind === 'toolGroup') {
      const turnStatus =
        entry.group.turnId === undefined
          ? undefined
          : turnSummaries.get(entry.group.turnId)?.status;
      return <ToolGroupBlock group={entry.group} turnStatus={turnStatus} />;
    }
    if (entry.kind === 'processGroup') {
      const turnStatus =
        entry.group.turnId === undefined
          ? undefined
          : turnSummaries.get(entry.group.turnId)?.status;
      return (
        <ProcessGroupBlock
          group={entry.group}
          turnStatus={turnStatus}
          onOpenLocalPath={openLocalPath}
        />
      );
    }
    if (entry.item.type === 'planApproval') {
      const item = entry.item;
      return (
        <PlanApprovalCard
          approval={planApprovalCardFromItem(item)}
          onRespond={(optionId, feedback) =>
            respondPlanApproval(
              item.approvalId, optionId, feedback,
              item.options.some((option) => option.id === optionId && option.kind === 'reject'),
            )
          }
        />
      );
    }
    const turnStatus =
      entry.item.turnId === undefined
        ? undefined
        : turnSummaries.get(entry.item.turnId)?.status;
    return (
      <TranscriptItemView
        item={entry.item}
        turnStatus={turnStatus}
        renderImage={renderChatImage}
        onOpenLocalPath={openLocalPath}
        onOpenLocalServiceUrl={openLocalServiceUrl}
        renderAttachments={renderAttachments}
      />
    );
  };

  const transcriptFooter = (
    <View
      style={styles.transcriptFooter}
      testID="transcript-footer"
      onLayout={(event) =>
        setTranscriptFooterHeight(event.nativeEvent.layout.height)
      }
    >
      {view.items.length === 0 &&
        (loadingInitial ? (
          <LoadingState testID="chat-loading" />
        ) : (
          <View style={styles.empty}>
            <Text style={styles.emptyTitle}>{sk.startChat}</Text>
            <Text style={styles.emptyText}>{sk.startChatHint}</Text>
          </View>
        ))}
      {view.notice !== null && (
        <Text style={styles.notice} testID="chat-notice">
          {view.notice}
        </Text>
      )}
      {localPathNotice !== null && (
        <Text style={styles.notice} testID="local-path-notice">
          {localPathNotice}
        </Text>
      )}
      {view.permission !== null && (
        <PermissionCard
          key={view.permission.permissionId}
          permission={view.permission}
          onRespond={respond}
        />
      )}
    </View>
  );

  const olderHistoryHeader = !hasOlder ? null : olderError !== null ? (
    <View style={styles.olderHistoryHeader} testID="older-history">
      <ErrorNotice
        error={olderError}
        variant="compact"
        testID="older-history-error"
        onRetry={() => requestOlderRef.current?.()}
        retrying={olderLoading}
      />
    </View>
  ) : olderLoading ? (
    <View
      style={styles.olderHistoryHeader}
      testID="older-history"
    >
      <View style={styles.olderHistoryLoading} testID="older-history-loading">
        <ActivityIndicator size="small" color={colors.muted} />
        <Text style={styles.olderHistoryText}>{m.chat.loadingEarlier}</Text>
      </View>
    </View>
  ) : null;

  const transcriptHeader = (
    <View style={styles.transcriptHeader}>{olderHistoryHeader}</View>
  );

  if (preview !== null && (previewChange !== null || previewFile !== null)) {
    return (
      <View style={styles.sessionRoot} testID="session-screen">
        <WorkspacePreviewScreen
          change={previewChange}
          file={previewFile}
          filePath={filePath}
          onSendToSession={sendFileToSession}
          diffState={
            previewChange === null ? undefined : workspace.diffStates.get(previewChange.path)
          }
          contentState={
            previewFile === null ? undefined : workspace.contentStates.get(previewFile.path)
          }
          onClose={closePreview}
          onRetryDiff={workspace.retryChangeDiff}
          onRetryContent={workspace.retryFileContent}
          onRetryDiffTransfer={workspace.retryDiffTransfer}
          onRetryFileTransfer={workspace.retryFileTransfer}
          onOpenExternally={workspace.openFileExternally}
          onShareFile={workspace.shareFile}
          onOpenDiffExternally={workspace.openDiffExternally}
          onOpenDirectory={(path) => {
            setPreview(null);
            setTab('files');
            workspace.revealFolder(path);
          }}
          onOpenLocalServiceUrl={openLocalServiceUrl}
          loadMarkdownImage={workspace.loadMarkdownImage}
        />
      </View>
    );
  }
  return (
    <KeyboardAvoidingView
      style={styles.sessionRoot}
      testID="session-screen"
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
    >
      <AppBar
        title={headerTitle}
        project={displayProjectName}
        loading={syncing}
        onBack={onBack === undefined ? undefined : handleAppBarBack}
        onLayout={(event) => setBarHeight(event.nativeEvent.layout.height)}
        right={
          <View style={styles.sessionAppBarActions}>
            <ContextUsageRing
              usage={view.contextUsage}
              modelLabel={modelTriggerLabel}
            />
            <Pressable
              testID="session-view-trigger"
              accessibilityRole="button"
              accessibilityLabel={fillTemplate(sk.currentViewAria, { label: viewLabel })}
              accessibilityState={{ expanded: viewMenuOpen }}
              hitSlop={6}
              style={[
                styles.sessionViewTrigger,
                tab !== 'chat' ? styles.sessionViewTriggerActive : null,
              ]}
              onPress={() => setViewMenuOpen((open) => !open)}
            >
              <Text
                style={[
                  styles.sessionViewTriggerText,
                  tab !== 'chat' ? styles.sessionViewTriggerTextActive : null,
                ]}
                numberOfLines={1}
              >
                {viewLabel}
              </Text>
              <NavIcon
                name="chevron-down"
                size={12}
                color={tab !== 'chat' ? colors.accent : colors.muted}
              />
            </Pressable>
          </View>
        }
      />
      <ConnectionNotice
        appError={appError}
        appBusy={appBusy}
        {...(relayOptions === null ? {} : { serverUrl: relayOptions.serverUrl })}
        {...(onRetryApp === undefined ? {} : { onRetryApp })}
        {...(onClearAppError === undefined ? {} : { onClearAppError })}
      >
      <View style={styles.screen}>
        <Text
          testID="session-status"
          style={{ opacity: 0, position: 'absolute', width: 0, height: 0 }}
        >
          {view.status}
        </Text>
      {tab === 'chat' && (
        <>
          <View style={styles.chatArea}>
          <TranscriptExpansionProvider value={transcriptExpansion}>
          {virtualizationEnabled() ? (
            <FlashList
              ref={setMessagesRef}
              data={transcriptEntries}
              renderItem={renderTranscriptEntry}
              keyExtractor={(entry) => transcriptEntryKey(entry)}
              getItemType={(entry) => entry.kind}
              style={[
                styles.chatScroll,
                !viewportFitMeasured && styles.transcriptUnmeasured,
              ]}
              testID="messages"
              showsVerticalScrollIndicator={false}
              onScroll={handleMessagesScroll}
              onScrollEndDrag={handleMessagesScrollEnd}
              onMomentumScrollEnd={handleMessagesScrollEnd}
              scrollEventThrottle={16}
              onContentSizeChange={handleMessagesContentSizeChange}
              onLayout={handleMessagesLayout}
              maintainVisibleContentPosition={{
                startRenderingFromBottom: !alignTranscriptTop,
              }}
              ListHeaderComponent={transcriptHeader}
              ListFooterComponent={transcriptFooter}
            />
          ) : (
            <ScrollView
              ref={messagesRef}
              style={styles.chatScroll}
              testID="messages"
              showsVerticalScrollIndicator={false}
              onScroll={handleMessagesScroll}
              onScrollEndDrag={handleMessagesScrollEnd}
              onMomentumScrollEnd={handleMessagesScrollEnd}
              scrollEventThrottle={16}
              onContentSizeChange={handleMessagesContentSizeChange}
              onLayout={handleMessagesLayout}
            >
              {transcriptHeader}
              {transcriptEntries.map((entry) => (
                <Fragment key={transcriptEntryKey(entry)}>
                  {renderTranscriptEntry({ item: entry })}
                </Fragment>
              ))}
              {transcriptFooter}
            </ScrollView>
          )}
          </TranscriptExpansionProvider>
          {showScrollToBottom && (
            <Pressable
              testID="scroll-to-bottom"
              accessibilityRole="button"
              accessibilityLabel={m.chat.scrollToBottom}
              onPress={scrollToBottom}
              style={styles.scrollToBottomButton}
            >
              <NavIcon name="chevron-down" size={22} color={colors.text} />
            </Pressable>
          )}
          </View>
          {view.status === 'running' &&
            view.permission === null &&
            (view.planApproval === null || view.planApproval.status !== 'pending') &&
            hasUserMessageForTurn(view.items, view.activeTurnId) && (
              <RunningLine
                items={view.items}
                activeTurnId={view.activeTurnId}
                streamingId={view.streamingId}
                activeTurnStartedAt={view.activeTurnStartedAt}
                liveUsage={view.liveUsage}
                labels={m.chat}
              />
            )}
          <View style={styles.composerWrap}>
            {commandDraft !== null && (
              <CommandPanel
                items={commandItems}
                status={commandStatus}
                {...(commandCode === undefined ? {} : { code: commandCode })}
                {...(commandDetail === undefined ? {} : { detail: commandDetail })}
                agentId={agentId}
                onSelect={selectCommand}
                onRetry={retryCommands}
              />
            )}
            {modelBlockedReason !== null && (
              <Text style={styles.muted} testID="model-blocked-hint">
                {modelBlockedReason}
              </Text>
            )}
            {suggestionVisible && promptSuggestion !== null && (
              <Pressable
                testID="prompt-suggestion"
                accessibilityRole="button"
                accessibilityLabel={fillTemplate(sk.promptSuggestionAria, {
                  text: promptSuggestion,
                })}
                style={styles.promptSuggestion}
                onPress={() => {
                  changeInput(promptSuggestion);
                  inputRef.current?.focus();
                }}
              >
                <Text style={styles.promptSuggestionText} numberOfLines={2}>
                  {promptSuggestion}
                </Text>
                <Text style={styles.promptSuggestionAction}>{sk.promptSuggestionUse}</Text>
              </Pressable>
            )}
            <View style={styles.composerCard}>
              <QueuedPrompts
                prompts={queuedPrompts}
                error={queuedPromptError}
                loadAttachment={loadAttachment}
                labels={{
                  pending: m.chat.queue.pending,
                  remove: m.chat.queue.remove,
                  retry: m.chat.queue.retry,
                  viewImage: m.chat.attachments.viewImage,
                  close: m.chat.attachments.close,
                  loadFailed: m.chat.attachments.loadFailed,
                }}
                onRemove={removeQueuedPrompt}
                onRetry={retryQueuedPrompt}
              />
              <PendingImages
                images={pendingImages}
                labels={{
                  retry: m.chat.attachments.retry,
                  remove: m.mobile.fileInbox.remove,
                }}
                onRemove={removePendingImage}
                onRetry={retryPendingImage}
              />
              {attachmentHint !== null && (
                <Text style={styles.attachmentHintText} testID="attachment-hint">
                  {attachmentHint}
                </Text>
              )}
              <View style={styles.composerTopRow}>
                <TextInput
                  ref={inputRef}
                  testID="chat-input"
                  accessibilityLabel={sk.inputMessage}
                  style={styles.composerText}
                  placeholder={sk.inputPlaceholder}
                  placeholderTextColor={colors.muted}
                  value={input}
                  onChangeText={changeInput}
                  multiline
                />
                <Pressable
                  testID="attach-image"
                  accessibilityRole="button"
                  accessibilityLabel={m.mobile.fileInbox.add}
                  style={styles.attachButton}
                  onPress={() => setImageSheetOpen(true)}
                >
                  <NavIcon name="plus" size={18} color={colors.text2} />
                </Pressable>
                <Pressable
                  testID={interruptible ? 'interrupt' : 'send'}
                  accessibilityRole="button"
                  accessibilityLabel={
                    interruptible ? m.chat.interrupt : m.chat.send
                  }
                  accessibilityState={{ disabled: sendControlDisabled }}
                  disabled={sendControlDisabled}
                  style={[
                    styles.sendButton,
                    sendControlDisabled ? styles.sendButtonDisabled : null,
                  ]}
                  onPress={
                    interruptible ? () => void interrupt() : () => void send()
                  }
                >
                  {interruptible ? (
                    <View accessible={false} style={styles.sendButtonStop} />
                  ) : (
                    <Text
                      style={[
                        styles.sendButtonText,
                        sendControlDisabled ? styles.sendButtonTextDisabled : null,
                      ]}
                    >
                      ↑
                    </Text>
                  )}
                </Pressable>
              </View>
              <View style={styles.composerPills}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Agent：${agentName}`}
                  style={[styles.composerPill, styles.composerPillAgent]}
                  onPress={() => setPicker('agent')}
                >
                  <Text style={styles.composerPillText} numberOfLines={1}>
                    {agentName}
                  </Text>
                  <NavIcon name="chevron-down" size={11} color={colors.muted} />
                </Pressable>
                <Pressable
                  testID="mode-pill"
                  accessibilityRole="button"
                  accessibilityLabel={
                    agentModes.length === 0
                      ? sk.noMode
                      : fillTemplate(sk.modeLabel, { mode: effectiveMode })
                  }
                  style={[
                    styles.composerPill,
                    agentModes.length === 0 ? { opacity: 0.5 } : null,
                  ]}
                  disabled={agentModes.length === 0}
                  onPress={() => setPicker('mode')}
                >
                  <Text style={styles.composerPillText} numberOfLines={1}>
                    {agentModes.length === 0 ? sk.noMode : effectiveMode}
                  </Text>
                  <NavIcon name="chevron-down" size={11} color={colors.muted} />
                </Pressable>
                <Pressable
                  testID="model-tree-trigger"
                  accessibilityRole="button"
                  accessibilityLabel={fillTemplate(sk.modelEffortAria, { label: modelTriggerLabel })}
                  accessibilityState={{ disabled: view.status === 'ended' }}
                  disabled={view.status === 'ended'}
                  style={[styles.composerPill, styles.composerPillGrow]}
                  onPress={() => setPicker('model')}
                >
                  <Text
                    style={[styles.composerPillText, styles.composerPillTextGrow]}
                    numberOfLines={1}
                  >
                    {modelTriggerLabel}
                  </Text>
                  <NavIcon name="chevron-down" size={11} color={colors.muted} />
                </Pressable>
              </View>
            </View>
          </View>
        </>
      )}
      {tab === 'changes' && (
        <ScrollView contentContainerStyle={styles.settingsWrap}>
          <View style={styles.sectionHead}>
            <View style={styles.sectionTitleRow}>
              <Text style={styles.sectionTitle}>{m.chat.changes}</Text>
              <Text testID="changes-total" style={styles.sectionCount}>
                {workspace.changes.length}
              </Text>
              {changesTotals.additions > 0 && (
                <Text testID="changes-additions" style={styles.sectionDiffAdd}>
                  +{changesTotals.additions}
                </Text>
              )}
              {changesTotals.removals > 0 && (
                <Text testID="changes-removals" style={styles.sectionDiffDel}>
                  -{changesTotals.removals}
                </Text>
              )}
            </View>
          </View>
          <PageLoadErrorNotice
            error={workspace.changesError}
            testID="changes-error"
          />
          {workspace.changesTruncated && (
            <Text style={styles.muted}>{sk.tooManyChanges}</Text>
          )}
          {workspace.changesLoading && workspace.changes.length === 0 && (
            <Text testID="changes-loading" style={styles.muted}>
              {m.common.loading}
            </Text>
          )}
          {workspace.changes.map((change) => (
            <View key={change.path} style={styles.settingCard}>
              <Pressable
                testID={`change-row-${change.path}`}
                accessibilityRole="button"
                style={styles.fileRow}
                onPress={() => openChangePreview(change.path)}
              >
                <NavIcon name="file-text" size={14} color={colors.muted} />
                <Text style={styles.filePath} numberOfLines={1}>
                  {change.path}
                </Text>
                {change.additions > 0 && (
                  <Text style={{ fontSize: 9.5, color: colors.ok, fontWeight: '700' }}>
                    +{change.additions}
                  </Text>
                )}
                {change.deletions > 0 && (
                  <Text style={{ fontSize: 9.5, color: colors.danger, fontWeight: '700' }}>
                    -{change.deletions}
                  </Text>
                )}
              </Pressable>
            </View>
          ))}
          {workspace.changes.length === 0 && !workspace.changesLoading && (
            <View style={styles.empty}>
              <Text style={styles.emptyTitle}>{m.chat.noChanges}</Text>
            </View>
          )}
        </ScrollView>
      )}
      {tab === 'files' && (
        <ScrollView contentContainerStyle={styles.settingsWrap}>
          <View style={styles.sectionHead}>
            <View style={styles.sectionTitleRow}>
              <Text style={styles.sectionTitle}>{m.chat.files}</Text>
              <Text testID="files-total" style={styles.sectionCount}>
                {workspace.files.length}
              </Text>
            </View>
          </View>
          <PageLoadErrorNotice
            error={
              rootDirState?.status === 'error'
                ? rootDirState.error ?? sk.loadFilesFailed
                : null
            }
            testID="files-error"
          />
          {(rootDirState === undefined ||
            (rootDirState.status === 'loading' && rootDirState.entries.length === 0)) && (
            <Text testID="files-loading" style={styles.muted}>
              {m.common.loading}
            </Text>
          )}
          <View style={styles.settingCard}>
            <FileTree
              entries={rootDirState?.entries ?? []}
              dirStates={workspace.dirStates}
              expandedFolders={workspace.expandedFolders}
              focusedFolder={workspace.focusedFolder}
              onToggleFolder={workspace.toggleFolder}
              onLoadMore={workspace.loadMoreFolder}
              onRetryFolder={workspace.retryFolder}
              onOpenFile={openFilePreview}
            />
            {rootDirState?.hasMore === true && rootDirState.loadingMore !== true && (
              <Pressable
                testID="files-more"
                accessibilityRole="button"
                style={styles.fileRow}
                onPress={() => workspace.loadMoreFolder('')}
              >
                <Text style={styles.filePath}>{m.mobile.files.loadMore}</Text>
              </Pressable>
            )}
            {rootDirState?.status === 'ready' && rootDirState.entries.length === 0 && (
              <View style={styles.empty}>
                <Text style={styles.emptyTitle}>{m.chat.noFiles}</Text>
              </View>
            )}
          </View>
        </ScrollView>
      )}
      {actionError !== null ? (
        <ErrorNotice error={actionError} testID="session-error" />
      ) : (
        <PageLoadErrorNotice error={error} testID="session-error" />
      )}
      <Modal
        visible={picker !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setPicker(null)}
      >
        <Pressable
          testID="picker-backdrop"
          style={styles.pickerBackdrop}
          onPress={() => setPicker(null)}
        >
          <Pressable style={styles.pickerSheet} onPress={() => undefined}>
            <Text style={styles.pickerTitle}>
              {picker === 'agent'
                ? sk.chooseAgent
                : picker === 'mode'
                  ? sk.chooseMode
                  : sk.modelEffort}
            </Text>
            <ScrollView>
              {picker === 'agent' &&
                (agents.length > 0 ? agents : [{ id: agentId, name: agentName } as MobileAgent]).map(
                  (agent) => (
                    <Pressable
                      key={agent.id}
                      style={[
                        styles.pickerOption,
                        agent.id === agentId ? styles.pickerOptionActive : null,
                      ]}
                      onPress={() => void selectAgent(agent.id)}
                    >
                      <AgentMark agentId={agent.id} size="sm" />
                      <View style={{ flex: 1 }}>
                        <Text style={styles.pickerOptionText}>{agent.name}</Text>
                        <Text style={styles.pickerOptionSub}>
                          {agent.inboundProtocol ?? agent.id}
                        </Text>
                      </View>
                    </Pressable>
                  ),
                )}
              {picker === 'mode' &&
                agentModes.map((option) => (
                  <Pressable
                    key={option.id}
                    testID={`mode-option-${option.id}`}
                    style={[
                      styles.pickerOption,
                      option.id === effectiveMode ? styles.pickerOptionActive : null,
                    ]}
                    onPress={() => void selectMode(option.id)}
                  >
                    <NavIcon name="sliders" size={15} color={colors.text2} />
                    <View style={{ flex: 1 }}>
                      <Text style={styles.pickerOptionText}>{option.id}</Text>
                    </View>
                  </Pressable>
                ))}
              {picker === 'model' && (
                <View style={styles.modelTreeGroup} testID="model-tree-sheet">
                  <Text style={styles.modelTreeSectionTitle}>{sk.providers}</Text>
                  {modelGroups.length === 0 && (
                    <Text style={styles.muted} testID="model-tree-empty-providers">
                      {hiddenUnauthenticatedCount > 0
                        ? sk.officialModelNotSignedIn
                        : sk.noModelsForAgent}
                    </Text>
                  )}
                  {modelGroups.map((group) => {
                    const selected = activeGroup?.providerId === group.providerId;
                    return (
                      <Pressable
                        key={group.providerId}
                        testID={`model-tree-provider-${group.providerId}`}
                        accessibilityRole="button"
                        accessibilityState={{ selected }}
                        style={[
                          styles.pickerOption,
                          selected ? styles.pickerOptionActive : null,
                        ]}
                        onPress={() => selectProvider(group)}
                      >
                        <NavIcon name="layers" size={15} color={colors.text2} />
                        <View style={{ flex: 1 }}>
                          <View style={styles.pickerOptionTitleRow}>
                            <Text style={styles.pickerOptionText}>
                              {mobileProviderLabel(group, m)}
                            </Text>
                            <Text style={styles.pickerOptionMeta}>
                              {fillTemplate(sk.modelCount, { n: group.models.length })}
                            </Text>
                          </View>
                        </View>
                      </Pressable>
                    );
                  })}
                  <Text style={styles.modelTreeSectionTitle}>{sk.modelsSection}</Text>
                  {activeModels.length === 0 && (
                    <Text style={styles.muted} testID="model-tree-empty-models">
                      {modelGroups.length === 0 && hiddenUnauthenticatedCount > 0
                        ? sk.officialModelNotSignedIn
                        : sk.noModelsForProvider}
                    </Text>
                  )}
                  {activeModels.map((option) => {
                    const selected = mobileModelKey(option.model) === mobileModelKey(model);
                    const unavailable = option.state === 'unavailable';
                    return (
                      <Pressable
                        key={mobileModelKey(option.model)}
                        testID={`model-tree-model-${mobileModelKey(option.model)}`}
                        accessibilityRole="button"
                        accessibilityState={{ selected, disabled: unavailable }}
                        disabled={unavailable}
                        style={[
                          styles.pickerOption,
                          selected ? styles.pickerOptionActive : null,
                          unavailable ? styles.modelTreeOptionDisabled : null,
                        ]}
                        onPress={() => void selectModelOption(option, { keepOpen: true, explicit: true })}
                      >
                        <NavIcon name="cpu" size={15} color={colors.text2} />
                        <View style={{ flex: 1 }}>
                          <Text style={styles.pickerOptionText}>
                            {option.model.modelId}
                            {unavailable ? sk.unavailable : ''}
                          </Text>
                        </View>
                      </Pressable>
                    );
                  })}
                  <Text style={styles.modelTreeSectionTitle}>{sk.efforts}</Text>
                  <View style={styles.modelTreeEfforts}>
                    {effortLevels.map((level) => {
                      const selected = level === effort;
                      return (
                        <Pressable
                          key={level}
                          testID={`model-tree-effort-${level}`}
                          accessibilityRole="button"
                          accessibilityState={{ selected }}
                          style={[
                            styles.modelTreeEffort,
                            selected ? styles.modelTreeEffortActive : null,
                          ]}
                          onPress={() => void selectEffort(level)}
                        >
                          <Text
                            style={[
                              styles.modelTreeEffortText,
                              selected ? styles.modelTreeEffortTextActive : null,
                            ]}
                          >
                             {level}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </View>
              )}
            </ScrollView>
            <Pressable
              style={styles.secondaryButton}
              onPress={() => setPicker(null)}
            >
              <Text style={styles.secondaryText}>{m.common.cancel}</Text>
            </Pressable>
          </Pressable>
        </Pressable>
      </Modal>
      <Modal
        testID="attachment-sheet"
        visible={imageSheetOpen}
        onDismiss={() => {
          const target = pendingFilePicker.current;
          pendingFilePicker.current = null;
          if (target === sessionId) void pickImages('files');
        }}
        transparent
        animationType="fade"
        onRequestClose={() => setImageSheetOpen(false)}
      >
        <Pressable
          style={styles.pickerBackdrop}
          onPress={() => setImageSheetOpen(false)}
        >
          <Pressable style={styles.pickerSheet} onPress={() => undefined}>
            <Text style={styles.pickerTitle}>{m.mobile.fileInbox.add}</Text>
            <Text testID="image-staging-notice" style={[styles.settingDesc, { marginBottom: 12 }]}>
              {m.mobile.fileInbox.staging}
            </Text>
            <Pressable
              testID="attachment-picker-files"
              style={styles.pickerOption}
              onPress={() => {
                if (Platform.OS === 'ios') {
                  pendingFilePicker.current = sessionId;
                  setImageSheetOpen(false);
                } else void pickImages('files');
              }}
            >
              <Text style={styles.pickerOptionText}>{m.mobile.fileInbox.choose}</Text>
            </Pressable>
            <Pressable
              testID="image-picker-library"
              style={styles.pickerOption}
              onPress={() => void pickImages('library')}
            >
              <Text style={styles.pickerOptionText}>{m.chat.attachments.library}</Text>
            </Pressable>
            <Pressable
              testID="image-picker-camera"
              style={styles.pickerOption}
              onPress={() => void pickImages('camera')}
            >
              <Text style={styles.pickerOptionText}>{m.chat.attachments.camera}</Text>
            </Pressable>
            <Pressable
              style={styles.pickerOption}
              onPress={() => setImageSheetOpen(false)}
            >
              <Text style={styles.pickerOptionText}>{m.chat.attachments.cancel}</Text>
            </Pressable>
          </Pressable>
        </Pressable>
      </Modal>
      </View>
      {viewMenuOpen && (
        <>
          <Pressable
            testID="session-view-backdrop"
            accessibilityRole="button"
            accessibilityLabel={sk.closeViewMenu}
            style={[styles.sessionViewBackdrop, { top: barHeight }]}
            onPress={() => setViewMenuOpen(false)}
          />
          <View
            testID="session-view-menu"
            accessibilityRole="menu"
            style={[styles.sessionViewMenu, { top: barHeight + 6 }]}
          >
            {viewItems.map((item) => {
              const active = item.key === tab;
              return (
                <Pressable
                  key={item.key}
                  testID={item.testID}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  accessibilityLabel={
                    item.count === undefined
                      ? item.label
                      : fillTemplate(sk.itemCount, { label: item.label, count: item.count })
                  }
                  style={[
                    styles.sessionViewMenuItem,
                    active ? styles.sessionViewMenuItemActive : null,
                  ]}
                  onPress={() => {
                    setTab(item.key);
                    setViewMenuOpen(false);
                  }}
                >
                  <Text
                    style={[
                      styles.sessionViewMenuLabel,
                      active ? styles.sessionViewMenuLabelActive : null,
                    ]}
                  >
                    {item.label}
                  </Text>
                  <View style={styles.sessionViewMenuMeta}>
                    {item.count !== undefined && (
                      <Text
                        testID={`${item.testID}-count`}
                        style={[
                          styles.sessionViewMenuCount,
                          active ? styles.sessionViewMenuCountActive : null,
                        ]}
                      >
                        {item.count}
                      </Text>
                    )}
                    {active && <NavIcon name="check" size={15} color={colors.accent} />}
                  </View>
                </Pressable>
              );
            })}
          </View>
        </>
      )}
      <Modal
        visible={chatImageViewer !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setChatImageViewer(null)}
      >
        <View style={styles.chatImageViewer} testID="chat-image-viewer">
          {chatImageViewer !== null && (
            <ZoomableImage
              uri={chatImageViewer.uri}
              path={chatImageViewer.alt}
              testID="chat-image-viewer-image"
              onError={() => setChatImageViewer(null)}
            />
          )}
          <Pressable
            style={styles.imageViewerClose}
            accessibilityRole="button"
            accessibilityLabel={m.common.close}
            testID="chat-image-viewer-close"
            onPress={() => setChatImageViewer(null)}
          >
            <Text style={styles.imageViewerCloseText}>×</Text>
          </Pressable>
        </View>
      </Modal>
      {toast !== null && <Toast message={toast} testID="session-toast" />}
      </ConnectionNotice>
    </KeyboardAvoidingView>
  );
}
