import { useCallback } from 'react';
import * as ImageManipulator from 'expo-image-manipulator';
import {
  WORKSPACE_IMAGE_MAX_BYTES,
  workspaceImageMimeType,
} from '@agentgo/core/files';
import type { MobileWorkspaceFileContent } from '@agentgo/core/mobile';
import type { PreviewCacheEntry } from '../../platform/preview-cache.js';
import { createTransferId } from './transfer-progress.js';
import {
  CHAT_THUMBNAILABLE_MIME_TYPES,
  CHAT_THUMBNAIL_MIN_BYTES,
  CHAT_THUMBNAIL_WIDTH,
  baseName,
  fileScope,
  imageScope,
  type ChatImageSource,
} from './workspace-types.js';
import type { WorkspaceStore } from './use-workspace-store.js';

export function useWorkspaceImages(store: WorkspaceStore) {
  const {
    computerId,
    relayRef,
    connectionRef,
    generationRef,
    sessionRef,
    previewCache,
    transfer,
    filesByPathRef,
    imageEntriesRef,
    imageInflightRef,
    chatImageSourcesRef,
    chatImageInflightRef,
    transferPendingRef,
  } = store;

  const ensureImageCached = useCallback(
    async (path: string): Promise<PreviewCacheEntry | null> => {
      if (workspaceImageMimeType(path) === null) return null;
      const relay = relayRef.current;
      const cache = previewCache;
      const port = transfer;
      if (relay === null || connectionRef.current !== 'online') return null;
      if (cache === undefined || port === null || port === undefined) return null;
      const generation = generationRef.current;
      const known = filesByPathRef.current.get(path);
      if (known === undefined) {
        const cachedEntry = imageEntriesRef.current.get(path);
        if (cachedEntry !== undefined) return cachedEntry;
      }
      const inflight = imageInflightRef.current.get(path);
      if (inflight !== undefined) return inflight;

      const promise = (async (): Promise<PreviewCacheEntry | null> => {
        let transferId: string | null = null;
        try {
          if (known !== undefined) {
            const hit = await cache.lookup(
              fileScope(computerId, sessionRef.current, path, known),
            );
            if (generation !== generationRef.current) return null;
            if (hit !== null) {
              imageEntriesRef.current.set(path, hit);
              return hit;
            }
          }
          const result = (await relay.request('read_workspace_file', {
            sessionId: sessionRef.current,
            path,
          })) as MobileWorkspaceFileContent;
          if (generation !== generationRef.current) return null;
          if (result.error !== undefined && result.error.length > 0) return null;
          const sha256 = result.sha256 ?? '';
          const size = result.size ?? 0;
          if (
            result.transfer !== true ||
            sha256.length === 0 ||
            size <= 0 ||
            size > WORKSPACE_IMAGE_MAX_BYTES
          ) {
            return null;
          }
          const scope = imageScope(computerId, sessionRef.current, path, size, sha256);
          const cached = await cache.lookup(scope);
          if (generation !== generationRef.current) return null;
          if (cached !== null) {
            imageEntriesRef.current.set(path, cached);
            return cached;
          }
          transferId = createTransferId();
          transferPendingRef.current.set(transferId, {
            sessionId: sessionRef.current,
            kind: 'file',
            path,
            generation,
          });
          const staged = await port.stage(
            relay,
            sessionRef.current,
            'file',
            path,
            transferId,
          );
          if (generation !== generationRef.current) return null;
          if (staged.error !== undefined && staged.error.length > 0) return null;
          if (staged.size <= 0 || staged.size > WORKSPACE_IMAGE_MAX_BYTES) {
            return null;
          }
          const stagedScope = imageScope(
            computerId,
            sessionRef.current,
            path,
            staged.size,
            staged.sha256,
          );
          const entry = await port.download(
            staged,
            cache,
            stagedScope,
            baseName(path),
          );
          if (generation !== generationRef.current) return null;
          imageEntriesRef.current.set(path, entry);
          return entry;
        } catch {
          return null;
        } finally {
          if (transferId !== null) transferPendingRef.current.delete(transferId);
          imageInflightRef.current.delete(path);
        }
      })();
      imageInflightRef.current.set(path, promise);
      return promise;
    },
    [computerId, previewCache, transfer, relayRef],
  );

  const loadMarkdownImage = useCallback(
    async (path: string): Promise<string | null> => {
      const entry = await ensureImageCached(path);
      return entry === null ? null : entry.fileUri;
    },
    [ensureImageCached],
  );

  const loadChatImage = useCallback(
    async (path: string): Promise<ChatImageSource | null> => {
      const cachedSource = chatImageSourcesRef.current.get(path);
      if (cachedSource !== undefined) return cachedSource;
      const inflight = chatImageInflightRef.current.get(path);
      if (inflight !== undefined) return inflight;

      const promise = (async (): Promise<ChatImageSource | null> => {
        try {
          const entry = await ensureImageCached(path);
          if (entry === null) return null;
          const originalUri = entry.fileUri;
          const generation = generationRef.current;
          const small =
            entry.size <= CHAT_THUMBNAIL_MIN_BYTES ||
            !CHAT_THUMBNAILABLE_MIME_TYPES.has(entry.mimeType);
          const cache = previewCache;
          const lookup = cache?.lookupThumbnail;
          const store = cache?.storeThumbnail;
          if (
            small ||
            cache === undefined ||
            typeof lookup !== 'function' ||
            typeof store !== 'function'
          ) {
            const source: ChatImageSource = { uri: originalUri, originalUri };
            chatImageSourcesRef.current.set(path, source);
            return source;
          }
          const existing = await lookup.call(cache, entry.sha256);
          if (generation !== generationRef.current) return null;
          if (existing !== null) {
            const source: ChatImageSource = {
              uri: existing.fileUri,
              originalUri,
              width: existing.width,
              height: existing.height,
            };
            chatImageSourcesRef.current.set(path, source);
            return source;
          }
          const manipulated = await ImageManipulator.manipulateAsync(
            originalUri,
            [{ resize: { width: CHAT_THUMBNAIL_WIDTH } }],
            { compress: 0.7, format: ImageManipulator.SaveFormat.JPEG },
          );
          if (generation !== generationRef.current) return null;
          const stored =
            manipulated.width > 0 && manipulated.height > 0
              ? await store.call(cache, entry.sha256, manipulated.uri, {
                  width: manipulated.width,
                  height: manipulated.height,
                })
              : null;
          if (generation !== generationRef.current) return null;
          const source: ChatImageSource =
            stored === null
              ? { uri: originalUri, originalUri }
              : {
                  uri: stored.fileUri,
                  originalUri,
                  width: stored.width,
                  height: stored.height,
                };
          chatImageSourcesRef.current.set(path, source);
          return source;
        } catch {
          return null;
        } finally {
          chatImageInflightRef.current.delete(path);
        }
      })();
      chatImageInflightRef.current.set(path, promise);
      return promise;
    },
    [ensureImageCached, previewCache],
  );

  return {
    loadMarkdownImage,
    loadChatImage,
  };
}
