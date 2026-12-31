import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent as ReactChangeEvent,
  type ClipboardEvent as ReactClipboardEvent,
  type Dispatch,
  type DragEvent as ReactDragEvent,
  type HTMLAttributes,
  type KeyboardEvent as ReactKeyboardEvent,
  type MutableRefObject,
  type SetStateAction,
} from 'react';
import type { DaemonClient } from '@agentgo/client/daemon';
import type { Language, Messages } from '@agentgo/i18n';
import { SessionStatus, type AgentInfo, type EffortLevel, type ModelAvailability } from '@agentgo/proto/daemon';
import type { Session } from '@agentgo/client/daemon';
import { nextAgentMode, supportedAgentMode } from '@agentgo/core/agent-mode';
import {
  appendQueuedPrompt,
  removeQueuedPrompt,
  sanitizeSessionQueue,
  sessionDraftKey,
  type SessionQueuedPrompt,
} from '@agentgo/core/session-draft';
import {
  filterAgentCommands,
  insertAgentCommand,
  isCommandShapedText,
  slashDraft,
  type AgentCommand,
} from '@agentgo/core/agent-command';
import {
  appendOptimisticSteer,
  removeLiveItem,
  steeredUserLineUuid,
  type TranscriptAttachment,
} from '@agentgo/core/transcript';
import { formatDroppedPaths, WORKSPACE_PATH_DRAG } from '../lib/dropped-paths.js';
import { describeDesktopError } from '../lib/errors.js';
import { normalizeImageMime, type PendingImage } from '../lib/image-attachments.js';
import type { DesktopSessionDraftStore } from '../lib/session-draft-store.js';
import { useComposerAttachments } from './use-composer-attachments.js';
import { useComposerSwitches } from './use-composer-switches.js';
import type { ModelRefValue } from '../lib/model-picker.js';
import { appendUserMessage, removeOptimisticUser, setNotice, type SessionViewState } from '../lib/session-store.js';
import { slashCacheKey, useSlashCommands } from '../lib/slash-command.js';
import type { ToolbarState } from '../lib/toolbar.js';

export interface UseComposerOptions {
  client: DaemonClient | null;
  selected: string | null;
  projectPath?: string | undefined;
  chat: SessionViewState;
  setChat: Dispatch<SetStateAction<SessionViewState>>;
  stickToBottomRef: MutableRefObject<boolean>;
  agents: AgentInfo[];
  agentId: string;
  mode: string;
  currentAgentId: string;
  sendBlockedReason: string | null;
  toolbar: ToolbarState;
  t: Messages;
  language: Language;
  models: ModelAvailability[];
  model: ModelRefValue | null;
  effort: EffortLevel;
  setAgentId: Dispatch<SetStateAction<string>>;
  setMode: Dispatch<SetStateAction<string>>;
  setModel: Dispatch<SetStateAction<ModelRefValue | null>>;
  setModelProviderId: Dispatch<SetStateAction<string>>;
  setEffort: Dispatch<SetStateAction<EffortLevel>>;
  setSessions: Dispatch<SetStateAction<Session[]>>;
  reportError: (error: unknown) => void;
  draftStore?: DesktopSessionDraftStore | undefined;
  draftScope?: string | undefined;
  /** Predicted next prompt for this session, when one is available. */
  promptSuggestion?: string | null;
  onDismissPromptSuggestion?: () => void;
}

