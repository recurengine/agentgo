import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent as ReactChangeEvent,
  type ClipboardEvent as ReactClipboardEvent,
  type Dispatch,
  type DragEvent as ReactDragEvent,
  type MutableRefObject,
  type SetStateAction,
} from 'react';
import type { DaemonClient } from '@agentgo/client/daemon';
import { sessionDraftKey } from '@agentgo/core/session-draft';
import type { Messages } from '@agentgo/i18n';
import type { AgentInfo, ModelAvailability } from '@agentgo/proto/daemon';
import {
  imageChunks,
  MAX_IMAGE_BYTES,
  MAX_PENDING_IMAGES,
  compressImageFile,
  normalizeImageMime,
  randomAttachmentId,
  sha256Hex,
  type PendingImage,
} from '../lib/image-attachments.js';
import { WORKSPACE_PATH_DRAG } from '../lib/dropped-paths.js';
import { sameModelRef, type ModelRefValue } from '../lib/model-picker.js';
import type {
  DesktopDraftImageRecord,
  DesktopSessionDraftStore,
} from '../lib/session-draft-store.js';

function revokeObjectUrl(url: string): void {
  if (typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(url);
}

export interface UseComposerAttachmentsOptions {
  client: DaemonClient | null;
  selected: string | null;
  agents: AgentInfo[];
  agentId: string;
  models: ModelAvailability[];
  model: ModelRefValue | null;
  t: Messages;
  notice(message: string): void;
  draftStore?: DesktopSessionDraftStore | undefined;
  draftScope?: string | undefined;
}

export interface ComposerAttachmentsController {
  pendingImages: PendingImage[];
  setPendingImages: Dispatch<SetStateAction<PendingImage[]>>;
  attachmentUrls: Record<string, string>;
  composerDragActive: boolean;
  fileInputRef: MutableRefObject<HTMLInputElement | null>;
  attachmentFallbackHint: string | null;
  readyPendingImages: PendingImage[];
  attachmentsBusy: boolean;
  attachmentNotice(message: string): void;
  addImages(files: readonly File[]): void;
  removePendingImage(localId: string): void;
  retryPendingImage(localId: string): void;
  handleComposerPaste(event: ReactClipboardEvent<HTMLTextAreaElement>): void;
  handleComposerDragOver(event: ReactDragEvent<HTMLDivElement>): void;
  handleComposerDragLeave(event: ReactDragEvent<HTMLDivElement>): void;
  handleImageFileInput(event: ReactChangeEvent<HTMLInputElement>): void;
  setComposerDragActive(active: boolean): void;
}

function restoredPendingImage(record: DesktopDraftImageRecord): PendingImage {
  const file = new File([record.data], record.name, { type: record.mimeType });
  return {
    localId: record.id,
    clientTurnId: `desktop-upload-${Date.now()}-${record.id}`,
    clientAttachmentId: record.id,
    file,
    name: record.name,
    mimeType: record.mimeType,
    size: record.size,
    sha256: record.sha256,
    previewUrl: URL.createObjectURL(file),
    status: 'uploading',
    progress: 0,
  };
}

function imageRecord(image: PendingImage): DesktopDraftImageRecord {
  return {
    id: image.localId,
    name: image.name,
    mimeType: image.mimeType,
    size: image.size,
    sha256: image.sha256,
    data: image.file,
  };
}

/** Owns pending image attachments, uploads, paste/drop intake and preview URLs. */
export function useComposerAttachments({
  client,
  selected,
  agents,
  agentId,
  models,
  model,
  t,
  notice,
  draftStore,
  draftScope = 'desktop',
}: UseComposerAttachmentsOptions): ComposerAttachmentsController {
  const [pendingImages, setPendingImages] = useState<PendingImage[]>([]);
  const [attachmentUrls, setAttachmentUrls] = useState<Record<string, string>>({});
  const [composerDragActive, setComposerDragActive] = useState(false);
  const draftDirtyRef = useRef(false);
  const draftLoadedKeyRef = useRef<string | null>(null);
  const savedImagesSignatureRef = useRef<string | null>(null);
  const pendingImagesRef = useRef<PendingImage[]>([]);
  const attachmentUrlsRef = useRef<Map<string, string>>(new Map());
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const selectedRef = useRef<string | null>(null);

  useEffect(() => {
    pendingImagesRef.current = pendingImages;
  }, [pendingImages]);
  selectedRef.current = selected;
  const draftKey =
    selected === null ? null : sessionDraftKey(draftScope, selected);

  const readyPendingImages = pendingImages.filter(
    (image) => image.status === 'ready' && image.attachmentId !== undefined,
  );
  const attachmentsBusy = pendingImages.some((image) => image.status !== 'ready');

  const attachmentFallbackHint = useMemo(() => {
    if (pendingImages.length === 0) return null;
    const agentVision = agents.find((agent) => agent.id === agentId)?.vision ?? true;
    const modelVision =
      model === null
        ? true
        : (models.find((item) => sameModelRef(item.model, model))?.vision ?? true);
    return agentVision && modelVision ? null : t.chat.attachments.nonVisionHint;
  }, [agentId, agents, model, models, pendingImages.length, t]);

  const updatePendingImage = (localId: string, patch: Partial<PendingImage>): void => {
    setPendingImages((previous) =>
      previous.map((image) =>
        image.localId === localId ? { ...image, ...patch } : image,
      ),
    );
  };

  const uploadPendingImage = async (
    image: PendingImage,
    sessionId: string,
  ): Promise<void> => {
    if (client === null) return;
    try {
      const file = await compressImageFile(image.file);
      if (file !== image.file) {
        updatePendingImage(image.localId, {
          file,
          name: file.name,
          mimeType: file.type === '' ? 'image/jpeg' : file.type,
          size: file.size,
        });
      }
      if (file.size > MAX_IMAGE_BYTES) {
        throw new Error(t.chat.attachments.tooLarge);
      }
      const digest = await sha256Hex(file);
      updatePendingImage(image.localId, { sha256: digest });
      const begun = await client.beginAttachment({
        sessionId,
        clientTurnId: image.clientTurnId,
        clientAttachmentId: image.clientAttachmentId,
        name: file.name,
        mimeType: file.type === '' ? 'image/jpeg' : file.type,
        size: BigInt(file.size),
        sha256: digest,
      });
      let offset = 0;
      try {
        for await (const data of imageChunks(file)) {
          if (selectedRef.current !== sessionId) break;
          const reply = await client.appendAttachment({
            uploadId: begun.uploadId,
            offset: BigInt(offset),
            data,
          });
          if (Number(reply.accepted) !== offset + data.byteLength) {
            throw new Error(t.chat.attachments.uploadFailed);
          }
          offset = Number(reply.accepted);
          updatePendingImage(image.localId, {
            progress: Math.min(99, Math.round((offset / file.size) * 100)),
          });
        }
      } catch (error) {
        await client.abortAttachment({ uploadId: begun.uploadId }).catch(() => undefined);
        throw error;
      }
      if (selectedRef.current !== sessionId) {
        await client.abortAttachment({ uploadId: begun.uploadId }).catch(() => undefined);
        return;
      }
      const committed = await client.commitAttachment({ uploadId: begun.uploadId });
      const attachment = committed.attachment;
      if (attachment === undefined) throw new Error(t.chat.attachments.uploadFailed);
      attachmentUrlsRef.current.set(attachment.id, image.previewUrl);
      setAttachmentUrls(Object.fromEntries(attachmentUrlsRef.current));
      updatePendingImage(image.localId, {
        status: 'ready',
        progress: 100,
        attachmentId: attachment.id,
        sha256: attachment.sha256,
      });
    } catch (error) {
      if (selectedRef.current !== sessionId) return;
      updatePendingImage(image.localId, {
        status: 'error',
        error: error instanceof Error ? error.message : t.chat.attachments.uploadFailed,
      });
    }
  };

  useEffect(() => {
    let cancelled = false;
    draftLoadedKeyRef.current = null;
    draftDirtyRef.current = false;
    savedImagesSignatureRef.current = null;
    for (const url of attachmentUrlsRef.current.values()) revokeObjectUrl(url);
    attachmentUrlsRef.current.clear();
    setAttachmentUrls({});
    for (const image of pendingImagesRef.current) revokeObjectUrl(image.previewUrl);
    pendingImagesRef.current = [];
    setPendingImages([]);
    if (draftStore === undefined || draftKey === null) {
      draftLoadedKeyRef.current = draftKey;
      return;
    }
    void draftStore
      .loadImages(draftKey)
      .then((records) => {
        if (cancelled) return;
        const restored = records.map(restoredPendingImage);
        const current = draftDirtyRef.current ? pendingImagesRef.current : [];
        const currentIds = new Set(current.map((image) => image.localId));
        const fresh = restored.filter((image) => !currentIds.has(image.localId));
        const merged = [...fresh, ...current];
        pendingImagesRef.current = merged;
        setPendingImages(merged);
        draftLoadedKeyRef.current = draftKey;
        const sessionId = selected;
        if (sessionId !== null) {
          for (const image of fresh) void uploadPendingImage(image, sessionId);
        }
      })
      .catch(() => {
        if (!cancelled) draftLoadedKeyRef.current = draftKey;
      });
    return () => {
      cancelled = true;
      for (const image of pendingImagesRef.current) revokeObjectUrl(image.previewUrl);
    };
    // uploadPendingImage closes over the current client and messages.
  }, [draftKey, draftStore]);

  const imagesSignature = pendingImages
    .map((image) => `${image.localId}:${image.name}:${image.mimeType}:${image.size}:${image.sha256}`)
    .join('|');

  useEffect(() => {
    if (
      draftStore === undefined ||
      draftKey === null ||
      draftLoadedKeyRef.current !== draftKey ||
      savedImagesSignatureRef.current === imagesSignature
    ) {
      return;
    }
    savedImagesSignatureRef.current = imagesSignature;
    void draftStore
      .saveImages(draftKey, pendingImages.map(imageRecord))
      .catch(() => undefined);
  }, [draftKey, draftStore, imagesSignature, pendingImages]);

  const addImages = (files: readonly File[]): void => {
    if (client === null || selected === null) return;
    const room = MAX_PENDING_IMAGES - pendingImages.length;
    if (room <= 0) {
      notice(t.chat.attachments.limit);
      return;
    }
    const accepted: PendingImage[] = [];
    let error: string | null = null;
    for (const file of files) {
      if (accepted.length >= room) {
        error = t.chat.attachments.limit;
        break;
      }
      const mimeType = normalizeImageMime(file.type);
      if (mimeType === undefined) {
        error = t.chat.attachments.unsupported;
        continue;
      }
      if (file.size > MAX_IMAGE_BYTES) {
        error = t.chat.attachments.tooLarge;
        continue;
      }
      accepted.push({
        localId: randomAttachmentId(),
        clientTurnId: `desktop-upload-${Date.now()}-${accepted.length}`,
        clientAttachmentId: randomAttachmentId(),
        file,
        name: file.name.length > 0 ? file.name : 'image.png',
        mimeType,
        size: file.size,
        sha256: '',
        previewUrl: URL.createObjectURL(file),
        status: 'uploading',
        progress: 0,
      });
    }
    if (error !== null) notice(error);
    if (accepted.length === 0) return;
    draftDirtyRef.current = true;
    setPendingImages((previous) => [...previous, ...accepted]);
    const sessionId = selected;
    for (const image of accepted) void uploadPendingImage(image, sessionId);
  };

  const removePendingImage = (localId: string): void => {
    const image = pendingImages.find((entry) => entry.localId === localId);
    if (image === undefined) return;
    revokeObjectUrl(image.previewUrl);
    if (image.attachmentId !== undefined) {
      attachmentUrlsRef.current.delete(image.attachmentId);
      setAttachmentUrls(Object.fromEntries(attachmentUrlsRef.current));
    }
    draftDirtyRef.current = true;
    setPendingImages((previous) =>
      previous.filter((entry) => entry.localId !== localId),
    );
  };

  const retryPendingImage = (localId: string): void => {
    const image = pendingImages.find((entry) => entry.localId === localId);
    if (image === undefined || selected === null) return;
    const retried: PendingImage = { ...image, status: 'uploading', progress: 0 };
    delete retried.error;
    updatePendingImage(localId, retried);
    void uploadPendingImage(retried, selected);
  };

  const handleComposerPaste = (
    event: ReactClipboardEvent<HTMLTextAreaElement>,
  ): void => {
    const files = [...event.clipboardData.items]
      .filter((item) => item.kind === 'file')
      .map((item) => item.getAsFile())
      .filter(
        (file): file is File =>
          file !== null && normalizeImageMime(file.type) !== undefined,
      );
    if (files.length === 0) return;
    event.preventDefault();
    addImages(files);
  };

  const handleComposerDragOver = (event: ReactDragEvent<HTMLDivElement>): void => {
    const { types } = event.dataTransfer;
    if (!types.includes('Files') && !types.includes(WORKSPACE_PATH_DRAG)) return;
    event.preventDefault();
    setComposerDragActive(true);
  };

  const handleComposerDragLeave = (event: ReactDragEvent<HTMLDivElement>): void => {
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
    setComposerDragActive(false);
  };

  const handleImageFileInput = (event: ReactChangeEvent<HTMLInputElement>): void => {
    const files = [...(event.target.files ?? [])];
    event.target.value = '';
    if (files.length > 0) addImages(files);
  };

  return {
    pendingImages,
    setPendingImages,
    attachmentUrls,
    composerDragActive,
    fileInputRef,
    attachmentFallbackHint,
    readyPendingImages,
    attachmentsBusy,
    attachmentNotice: notice,
    addImages,
    removePendingImage,
    retryPendingImage,
    handleComposerPaste,
    handleComposerDragOver,
    handleComposerDragLeave,
    handleImageFileInput,
    setComposerDragActive,
  };
}
