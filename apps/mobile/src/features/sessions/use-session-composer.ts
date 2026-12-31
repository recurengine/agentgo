import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentRef,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from 'react';
import { formatComposerFilePath } from '@agentgo/core/files';
import { SharingCancelled, useAiSharing } from '../privacy/AiSharing.js';
import { discardIncomingFiles, pickFiles, type IncomingFile } from '../../platform/file-intake.js';
import { readIncomingFile, stageAttachment } from '../inbox/attachments.js';
import { intakeError } from '../inbox/file-tasks.js';
import {
  appendQueuedPrompt,
  cloneSessionDraft,
  emptySessionDraft,
  hasSessionDraftContent,
  removeQueuedPrompt,
  restoreFailedSubmission,
  sanitizeSessionDraft,
  sanitizeSessionQueue,
  type SessionDraft,
  type SessionQueuedPrompt,
} from '@agentgo/core/session-draft';
import * as ImagePicker from 'expo-image-picker';
import { Keyboard, Platform, type TextInput } from 'react-native';
import type { Messages } from '@agentgo/i18n';
import type {
  MobileAgent,
  MobileCommandList,
  MobileModelAvailability,
} from '@agentgo/core/mobile';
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
import type { RelayPort } from '../../platform/relay-provider.js';
import type { SessionDraftStore } from '../../platform/session-drafts.js';
import { mobileModelKey } from './model-tree.js';
import {
  appendUser,
  removeOptimisticUser,
  type MobileSessionView,
} from '../../state/session-reducer.js';
import {
  MAX_PENDING_IMAGES,
  canPreviewImage,
  loadImagePreview,
  preparePickedImage,
  randomImageId,

  type MobilePendingImage,
} from './image-attachments.js';

type CommandStatus = 'idle' | 'loading' | 'ready' | 'unsupported' | 'unavailable' | 'error';

interface CachedCommandList {
  commands: AgentCommand[];
  state: CommandStatus;
  code?: string;
  detail?: string;
  loadedAt: number;
}

function draftImage(image: MobilePendingImage) {
  return {
    id: image.localId,
    name: image.name,
    mimeType: image.mimeType,
    size: image.size,
    sha256: image.sha256,
    blobRef: image.uri,
  };
}

function pendingDraftImage(
  image: ReturnType<typeof draftImage>,
): MobilePendingImage {
  return {
    localId: image.id,
    clientTurnId: `mobile-upload-${Date.now()}-${image.id}`,
    clientAttachmentId: image.id,
    uri: image.blobRef,
    name: image.name,
    mimeType: image.mimeType,
    size: image.size,
    sha256: image.sha256,
    status: 'uploading',
    progress: 0,
  };
}

export interface UseSessionComposerOptions {
  sessionId: string;
  relayRef: MutableRefObject<RelayPort | null>;
  connection: 'connecting' | 'online' | 'offline';
  view: MobileSessionView;
  setView: Dispatch<SetStateAction<MobileSessionView>>;
  setError: Dispatch<SetStateAction<string | null>>;
  onSendFailure: (caught: unknown, overrideMessage?: string) => void;
  agents: readonly MobileAgent[];
  agentId: string;
  models: readonly MobileModelAvailability[];
  model: { providerId: string; modelId: string } | null;
  modelBlockedReason: string | null;
  scrollToLatest: () => void;
  messages: Messages;
  inputRef: MutableRefObject<ComponentRef<typeof TextInput> | null>;
  draftStore?: SessionDraftStore | undefined;
  draftScope?: string | undefined;
  /** Suggested next prompt; sending with an empty composer submits it. */
  promptSuggestion?: string | null;
  onUsePromptSuggestion?: () => void;
}

export interface SessionComposerController {
  input: string;
  changeInput(value: string): void;
  insertFilePath: ((path: string) => void) | undefined;
  pendingImages: MobilePendingImage[];
  attachmentUrls: Record<string, string>;
  imageSheetOpen: boolean;
  setImageSheetOpen: Dispatch<SetStateAction<boolean>>;
  commandDraft: ReturnType<typeof slashDraft>;
  commandItems: AgentCommand[];
  commandStatus: CommandStatus;
  commandCode: string | undefined;
  commandDetail: string | undefined;
  selectCommand(command: AgentCommand): void;
  retryCommands(): void;
  pickImages(source: 'library' | 'camera' | 'files'): Promise<void>;
  removePendingImage(localId: string): void;
  retryPendingImage(localId: string): void;
  loadAttachment(attachmentId: string, mimeType: string): Promise<string | undefined>;
  interrupt(): Promise<void>;
  send(): Promise<void>;
  interruptible: boolean;
  sendControlDisabled: boolean;
  attachmentHint: string | null;
  queuedPrompts: SessionQueuedPrompt[];
  queuedPromptError: string | null;
  removeQueuedPrompt(id: string): void;
  retryQueuedPrompt(): void;
}

/**
 * Owns composer input, image attachments/upload, slash-command discovery and
 * turn submission (send/steer/interrupt). Relay access stays behind the
 * injected port so the screen does not touch transport details.
 */