export interface ComposerController {
  input: string;
  setInput: Dispatch<SetStateAction<string>>;
  composerRef: MutableRefObject<HTMLTextAreaElement | null>;
  fileInputRef: MutableRefObject<HTMLInputElement | null>;
  commandIndex: number;
  setCommandIndex: Dispatch<SetStateAction<number>>;
  pendingImages: PendingImage[];
  attachmentUrls: Record<string, string>;
  composerDragActive: boolean;
  attachmentFallbackHint: string | null;
  readyCount: number;
  attachmentsBusy: boolean;
  commandDraft: ReturnType<typeof slashDraft>;
  commandItems: ReturnType<typeof filterAgentCommands>;
  slashState: ReturnType<typeof useSlashCommands>['state'];
  refreshSlashCommands: ReturnType<typeof useSlashCommands>['refresh'];
  agentModes: { id: string }[];
  effectiveMode: string;
  onInputChange: (event: ReactChangeEvent<HTMLTextAreaElement>) => void;
  onCompositionStart: () => void;
  onCompositionEnd: () => void;
  onBlur: () => void;
  onPaste: (event: ReactClipboardEvent<HTMLTextAreaElement>) => void;
  onKeyDown: (event: ReactKeyboardEvent<HTMLTextAreaElement>) => void;
  selectAgentCommand: (command: AgentCommand) => void;
  onFileInput: (event: ReactChangeEvent<HTMLInputElement>) => void;
  onRemoveImage: (localId: string) => void;
  onRetryImage: (localId: string) => void;
  onSend: () => void;
  promptSuggestionText: string | null;
  canSteer: boolean;
  insertFilePaths(paths: readonly string[]): void;
  fileDragProps(path: string): Pick<HTMLAttributes<HTMLElement>, 'draggable' | 'onDragStart' | 'onDragEnd'>;
  onDragOver: (event: ReactDragEvent<HTMLDivElement>) => void;
  onDragLeave: (event: ReactDragEvent<HTMLDivElement>) => void;
  onDrop: (event: ReactDragEvent<HTMLDivElement>) => void;
  switchAgent: (value: string) => Promise<void>;
  switchMode: (value: string) => Promise<void>;
  queuedPrompts: SessionQueuedPrompt[];
  queuedPromptError: string | null;
  removeQueuedPrompt(id: string): void;
  retryQueuedPrompt(): void;
}

/**
 * Owns composer input, slash menu, image uploads and the agent/mode/
 * environment switches that only the composer exposes.
 */