export function useSessionComposer({
  sessionId,
  relayRef,
  connection,
  view,
  setView,
  setError,
  onSendFailure,
  agents,
  agentId,
  models,
  model,
  modelBlockedReason,
  scrollToLatest,
  messages,
  inputRef,
  draftStore,
  draftScope,
  promptSuggestion,
  onUsePromptSuggestion,
}: UseSessionComposerOptions): SessionComposerController {
  const m = messages;
  const { authorize } = useAiSharing();
  const sk = m.mobile.session;
  const [input, setInput] = useState('');
  const [pendingImages, setPendingImages] = useState<MobilePendingImage[]>([]);
  const [attachmentUrls, setAttachmentUrls] = useState<Record<string, string>>({});
  const [imageSheetOpen, setImageSheetOpen] = useState(false);
  const [queuedPrompts, setQueuedPrompts] = useState<SessionQueuedPrompt[]>([]);
  const [queuedPromptError, setQueuedPromptError] = useState<string | null>(null);
  const [queueRetryNonce, setQueueRetryNonce] = useState(0);

  const draftScopeValue = draftScope ?? 'default';
  const mountedRef = useRef(true);
  const sessionIdRef = useRef(sessionId);
  sessionIdRef.current = sessionId;
  const draftScopeRef = useRef(draftScopeValue);
  draftScopeRef.current = draftScopeValue;
  const queuedPromptsRef = useRef<SessionQueuedPrompt[]>([]);
  const queueTouchedRef = useRef(false);
  const queueLoadGenerationRef = useRef(0);
  const flushInFlightRef = useRef(false);
  const awaitingQueuedTurnRef = useRef(false);
  const draftStoreRef = useRef(draftStore);
  draftStoreRef.current = draftStore;
  const draftSessionRef = useRef(sessionId);
  draftSessionRef.current = sessionId;
  const draftRef = useRef<SessionDraft>(emptySessionDraft());
  const inputValueRef = useRef('');
  const pendingImagesValueRef = useRef<MobilePendingImage[]>([]);
  const draftTextTouchedRef = useRef(false);
  const draftImagesTouchedRef = useRef(false);
  const draftLoadGenerationRef = useRef(0);
  const draftLoadedRef = useRef(false);
  const [draftReady, setDraftReady] = useState(draftStore === undefined);
  const draftKeyRef = useRef(`${draftScopeValue}|${sessionId}`);
  draftKeyRef.current = `${draftScopeValue}|${sessionId}`;

  const persistDraft = (next: SessionDraft, targetSessionId = sessionId): void => {
    draftRef.current = next;
    const store = draftStoreRef.current;
    if (store === undefined || !draftLoadedRef.current) return;
    void store
      .save(draftScopeValue, targetSessionId, next)
      .catch(() => undefined);
  };

  const applyInputValue = (next: string, persist = true): void => {
    inputValueRef.current = next;
    setInput(next);
    draftRef.current = { ...draftRef.current, text: next };
    if (persist) persistDraft(draftRef.current);
  };

  const applyImages = (
    nextImages: MobilePendingImage[],
    persist = true,
  ): void => {
    pendingImagesValueRef.current = nextImages;
    setPendingImages(nextImages);
    draftRef.current = {
      ...draftRef.current,
      images: nextImages.map(draftImage),
    };
    if (persist) persistDraft(draftRef.current);
  };

  const persistQueueFor = (
    scope: string,
    targetSessionId: string,
    queue: readonly SessionQueuedPrompt[],
  ): void => {
    const store = draftStoreRef.current;
    if (store === undefined) return;
    void store.saveQueue(scope, targetSessionId, queue).catch(() => undefined);
  };

  const applyQueue = (
    nextQueue: SessionQueuedPrompt[],
    targetSessionId = sessionId,
    targetScope = draftScopeValue,
    persist = true,
  ): void => {
    if (sessionIdRef.current !== targetSessionId) {
      persistQueueFor(targetScope, targetSessionId, nextQueue);
      return;
    }
    queuedPromptsRef.current = nextQueue;
    setQueuedPrompts(nextQueue);
    if (persist) {
      queueTouchedRef.current = true;
      persistQueueFor(targetScope, targetSessionId, nextQueue);
    }
  };

  const restoreQueuedPrompt = (
    prompt: SessionQueuedPrompt,
    targetSessionId: string,
    targetScope: string,
  ): void => {
    if (sessionIdRef.current === targetSessionId) {
      applyQueue(
        [
          prompt,
          ...queuedPromptsRef.current.filter((item) => item.id !== prompt.id),
        ],
        targetSessionId,
        targetScope,
      );
      return;
    }
    const store = draftStoreRef.current;
    if (store === undefined) return;
    void store
      .loadQueue(targetScope, targetSessionId)
      .then((loaded) =>
        store.saveQueue(targetScope, targetSessionId, [
          prompt,
          ...loaded.filter((item) => item.id !== prompt.id),
        ]),
      )
      .catch(() => undefined);
  };

  useEffect(() => {
    const store = draftStoreRef.current;
    const generation = ++queueLoadGenerationRef.current;
    queueTouchedRef.current = false;
    queuedPromptsRef.current = [];
    setQueuedPrompts([]);
    setQueuedPromptError(null);
    awaitingQueuedTurnRef.current = false;
    if (store === undefined) return;
    void (async () => {
      let loaded: SessionQueuedPrompt[] = [];
      try {
        loaded = sanitizeSessionQueue(await store.loadQueue(draftScopeValue, sessionId));
      } catch {
        loaded = [];
      }
      if (generation !== queueLoadGenerationRef.current || queueTouchedRef.current) return;
      queuedPromptsRef.current = loaded;
      setQueuedPrompts(loaded);
    })();
  }, [draftScopeValue, sessionId, draftStore]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (!draftStoreRef.current) void discardIncomingFiles(pendingImagesValueRef.current);
    };
  }, []);
  const [commandMenuClosed, setCommandMenuClosed] = useState(true);
  const [commands, setCommands] = useState<AgentCommand[]>([]);
  const [commandStatus, setCommandStatus] = useState<CommandStatus>('idle');
  const [commandCode, setCommandCode] = useState<string | undefined>(undefined);
  const [commandDetail, setCommandDetail] = useState<string | undefined>(undefined);
  const commandSeqRef = useRef(0);
  const commandCacheRef = useRef<Map<string, CachedCommandList>>(new Map());
  const [commandNonce, setCommandNonce] = useState(0);
  const commandRefreshRef = useRef(false);
  const commandStateKeyRef = useRef<string | null>(null);

  const commandKey = `${sessionId}|${agentId}`;
  const commandDraft = commandMenuClosed ? null : slashDraft(input);
  const commandItems =
    commandDraft === null ? [] : filterAgentCommands(commands, commandDraft.query);

  useEffect(() => {
    setCommandMenuClosed(true);
  }, [agentId]);

  useEffect(() => {
    if (commandStateKeyRef.current !== commandKey) {
      commandStateKeyRef.current = commandKey;
      commandSeqRef.current += 1;
      setCommands([]);
      setCommandStatus('idle');
      setCommandCode(undefined);
      setCommandDetail(undefined);
    }
    if (commandDraft === null || connection !== 'online') {
      commandSeqRef.current += 1;
      return;
    }
    const relay = relayRef.current;
    if (relay === null) return;
    const cached = commandCacheRef.current.get(commandKey);
    const refresh = commandRefreshRef.current;
    commandRefreshRef.current = false;
    if (!refresh && cached !== undefined && Date.now() - cached.loadedAt < 60_000) {
      commandSeqRef.current += 1;
      setCommands(cached.commands);
      setCommandStatus(cached.state);
      setCommandCode(cached.code);
      setCommandDetail(cached.detail);
      return;
    }
    const seq = ++commandSeqRef.current;
    setCommandStatus('loading');
    void (async () => {
      try {
        const result = (await relay.request('list_commands', {
          sessionId,
          refresh,
        })) as MobileCommandList & { error?: string };
        if (seq !== commandSeqRef.current) return;
        const nextCommands = result.commands ?? [];
        const nextState = result.state ?? 'error';
        const nextCode = result.code;
        const nextDetail = result.detail ?? result.error;
        setCommands(nextCommands);
        setCommandStatus(nextState);
        setCommandCode(nextCode);
        setCommandDetail(nextDetail);
        if (nextState === 'ready') {
          commandCacheRef.current.set(commandKey, {
            commands: nextCommands,
            state: nextState,
            ...(nextCode === undefined ? {} : { code: nextCode }),
            ...(nextDetail === undefined ? {} : { detail: nextDetail }),
            loadedAt: Date.now(),
          });
        }
      } catch (caught) {
        if (seq !== commandSeqRef.current) return;
        setCommandStatus('error');
        setCommandDetail(
          caught instanceof Error ? caught.message : m.chat.slash.error,
        );
      }
    })();
  }, [
    commandDraft !== null,
    commandKey,
    sessionId,
    connection,
    commandNonce,
    relayRef,
    m,
  ]);

  const selectCommand = (command: AgentCommand): void => {
    const inserted = insertAgentCommand(command);
    draftTextTouchedRef.current = true;
    applyInputValue(inserted);
    setCommandMenuClosed(true);
    setTimeout(() => {
      inputRef.current?.focus();
    }, 0);
  };

  const retryCommands = (): void => {
    commandRefreshRef.current = true;
    commandCacheRef.current.delete(commandKey);
    setCommandNonce((value) => value + 1);
  };

  const updatePendingImage = (
    localId: string,
    patch: Partial<MobilePendingImage>,
  ): void => {
    const next = pendingImagesValueRef.current.map((image) =>
      image.localId === localId ? { ...image, ...patch } : image,
    );
    pendingImagesValueRef.current = next;
    setPendingImages(next);
  };

  const attachmentErrorMessage = (
    code: 'unsupported' | 'too_large' | 'read_failed',
  ): string => {
    if (code === 'too_large') return m.mobile.fileInbox.tooLarge;
    if (code === 'unsupported') return m.chat.attachments.unsupported;
    return m.chat.attachments.uploadFailed;
  };

  const uploadPendingImage = async (
    image: MobilePendingImage,
    targetSessionId: string,
  ): Promise<void> => {
    const relay = relayRef.current;
    if (relay === null) return;
    const sameRelay = () => mountedRef.current && relayRef.current === relay &&
      draftSessionRef.current === targetSessionId;
    const active = () => sameRelay() &&
      pendingImagesValueRef.current.some((item) =>
        item.localId === image.localId && item.clientTurnId === image.clientTurnId,
      );
    try {
      const attachment = await stageAttachment(
        relay, targetSessionId, image,
        (progress) => updatePendingImage(image.localId, { progress }),
        active, sameRelay,
      );
      if (!active()) return;
      if (canPreviewImage(image)) {
        setAttachmentUrls((previous) => ({ ...previous, [attachment.id]: image.uri }));
      }
      updatePendingImage(image.localId, {
        status: 'ready',
        progress: 100,
        attachmentId: attachment.id,
        sha256: attachment.sha256,
      });
    } catch (caught) {
      if (!active()) return;
      updatePendingImage(image.localId, {
        status: 'error',
        error:
          caught instanceof Error
            ? caught.message
            : m.chat.attachments.uploadFailed,
      });
    }
  };

  const addPickedImages = async (
    assets: readonly (ImagePicker.ImagePickerAsset | IncomingFile)[],
  ): Promise<void> => {
    if (relayRef.current === null) return;
    const store = draftStoreRef.current;
    for (const asset of assets) {
      const prepared = 'name' in asset ? await readIncomingFile(asset) : await preparePickedImage(asset);
      if (!mountedRef.current || draftSessionRef.current !== sessionId) return;
      if ('error' in prepared) {
        setError('name' in asset
          ? intakeError({ code: prepared.error }, m.mobile.fileInbox)
          : attachmentErrorMessage(prepared.error));
        continue;
      }
      const localId = randomImageId();
      let uri = prepared.uri;
      if (store !== undefined) {
        try {
          uri = await store.saveImage(
            draftScopeValue,
            sessionId,
            localId,
            prepared.uri,
          );
        } catch {
          setError(m.chat.attachments.uploadFailed);
          continue;
        }
      }
      if (!mountedRef.current || draftSessionRef.current !== sessionId ||
          pendingImagesValueRef.current.length >= MAX_PENDING_IMAGES) {
        if (store) await store.deleteImages([uri]).catch(() => undefined);
        if (mountedRef.current && draftSessionRef.current === sessionId) {
          setError(m.mobile.fileInbox.tooMany);
        }
        return;
      }
      const image: MobilePendingImage = {
        localId,
        clientTurnId: `mobile-upload-${Date.now()}-${localId}`,
        clientAttachmentId: randomImageId(),
        uri,
        name: prepared.name,
        mimeType: prepared.mimeType,
        size: prepared.size,
        sha256: prepared.sha256,
        status: 'uploading',
        progress: 0,
      };
      const nextImages = [...pendingImagesValueRef.current, image];
      const nextDraft: SessionDraft = {
        ...draftRef.current,
        images: nextImages.map(draftImage),
      };
      if (store !== undefined) {
        try {
          await store.save(draftScopeValue, sessionId, nextDraft);
        } catch {
          await store.deleteImages([uri]).catch(() => undefined);
          setError(m.chat.attachments.uploadFailed);
          continue;
        }
      }
      draftImagesTouchedRef.current = true;
      draftRef.current = nextDraft;
      applyImages(nextImages, false);
      void uploadPendingImage(image, sessionId);
    }
  };

  const pickImages = async (source: 'library' | 'camera' | 'files'): Promise<void> => {
    setImageSheetOpen(false);
    if (relayRef.current === null) return;
    const room = MAX_PENDING_IMAGES - pendingImages.length;
    if (room <= 0) {
      setError(m.mobile.fileInbox.tooMany);
      return;
    }
    try {
      if (source === 'files') {
        const files = await pickFiles();
        try {
          if (files.length > room) setError(m.mobile.fileInbox.tooMany);
          else if (mountedRef.current) await addPickedImages(files);
        } finally {
          // Without a draft store, the original native URI is the upload source
          // for retries. Its owner releases it on removal, success or unmount.
          await discardIncomingFiles(files.filter((file) =>
            !pendingImagesValueRef.current.some((pending) => pending.uri === file.uri),
          ));
        }
        return;
      }
      if (source === 'camera') {
        if (!(await ImagePicker.requestCameraPermissionsAsync()).granted) {
          setError(m.mobile.privacy.cameraDenied);
          return;
        }
      } else if (Platform.OS !== 'ios' && !(await ImagePicker.requestMediaLibraryPermissionsAsync()).granted) {
        // PHPicker can grant access to just the images the user chooses.
        setError(m.chat.attachments.permissionDenied);
        return;
      }
      const result = source === 'camera'
        ? await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 1 })
        : await ImagePicker.launchImageLibraryAsync({
            mediaTypes: ['images'],
            allowsMultipleSelection: true,
            selectionLimit: room,
            quality: 1,
          });
      if (result.canceled || result.assets.length === 0 || !mountedRef.current) return;
      await addPickedImages(result.assets.slice(0, room));
    } catch (error) {
      if (mountedRef.current) {
        setError(source === 'files'
          ? intakeError(error, m.mobile.fileInbox)
          : m.mobile.privacy.pickerFailed);
      }
    }
  };

  const removePendingImage = (localId: string): void => {
    const image = pendingImagesValueRef.current.find(
      (entry) => entry.localId === localId,
    );
    if (image === undefined) return;
    if (image.attachmentId !== undefined) {
      const attachmentId = image.attachmentId;
      setAttachmentUrls((previous) => {
        const next = { ...previous };
        delete next[attachmentId];
        return next;
      });
    }
    draftImagesTouchedRef.current = true;
    applyImages(
      pendingImagesValueRef.current.filter((entry) => entry.localId !== localId),
    );
    const store = draftStoreRef.current;
    if (store !== undefined) {
      void store.deleteImages([image.uri]).catch(() => undefined);
    } else {
      void discardIncomingFiles([image]);
    }
  };

  const retryPendingImage = (localId: string): void => {
    const image = pendingImagesValueRef.current.find(
      (entry) => entry.localId === localId,
    );
    if (image === undefined) return;
    const retried: MobilePendingImage = {
      ...image,
      status: 'uploading',
      progress: 0,
    };
    delete retried.error;
    updatePendingImage(localId, retried);
    void uploadPendingImage(retried, sessionId);
  };

  const previews = useMemo(() => new Map<string, ReturnType<typeof loadImagePreview>>(),
    [sessionId, draftScopeValue]);
  useEffect(() => () => {
    for (const preview of previews.values()) {
      void preview.then((file) => file?.delete()).catch(() => undefined);
    }
    previews.clear();
  }, [previews]);

  const loadAttachment = useCallback(
    async (attachmentId: string, mimeType: string): Promise<string | undefined> => {
      const relay = relayRef.current;
      if (relay === null) return undefined;
      let preview = previews.get(attachmentId);
      if (!preview) {
        preview = loadImagePreview(relay, sessionId, attachmentId, mimeType,
          () => mountedRef.current && relayRef.current === relay && draftSessionRef.current === sessionId);
        previews.set(attachmentId, preview);
      }
      const file = await preview;
      if (!file) previews.delete(attachmentId);
      return file?.uri;
    },
    [relayRef, sessionId, previews],
  );

  useEffect(() => {
    const store = draftStoreRef.current;
    const generation = ++draftLoadGenerationRef.current;
    draftLoadedRef.current = store === undefined;
    setDraftReady(store === undefined);
    draftTextTouchedRef.current = false;
    draftImagesTouchedRef.current = false;
    inputValueRef.current = '';
    draftRef.current = emptySessionDraft();
    pendingImagesValueRef.current = [];
    setInput('');
    setPendingImages([]);
    if (store === undefined) return;
    void (async () => {
      let loaded = emptySessionDraft();
      try {
        loaded = sanitizeSessionDraft(await store.load(draftScopeValue, sessionId));
      } catch {
        loaded = emptySessionDraft();
      }
      const exists = await Promise.all(
        loaded.images.map((image) =>
          store.imageExists(image.blobRef).catch(() => false),
        ),
      );
      if (generation !== draftLoadGenerationRef.current) return;
      const available = loaded.images.filter((_, index) => exists[index]);
      const missing = available.length !== loaded.images.length;
      const text = draftTextTouchedRef.current
        ? inputValueRef.current
        : loaded.text;
      const images = draftImagesTouchedRef.current
        ? [
            ...available,
            ...draftRef.current.images.filter(
              (image) => !available.some((old) => old.id === image.id),
            ),
          ]
        : available;
      const merged = sanitizeSessionDraft({ text, images });
      draftRef.current = merged;
      draftLoadedRef.current = true;
      setDraftReady(true);
      if (!draftTextTouchedRef.current) {
        inputValueRef.current = text;
        setInput(text);
      }
      if (draftImagesTouchedRef.current) {
        const current = pendingImagesValueRef.current;
        const restored = available
          .filter((image) => !current.some((entry) => entry.localId === image.id))
          .map(pendingDraftImage);
        if (restored.length > 0) {
          const next = [...restored, ...current];
          pendingImagesValueRef.current = next;
          setPendingImages(next);
          for (const image of restored) {
            void uploadPendingImage(image, sessionId);
          }
        }
      } else if (images.length > 0) {
        const restored = images.map(pendingDraftImage);
        pendingImagesValueRef.current = restored;
        setPendingImages(restored);
        for (const image of restored) {
          void uploadPendingImage(image, sessionId);
        }
      }
      if (hasSessionDraftContent(merged)) {
        await store.save(draftScopeValue, sessionId, merged).catch(() => undefined);
      } else if (missing) {
        await store
          .save(draftScopeValue, sessionId, emptySessionDraft())
          .catch(() => undefined);
      }
    })();
  }, [draftScopeValue, sessionId, draftStore]);

  const steeringSupported =
    agents.find((agent) => agent.id === agentId)?.steering === true;
  const canSteer = steeringSupported && view.activeTurnId !== null;

  const beginSubmission = (): {
    snapshot: SessionDraft;
    key: string;
    sessionId: string;
    scope: string;
  } => {
    const snapshot = cloneSessionDraft(draftRef.current);
    const target = {
      snapshot,
      key: draftKeyRef.current,
      sessionId,
      scope: draftScopeValue,
    };
    inputValueRef.current = '';
    draftRef.current = emptySessionDraft();
    pendingImagesValueRef.current = [];
    setInput('');
    setPendingImages([]);
    setCommandMenuClosed(true);
    const store = draftStoreRef.current;
    if (store !== undefined) {
      void store.save(draftScopeValue, sessionId, emptySessionDraft()).catch(() => undefined);
    }
    return target;
  };

  const finishSubmissionSuccess = (
    submission: ReturnType<typeof beginSubmission>,
  ): void => {
    const activeImages = new Set(
      draftRef.current.images.map((image) => image.blobRef),
    );
    const stale = submission.snapshot.images
      .map((image) => image.blobRef)
      .filter((ref) => !activeImages.has(ref));
    const store = draftStoreRef.current;
    if (stale.length > 0) {
      setAttachmentUrls((previous) => Object.fromEntries(
        Object.entries(previous).filter(([, uri]) => !stale.includes(uri)),
      ));
      if (store !== undefined) void store.deleteImages(stale).catch(() => undefined);
      else void discardIncomingFiles(stale.map((uri) => ({ uri })));
    }
  };

  const finishSubmissionFailure = async (
    submission: ReturnType<typeof beginSubmission>,
  ): Promise<void> => {
    const store = draftStoreRef.current;
    const active = draftKeyRef.current === submission.key;
    if (!active) {
      const current =
        store === undefined
          ? emptySessionDraft()
          : await store.load(submission.scope, submission.sessionId);
      const merged = restoreFailedSubmission(current, submission.snapshot);
      const restoreImages =
        current.images.length === 0 && submission.snapshot.images.length > 0;
      if (store !== undefined) {
        await store.save(submission.scope, submission.sessionId, merged).catch(
          () => undefined,
        );
        if (!restoreImages && submission.snapshot.images.length > 0) {
          await store
            .deleteImages(submission.snapshot.images.map((image) => image.blobRef))
            .catch(() => undefined);
        }
      }
      return;
    }
    const current = cloneSessionDraft(draftRef.current);
    const merged = restoreFailedSubmission(current, submission.snapshot);
    const imagesRestored =
      current.images.length === 0 && submission.snapshot.images.length > 0;
    draftRef.current = merged;
    inputValueRef.current = merged.text;
    setInput(merged.text);
    if (imagesRestored) {
      const restored = submission.snapshot.images.map(pendingDraftImage);
      pendingImagesValueRef.current = restored;
      setPendingImages(restored);
      for (const image of restored) {
        void uploadPendingImage(image, submission.sessionId);
      }
    }
    if (store !== undefined) {
      void store
        .save(draftScopeValue, sessionId, merged)
        .catch(() => undefined);
      if (!imagesRestored && submission.snapshot.images.length > 0) {
        void store
          .deleteImages(submission.snapshot.images.map((image) => image.blobRef))
          .catch(() => undefined);
      }
    }
  };

  const prepareSend = async (relay: RelayPort, action: 'start_turn' | 'steer_turn') => {
    const draft = draftRef.current;
    try {
      const guard = await authorize(relay, sessionId, action);
      if (!mountedRef.current || relayRef.current !== relay || draftRef.current !== draft ||
          draftSessionRef.current !== sessionId) return null;
      return guard;
    } catch (error) {
      if (mountedRef.current && !(error instanceof SharingCancelled)) setError(m.mobile.privacy.aiUnavailable);
      return null;
    }
  };

  const steer = async (text: string): Promise<void> => {
    const relay = relayRef.current;
    const turnId = view.activeTurnId;
    if (relay === null || turnId === null) return;
    const guard = await prepareSend(relay, 'steer_turn');
    if (guard === null) return;
    const clientMessageId = `mobile-msg-${Date.now()}-${Math.random()
      .toString(36)
      .slice(2, 8)}`;
    const submission = beginSubmission();
    setView((previous) =>
      appendOptimisticSteer(previous, turnId, clientMessageId, text),
    );
    scrollToLatest();
    try {
      await relay.request('steer_turn', {
        ...guard,
        sessionId,
        clientMessageId,
        input: text,
      });
      finishSubmissionSuccess(submission);
    } catch (caught) {
      setView((previous) =>
        removeLiveItem(previous, turnId, steeredUserLineUuid(clientMessageId)),
      );
      await finishSubmissionFailure(submission);
      const raw = caught instanceof Error ? caught.message : sk.sendFailed;
      const turnEnded =
        raw.includes('steering_not_delivered') ||
        raw.includes('turn_ending') ||
        raw.includes('no_active_turn');
      onSendFailure(caught, turnEnded ? m.chat.steeringTurnEnded : undefined);
    }
  };

  const queueStateRef = useRef({
    status: view.status,
    activeTurnId: view.activeTurnId,
    connection,
    modelBlockedReason,
  });
  queueStateRef.current = {
    status: view.status,
    activeTurnId: view.activeTurnId,
    connection,
    modelBlockedReason,
  };

  const enqueueCurrent = (
    text: string,
    readyImages: readonly MobilePendingImage[],
  ): void => {
    const prompt: SessionQueuedPrompt = {
      id: `mobile-queue-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      text,
      attachments: readyImages.flatMap((image) =>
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
      ),
    };
    const submission = beginSubmission();
    finishSubmissionSuccess(submission);
    setQueuedPromptError(null);
    applyQueue(appendQueuedPrompt(queuedPromptsRef.current, prompt));
  };

  const flushQueuedPrompt = async (): Promise<void> => {
    const head = queuedPromptsRef.current[0];
    const relay = relayRef.current;
    const state = queueStateRef.current;
    if (
      head === undefined ||
      relay === null ||
      flushInFlightRef.current ||
      state.status !== 'completed' ||
      state.activeTurnId !== null ||
      state.connection !== 'online' ||
      state.modelBlockedReason !== null
    ) {
      return;
    }
    flushInFlightRef.current = true;
    const targetSessionId = sessionId;
    const targetScope = draftScopeValue;
    const clientTurnId = `mobile-${Date.now()}`;
    const attachments = head.attachments.map((attachment) => ({ ...attachment }));
    let submissionStarted = false;
    try {
      const guard = await authorize(relay, targetSessionId, 'start_turn');
      if (
        !mountedRef.current ||
        relayRef.current !== relay ||
        sessionIdRef.current !== targetSessionId ||
        draftScopeRef.current !== targetScope
      ) {
        return;
      }
      const latest = queueStateRef.current;
      if (
        latest.status !== 'completed' ||
        latest.activeTurnId !== null ||
        latest.connection !== 'online' ||
        latest.modelBlockedReason !== null
      ) {
        return;
      }
      if (queuedPromptsRef.current[0]?.id !== head.id) return;
      applyQueue(
        queuedPromptsRef.current.filter((item) => item.id !== head.id),
        targetSessionId,
        targetScope,
      );
      awaitingQueuedTurnRef.current = true;
      setQueuedPromptError(null);
      setView((previous) =>
        appendUser(previous, head.text, clientTurnId, attachments),
      );
      scrollToLatest();
      submissionStarted = true;
      await relay.request('start_turn', {
        ...guard,
        sessionId: targetSessionId,
        clientTurnId,
        input: head.text,
        attachmentIds: attachments.map((attachment) => attachment.id),
      });
    } catch (caught) {
      if (!mountedRef.current) return;
      if (submissionStarted) {
        setView((previous) => removeOptimisticUser(previous, clientTurnId));
        awaitingQueuedTurnRef.current = false;
        restoreQueuedPrompt(head, targetSessionId, targetScope);
        if (sessionIdRef.current === targetSessionId) {
          setQueuedPromptError(m.chat.queue.failed);
        }
        onSendFailure(caught);
      } else if (!(caught instanceof SharingCancelled)) {
        if (sessionIdRef.current === targetSessionId) {
          setError(m.mobile.privacy.aiUnavailable);
          setQueuedPromptError(m.mobile.privacy.aiUnavailable);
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
    if (view.status === 'ended') {
      setQueuedPromptError(m.chat.queue.sessionEnded);
      return;
    }
    if (
      view.status !== 'completed' ||
      view.activeTurnId !== null ||
      connection !== 'online' ||
      modelBlockedReason !== null ||
      queuedPromptError !== null ||
      awaitingQueuedTurnRef.current ||
      flushInFlightRef.current
    ) {
      return;
    }
    void flushQueuedPromptRef.current();
  }, [
    queuedPrompts.length,
    view.status,
    view.activeTurnId,
    connection,
    modelBlockedReason,
    queuedPromptError,
    queueRetryNonce,
    m,
  ]);

  useEffect(() => {
    if (view.status !== 'completed' || view.activeTurnId !== null) {
      awaitingQueuedTurnRef.current = false;
    }
  }, [view.status, view.activeTurnId]);

  const removeQueued = (id: string): void => {
    const head = queuedPromptsRef.current[0];
    const next = removeQueuedPrompt(queuedPromptsRef.current, id);
    applyQueue(next);
    if (head?.id === id || next.length === 0) setQueuedPromptError(null);
  };

  const retryQueued = (): void => {
    if (view.status === 'ended') {
      setQueuedPromptError(m.chat.queue.sessionEnded);
      return;
    }
    setQueuedPromptError(null);
    setQueueRetryNonce((value) => value + 1);
  };

  const suggestionSendText =
    view.status === 'completed' &&
    commandDraft === null &&
    pendingImages.length === 0 &&
    queuedPrompts.length === 0
      ? (promptSuggestion ?? '').trim()
      : '';

  const send = async (): Promise<void> => {
    const relay = relayRef.current;
    if (relay === null) return;
    const readyImages = pendingImages.filter(
      (image) => image.status === 'ready' && image.attachmentId !== undefined,
    );
    const busy = view.status === 'running' || view.status === 'pending';
    if (pendingImages.some((image) => image.status !== 'ready')) return;
    const hasQueuedPrompt = queuedPromptsRef.current.length > 0;
    const suggestionText =
      !busy && input.trim().length === 0 && readyImages.length === 0 && !hasQueuedPrompt
        ? suggestionSendText
        : '';
    if (input.trim().length === 0 && readyImages.length === 0 && suggestionText.length === 0) {
      return;
    }
    let text = input.trim();
    if (suggestionText.length > 0) {
      text = suggestionText;
      applyInputValue(text);
      onUsePromptSuggestion?.();
    }
    if (busy && isCommandShapedText(text)) {
      setError(m.chat.slash.runningNotice);
      return;
    }
    if (view.status === 'ended') {
      setError(m.chat.slash.sessionEnded);
      return;
    }
    if (isCommandShapedText(text) && readyImages.length > 0) {
      setError(m.mobile.fileInbox.commandConflict);
      return;
    }
    if (busy) {
      if (pendingImages.length > 0 || hasQueuedPrompt) {
        Keyboard.dismiss();
        enqueueCurrent(text, readyImages);
        return;
      }
      if (!steeringSupported) {
        setError(m.chat.steeringUnsupported);
        return;
      }
      if (!canSteer) {
        setError(m.chat.turnRunningNotice);
        return;
      }
      Keyboard.dismiss();
      await steer(input);
      return;
    }
    if (modelBlockedReason !== null) {
      setError(modelBlockedReason);
      return;
    }
    if (hasQueuedPrompt) {
      Keyboard.dismiss();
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
    Keyboard.dismiss();
    const guard = await prepareSend(relay, 'start_turn');
    if (guard === null) return;
    const submission = beginSubmission();
    const clientTurnId = `mobile-${Date.now()}`;
    // Sending always brings the conversation to the latest message.
    setView((previous) => appendUser(previous, text, clientTurnId, attachments));
    scrollToLatest();
    try {
      await relay.request('start_turn', {
        ...guard,
        sessionId,
        clientTurnId,
        input: text,
        attachmentIds: attachments.map((attachment) => attachment.id),
      });
      finishSubmissionSuccess(submission);
    } catch (caught) {
      setView((previous) => removeOptimisticUser(previous, clientTurnId));
      await finishSubmissionFailure(submission);
      onSendFailure(caught);
    }
  };

  const interrupt = async (): Promise<void> => {
    await relayRef.current?.request('interrupt_turn', { sessionId }).catch(() => undefined);
  };

  const busy = view.status === 'running' || view.status === 'pending';
  const hasQueuedPrompt = queuedPrompts.length > 0;
  const readyPendingImages = pendingImages.filter(
    (image) => image.status === 'ready' && image.attachmentId !== undefined,
  );
  const attachmentsBusy = pendingImages.some(
    (image) => image.status !== 'ready',
  );
  const canQueueAttachments = readyPendingImages.length > 0 && !attachmentsBusy;
  const queueSend =
    busy &&
    (canQueueAttachments ||
      (hasQueuedPrompt && input.trim().length > 0));
  const steerable = busy && !queueSend && canSteer && input.trim().length > 0;
  const interruptible = busy && !steerable && !queueSend;
  const attachmentHint = useMemo(() => {
    if (!pendingImages.some(canPreviewImage)) return null;
    const agentVision = agents.find((agent) => agent.id === agentId)?.vision ?? true;
    const modelVision =
      model === null
        ? true
        : (models.find(
            (item) =>
              mobileModelKey(item.model) === mobileModelKey(model),
          )?.vision ?? true);
    return agentVision && modelVision ? null : m.chat.attachments.nonVisionHint;
  }, [agentId, agents, m, model, models, pendingImages]);
  const sendDisabled =
    view.status === 'ended' ||
    (input.trim().length === 0 &&
      readyPendingImages.length === 0 &&
      suggestionSendText.length === 0) ||
    modelBlockedReason !== null ||
    attachmentsBusy;
  const sendControlDisabled = queueSend ? attachmentsBusy : busy ? false : sendDisabled;

  const insertFilePath = (path: string): void => {
    const current = inputValueRef.current;
    const separator = current && !/\s$/.test(current) ? ' ' : '';
    draftTextTouchedRef.current = true;
    applyInputValue(current + separator + formatComposerFilePath(path));
    // Absolute POSIX paths start with a slash but aren't slash command drafts.
    setCommandMenuClosed(true);
  };

  const changeInput = (value: string): void => {
    draftTextTouchedRef.current = true;
    applyInputValue(value);
    setCommandMenuClosed(false);
  };

  return {
    input,
    changeInput,
    insertFilePath: draftReady ? insertFilePath : undefined,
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
    removeQueuedPrompt: removeQueued,
    retryQueuedPrompt: retryQueued,
  };
}