export function useComposer({
  client,
  selected,
  projectPath,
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
  language,
  models,
  model,
  effort,
  setAgentId,
  setMode,
  setModel,
  setModelProviderId,
  setEffort,
  setSessions,
  reportError,
  draftStore,
  draftScope,
  promptSuggestion,
  onDismissPromptSuggestion,
}: UseComposerOptions): ComposerController {
  const [input, setInputState] = useState('');
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const inputValueRef = useRef('');
  const inputTouchedRef = useRef(false);
  const draftLoadedKeyRef = useRef<string | null>(null);
  const draftScopeValue = draftScope ?? 'desktop';
  const draftKey =
    selected === null ? null : sessionDraftKey(draftScopeValue, selected);
  const [queuedPrompts, setQueuedPrompts] = useState<SessionQueuedPrompt[]>([]);
  const [queuedPromptError, setQueuedPromptError] = useState<string | null>(null);
  const [queueRetryNonce, setQueueRetryNonce] = useState(0);
  const queuedPromptsRef = useRef<SessionQueuedPrompt[]>([]);
  const queueTouchedRef = useRef(false);
  const queueLoadGenerationRef = useRef(0);
  const flushInFlightRef = useRef(false);
  const awaitingQueuedTurnRef = useRef(false);
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const draftKeyRef = useRef(draftKey);
  draftKeyRef.current = draftKey;

  const updateInput: Dispatch<SetStateAction<string>> = (next) => {
    const value =
      typeof next === 'function' ? next(inputValueRef.current) : next;
    inputTouchedRef.current = true;
    inputValueRef.current = value;
    setInputState(value);
    if (
      draftStore !== undefined &&
      draftKey !== null &&
      draftLoadedKeyRef.current === draftKey
    ) {
      void draftStore.saveText(draftKey, value).catch(() => undefined);
    }
  };
  const setInput = updateInput;

  useEffect(() => {
    let cancelled = false;
    draftLoadedKeyRef.current = null;
    inputTouchedRef.current = false;
    inputValueRef.current = '';
    setInputState('');
    if (draftStore === undefined || draftKey === null) {
      draftLoadedKeyRef.current = draftKey;
      return;
    }
    void draftStore
      .loadText(draftKey)
      .then((text) => {
        if (cancelled) return;
        const next = inputTouchedRef.current ? inputValueRef.current : text;
        inputValueRef.current = next;
        setInputState(next);
        draftLoadedKeyRef.current = draftKey;
      })
      .catch(() => {
        if (!cancelled) draftLoadedKeyRef.current = draftKey;
      });
    return () => {
      cancelled = true;
    };
  }, [draftKey, draftStore]);

  useEffect(() => {
    if (
      draftStore === undefined ||
      draftKey === null ||
      draftLoadedKeyRef.current !== draftKey
    ) {
      return;
    }
    void draftStore.saveText(draftKey, input).catch(() => undefined);
  }, [draftKey, draftStore, input]);

  const persistQueueFor = (
    key: string | null,
    queue: readonly SessionQueuedPrompt[],
  ): void => {
    if (draftStore === undefined || key === null) return;
    void draftStore.saveQueue(key, queue).catch(() => undefined);
  };

  const applyQueue = (
    nextQueue: SessionQueuedPrompt[],
    targetKey = draftKeyRef.current,
    persist = true,
  ): void => {
    if (draftKeyRef.current !== targetKey) {
      persistQueueFor(targetKey, nextQueue);
      return;
    }
    queuedPromptsRef.current = nextQueue;
    setQueuedPrompts(nextQueue);
    if (persist) {
      queueTouchedRef.current = true;
      persistQueueFor(targetKey, nextQueue);
    }
  };

  const restoreQueuedPrompt = (
    prompt: SessionQueuedPrompt,
    targetKey: string | null,
  ): void => {
    if (draftKeyRef.current === targetKey) {
      applyQueue(
        [
          prompt,
          ...queuedPromptsRef.current.filter((item) => item.id !== prompt.id),
        ],
        targetKey,
      );
      return;
    }
    if (draftStore === undefined || targetKey === null) return;
    void draftStore
      .loadQueue(targetKey)
      .then((loaded) =>
        draftStore.saveQueue(targetKey, [
          prompt,
          ...loaded.filter((item) => item.id !== prompt.id),
        ]),
      )
      .catch(() => undefined);
  };

  useEffect(() => {
    const generation = ++queueLoadGenerationRef.current;
    queueTouchedRef.current = false;
    queuedPromptsRef.current = [];
    setQueuedPrompts([]);
    setQueuedPromptError(null);
    awaitingQueuedTurnRef.current = false;
    if (draftStore === undefined || draftKey === null) return;
    void (async () => {
      let loaded: SessionQueuedPrompt[] = [];
      try {
        loaded = sanitizeSessionQueue(await draftStore.loadQueue(draftKey));
      } catch {
        loaded = [];
      }
      if (generation !== queueLoadGenerationRef.current || queueTouchedRef.current) return;
      queuedPromptsRef.current = loaded;
      setQueuedPrompts(loaded);
    })();
  }, [draftKey, draftStore]);
  const [commandMenuClosed, setCommandMenuClosed] = useState(true);
  const [commandIndex, setCommandIndex] = useState(0);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const composingRef = useRef(false);

  const currentAgentInfo = agents.find((agent) => agent.id === currentAgentId);
  const steeringSupported = currentAgentInfo?.steering === true;
  const canSteer = steeringSupported && chat.activeTurnId !== null;
  const agentModes = (currentAgentInfo?.modes ?? []).map((id) => ({ id }));
  const effectiveMode = supportedAgentMode(mode, agentModes);

  const commandDraft = commandMenuClosed ? null : slashDraft(input);
  const slashKey = slashCacheKey(selected, currentAgentId);
  const slashMenuOpen = commandDraft !== null;
  const slashCommands = useSlashCommands({
    client,
    sessionId: selected,
    agentId: currentAgentId,
    enabled: commandDraft !== null,
  });
  const slashState = slashCommands.state;
  const commandItems =
    commandDraft === null ? [] : filterAgentCommands(slashState.commands, commandDraft.query);

  // Remember which session catalogs the user has opened so a finished turn can
  // refresh them even though the menu itself is closed while sending.
  const slashSeenKeysRef = useRef(new Set<string>());
  useEffect(() => {
    if (slashMenuOpen && slashKey !== null) slashSeenKeysRef.current.add(slashKey);
  }, [slashMenuOpen, slashKey]);

  useEffect(() => {
    setCommandIndex(0);
  }, [commandDraft?.query, slashState.status, slashState.commands.length]);

  useEffect(() => {
    setCommandMenuClosed(true);
  }, [selected, currentAgentId]);

  const previousChatStatusRef = useRef(chat.status);
  useEffect(() => {
    if (
      previousChatStatusRef.current !== 'completed' &&
      chat.status === 'completed' &&
      slashKey !== null &&
      slashSeenKeysRef.current.has(slashKey)
    ) {
      // Lazy invalidation: the next open re-fetches from the turn-populated
      // adapter cache. Only fetch now if the menu is actually open.
      slashCommands.invalidate();
      if (slashMenuOpen) slashCommands.reload();
    }
    previousChatStatusRef.current = chat.status;
  }, [
    chat.status,
    slashKey,
    slashMenuOpen,
    slashCommands.invalidate,
    slashCommands.reload,
  ]);

  const attachments = useComposerAttachments({
    client,
    selected,
    draftStore,
    draftScope: draftScopeValue,
    agents,
    agentId,
    models,
    model,
    t,
    notice: (message) => setChat((previous) => setNotice(previous, message)),
  });
  const {
    pendingImages,
    setPendingImages,
    attachmentUrls,
    composerDragActive,
    fileInputRef,
    attachmentFallbackHint,
    readyPendingImages,
    attachmentsBusy,
    addImages,
    attachmentNotice,
    setComposerDragActive,
  } = attachments;
  const { switchAgent, switchMode } = useComposerSwitches({
    client,
    selected,
    agents,
    model,
    effort,
    mode,
    t,
    setAgentId,
    setMode,
    setModel,
    setModelProviderId,
    setEffort,
    setSessions,
    reportError,
  });

  const promptSuggestionText =
    promptSuggestion != null &&
    promptSuggestion.length > 0 &&
    input.length === 0 &&
    chat.status === 'completed' &&
    commandDraft === null &&
    pendingImages.length === 0 &&
    !attachmentsBusy &&
    !toolbar.canInterrupt
      ? promptSuggestion
      : null;

  const acceptPromptSuggestion = (): void => {
    if (promptSuggestionText === null) return;
    setInput(promptSuggestionText);
    requestAnimationFrame(() => {
      const element = composerRef.current;
      if (element === null) return;
      element.focus();
      element.setSelectionRange(promptSuggestionText.length, promptSuggestionText.length);
    });
  };

  const selectAgentCommand = (command: AgentCommand): void => {
    const inserted = insertAgentCommand(command);
    setInput(inserted);
    setCommandMenuClosed(true);
    requestAnimationFrame(() => {
      const element = composerRef.current;
      if (element !== null) {
        element.focus();
        element.setSelectionRange(inserted.length, inserted.length);
      }
    });
  };

  const insertFilePaths = (paths: readonly string[]): void => {
    const block = formatDroppedPaths(paths);
    if (block.length === 0) return;
    const element = composerRef.current;
    const start = Math.min(element?.selectionStart ?? input.length, input.length);
    const end = Math.min(Math.max(element?.selectionEnd ?? start, start), input.length);
    const before = input.slice(0, start);
    const after = input.slice(end);
    const lead = before.length > 0 && !/\s$/.test(before) ? ' ' : '';
    const trail = after.length > 0 && !/^\s/.test(after) ? ' ' : '';
    setInput(`${before}${lead}${block}${trail}${after}`);
    setCommandMenuClosed(true);
    const caret = before.length + lead.length + block.length;
    requestAnimationFrame(() => {
      const node = composerRef.current;
      if (node === null) return;
      node.focus();
      node.setSelectionRange(caret, caret);
    });
  };

  // Keep the absolute path in this window. The drag data only identifies the gesture.
  const draggedFile = useRef<{ token: string; path: string } | null>(null);
  useEffect(() => {
    draggedFile.current = null;
    setComposerDragActive(false);
  }, [selected, projectPath, setComposerDragActive]);

  const fileDragProps: ComposerController['fileDragProps'] = (relativePath) => ({
    draggable: Boolean(projectPath),
    onDragStart: (event) => {
      const path = projectPath && window.agentgo?.resolveWorkspaceFilePath?.(projectPath, relativePath);
      if (!path) {
        event.preventDefault();
        return;
      }
      const token = crypto.randomUUID();
      draggedFile.current = { token, path };
      event.dataTransfer.effectAllowed = 'copy';
      event.dataTransfer.setData(WORKSPACE_PATH_DRAG, token);
    },
    onDragEnd: () => {
      draggedFile.current = null;
      setComposerDragActive(false);
    },
  });

  const handleComposerDrop = (event: ReactDragEvent<HTMLDivElement>): void => {
    event.preventDefault();
    setComposerDragActive(false);
    if (event.dataTransfer.types.includes(WORKSPACE_PATH_DRAG)) {
      const file = draggedFile.current;
      draggedFile.current = null;
      if (file !== null && event.dataTransfer.getData(WORKSPACE_PATH_DRAG) === file.token) {
        insertFilePaths([file.path]);
      }
      return;
    }
    const dropped = [...event.dataTransfer.files];
    if (dropped.length === 0) return;
    const imageFiles = dropped.filter(
      (file) => normalizeImageMime(file.type) !== undefined,
    );
    if (imageFiles.length > 0) addImages(imageFiles);
    const paths: string[] = [];
    let unavailable = 0;
    for (const file of dropped) {
      if (normalizeImageMime(file.type) !== undefined) continue;
      const path = window.agentgo?.getPathForFile?.(file) ?? '';
      if (path.trim().length > 0) paths.push(path);
      else unavailable += 1;
    }
    if (paths.length > 0) insertFilePaths(paths);
    if (unavailable > 0) attachmentNotice(t.chat.attachments.pathUnavailable);
  };

  const steer = async (text: string): Promise<void> => {
    if (client === null || selected === null || chat.activeTurnId === null) return;
    const turnId = chat.activeTurnId;
    const clientMessageId = `desktop-msg-${Date.now()}-${Math.random()
      .toString(36)
      .slice(2, 8)}`;
    stickToBottomRef.current = true;
    setInput('');
    setCommandMenuClosed(true);
    setChat((previous) =>
      appendOptimisticSteer(previous, turnId, clientMessageId, text),
    );
    try {
      await client.steerTurn({ sessionId: selected, clientMessageId, input: text });
    } catch (error) {
      setChat((previous) =>
        removeLiveItem(previous, turnId, steeredUserLineUuid(clientMessageId)),
      );
      setInput((current) => (current.length === 0 ? text : current));
      const raw = error instanceof Error ? error.message : t.desktop.errors.sendFailed;
      const turnEnded =
        raw.includes('steering_not_delivered') ||
        raw.includes('turn_ending') ||
        raw.includes('no_active_turn');
      const message = turnEnded ? t.chat.steeringTurnEnded : raw;
      setChat((previous) => setNotice(previous, message));
    }
  };

  const queueStateRef = useRef({
    status: chat.status,
    activeTurnId: chat.activeTurnId,
    sendBlockedReason,
  });
  queueStateRef.current = {
    status: chat.status,
    activeTurnId: chat.activeTurnId,
    sendBlockedReason,
  };

  const enqueueCurrent = (
    text: string,
    readyImages: readonly PendingImage[],
  ): void => {
    const attachments: TranscriptAttachment[] = readyImages.flatMap((image) =>
      image.attachmentId === undefined
        ? []
        : [
            {
              id: image.attachmentId,
              name: image.name,
              mimeType: image.mimeType,
              size: image.size,
              sha256: image.sha256,
            },
          ],
    );
    const prompt: SessionQueuedPrompt = {
      id: `desktop-queue-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      text,
      attachments,
    };
    setInput('');
    setCommandMenuClosed(true);
    setPendingImages([]);
    setQueuedPromptError(null);
    applyQueue(appendQueuedPrompt(queuedPromptsRef.current, prompt));
  };

  const flushQueuedPrompt = async (): Promise<void> => {
    const head = queuedPromptsRef.current[0];
    const state = queueStateRef.current;
    if (
      client === null ||
      selected === null ||
      head === undefined ||
      flushInFlightRef.current ||
      state.status !== 'completed' ||
      state.activeTurnId !== null ||
      state.sendBlockedReason !== null
    ) {
      return;
    }
    flushInFlightRef.current = true;
    const targetSelected = selected;
    const targetKey = draftKey;
    const clientTurnId = `desktop-${Date.now()}`;
    const attachments: TranscriptAttachment[] = head.attachments.map(
      (attachment) => ({ ...attachment }),
    );
    let submissionStarted = false;
    try {
      if (queuedPromptsRef.current[0]?.id !== head.id) return;
      applyQueue(
        queuedPromptsRef.current.filter((item) => item.id !== head.id),
        targetKey,
      );
      awaitingQueuedTurnRef.current = true;
      setQueuedPromptError(null);
      stickToBottomRef.current = true;
      setChat((previous) =>
        appendUserMessage(previous, head.text, clientTurnId, attachments),
      );
      submissionStarted = true;
      await client.startTurn({
        sessionId: targetSelected,
        clientTurnId,
        input: head.text,
        attachmentIds: attachments.map((attachment) => attachment.id),
      });
      setSessions((previous) =>
        previous.map((session) =>
          session.id === targetSelected
            ? { ...session, status: SessionStatus.RUNNING }
            : session,
        ),
      );
    } catch (error) {
      if (!mountedRef.current) return;
      if (submissionStarted) {
        awaitingQueuedTurnRef.current = false;
        if (selectedRef.current === targetSelected) {
          setChat((previous) => removeOptimisticUser(previous, clientTurnId));
        }
        restoreQueuedPrompt(head, targetKey);
        if (selectedRef.current === targetSelected) {
          const info = describeDesktopError(error, t, language);
          const message =
            info.hint === undefined ? info.title : `${info.title} ${info.hint}`;
          setQueuedPromptError(message);
        }
      }
    } finally {
      flushInFlightRef.current = false;
    }
  };
  const flushQueuedPromptRef = useRef(flushQueuedPrompt);
  flushQueuedPromptRef.current = flushQueuedPrompt;

  useEffect(() => {
    if (queuedPrompts.length === 0) return;
    if (chat.status === 'ended') {
      setQueuedPromptError(t.chat.queue.sessionEnded);
      return;
    }
    if (
      chat.status !== 'completed' ||
      chat.activeTurnId !== null ||
      sendBlockedReason !== null ||
      queuedPromptError !== null ||
      awaitingQueuedTurnRef.current ||
      flushInFlightRef.current
    ) {
      return;
    }
    void flushQueuedPromptRef.current();
  }, [
    queuedPrompts.length,
    chat.status,
    chat.activeTurnId,
    sendBlockedReason,
    queuedPromptError,
    queueRetryNonce,
    t,
  ]);

  useEffect(() => {
    if (chat.status !== 'completed' || chat.activeTurnId !== null) {
      awaitingQueuedTurnRef.current = false;
    }
  }, [chat.status, chat.activeTurnId]);

  const removeQueued = (id: string): void => {
    const head = queuedPromptsRef.current[0];
    const next = removeQueuedPrompt(queuedPromptsRef.current, id);
    applyQueue(next);
    if (head?.id === id || next.length === 0) setQueuedPromptError(null);
  };

  const retryQueued = (): void => {
    if (chat.status === 'ended') {
      setQueuedPromptError(t.chat.queue.sessionEnded);
      return;
    }
    setQueuedPromptError(null);
    setQueueRetryNonce((value) => value + 1);
  };

  const send = async (): Promise<void> => {
    if (client === null || selected === null) return;
    const readyImages = pendingImages.filter(
      (image) => image.status === 'ready' && image.attachmentId !== undefined,
    );
    const busy = chat.status === 'running' || chat.status === 'pending';
    if (pendingImages.some((image) => image.status !== 'ready')) return;
    const hasQueuedPrompt = queuedPromptsRef.current.length > 0;
    const suggestionText =
      input.length === 0 && readyImages.length === 0 && !hasQueuedPrompt
        ? promptSuggestionText
        : null;
    if (input.trim().length === 0 && readyImages.length === 0 && suggestionText === null) return;
    const text = suggestionText ?? input;
    if (suggestionText !== null) onDismissPromptSuggestion?.();
    if (busy && isCommandShapedText(text)) {
      setChat((previous) =>
        setNotice(
          previous,
          t.chat.slash.runningNotice,
        ),
      );
      return;
    }
    if (chat.status === 'ended') {
      setChat((previous) =>
        setNotice(previous, t.chat.slash.sessionEnded),
      );
      return;
    }
    if (isCommandShapedText(text) && readyImages.length > 0) {
      attachmentNotice(t.chat.attachments.commandConflict);
      return;
    }
    if (busy) {
      if (pendingImages.length > 0 || hasQueuedPrompt) {
        enqueueCurrent(text, readyImages);
        return;
      }
      if (!steeringSupported) {
        setChat((previous) =>
          setNotice(previous, t.chat.steeringUnsupported),
        );
        return;
      }
      if (!canSteer) {
        setChat((previous) => setNotice(previous, t.chat.turnRunningNotice));
        return;
      }
      await steer(text);
      return;
    }
    if (sendBlockedReason !== null) {
      setChat((previous) => setNotice(previous, sendBlockedReason));
      return;
    }
    if (hasQueuedPrompt) {
      enqueueCurrent(text, readyImages);
      return;
    }
    const attachments: TranscriptAttachment[] = readyImages.flatMap((image) =>
      image.attachmentId === undefined
        ? []
        : [
            {
              id: image.attachmentId,
              name: image.name,
              mimeType: image.mimeType,
              size: image.size,
              sha256: image.sha256,
            },
          ],
    );
    const sentImages = readyImages;
    setInput('');
    setCommandMenuClosed(true);
    setPendingImages([]);
    const clientTurnId = `desktop-${Date.now()}`;
    // Sending always brings the conversation to the latest message.
    stickToBottomRef.current = true;
    setChat((previous) =>
      appendUserMessage(previous, text, clientTurnId, attachments),
    );
    try {
      await client.startTurn({
        sessionId: selected,
        clientTurnId,
        input: text,
        attachmentIds: attachments.map((attachment) => attachment.id),
      });
      // The daemon has accepted the turn; reflect it in the list immediately
      // instead of waiting for the durable `session.updated` round-trip.
      setSessions((previous) =>
        previous.map((session) =>
          session.id === selected ? { ...session, status: SessionStatus.RUNNING } : session,
        ),
      );
    } catch (error) {
      setInput((current) => (current.length === 0 ? text : current));
      setPendingImages((current) => (current.length === 0 ? sentImages : current));
      const info = describeDesktopError(error, t, language);
      const message =
        info.hint === undefined ? info.title : `${info.title} ${info.hint}`;
      setChat((previous) =>
        setNotice(
          removeOptimisticUser(previous, clientTurnId),
          message,
        ),
      );
    }
  };

  const handleComposerKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>): void => {
    if (composingRef.current || event.nativeEvent.isComposing) return;
    if (
      event.key === 'Tab' &&
      event.shiftKey &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      agentModes.length > 1 &&
      !toolbar.modeDisabled
    ) {
      const next = nextAgentMode(effectiveMode, agentModes);
      if (next !== '' && next !== effectiveMode) {
        event.preventDefault();
        void switchMode(next);
      }
      return;
    }
    const menuOpen = commandDraft !== null;
    if (menuOpen && event.key === 'Escape') {
      event.preventDefault();
      setCommandMenuClosed(true);
      return;
    }
    if (menuOpen && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      if (commandItems.length === 0) return;
      event.preventDefault();
      setCommandIndex((previous) => {
        const next = event.key === 'ArrowDown' ? previous + 1 : previous - 1;
        return (next + commandItems.length) % commandItems.length;
      });
      return;
    }
    if (menuOpen && (event.key === 'Enter' || (event.key === 'Tab' && !event.shiftKey))) {
      if (event.key === 'Enter' && event.shiftKey) {
        setCommandMenuClosed(true);
        return;
      }
      if (event.metaKey || event.ctrlKey) return;
      if (commandItems.length > 0) {
        event.preventDefault();
        const command = commandItems[Math.min(commandIndex, commandItems.length - 1)];
        if (command !== undefined) selectAgentCommand(command);
        return;
      }
      if (event.key === 'Tab') {
        event.preventDefault();
        setCommandMenuClosed(true);
        return;
      }
    }
    if (
      promptSuggestionText !== null &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey
    ) {
      if (event.key === 'Tab' && !event.shiftKey) {
        event.preventDefault();
        acceptPromptSuggestion();
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        onDismissPromptSuggestion?.();
        return;
      }
    }
    if (event.key === 'Enter' && !event.shiftKey && !event.metaKey && !event.ctrlKey) {
      event.preventDefault();
      void send();
    }
  };

  return {
    input,
    setInput,
    composerRef,
    fileInputRef,
    commandIndex,
    setCommandIndex,
    pendingImages,
    attachmentUrls,
    composerDragActive,
    attachmentFallbackHint,
    readyCount: readyPendingImages.length,
    attachmentsBusy,
    commandDraft,
    commandItems,
    slashState,
    refreshSlashCommands: slashCommands.refresh,
    agentModes,
    effectiveMode,
    onInputChange: (event) => {
      setInput(event.target.value);
      setCommandMenuClosed(false);
    },
    onCompositionStart: () => {
      composingRef.current = true;
    },
    onCompositionEnd: () => {
      composingRef.current = false;
    },
    onBlur: () => {
      setCommandMenuClosed(true);
    },
    onPaste: attachments.handleComposerPaste,
    onKeyDown: handleComposerKeyDown,
    selectAgentCommand,
    onFileInput: attachments.handleImageFileInput,
    onRemoveImage: attachments.removePendingImage,
    onRetryImage: attachments.retryPendingImage,
    onSend: () => void send(),
    promptSuggestionText,
    canSteer,
    insertFilePaths,
    fileDragProps,
    onDragOver: attachments.handleComposerDragOver,
    onDragLeave: attachments.handleComposerDragLeave,
    onDrop: handleComposerDrop,
    switchAgent,
    switchMode,
    queuedPrompts,
    queuedPromptError,
    removeQueuedPrompt: removeQueued,
    retryQueuedPrompt: retryQueued,
  };
}
