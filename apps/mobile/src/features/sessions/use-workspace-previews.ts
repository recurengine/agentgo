import { useCallback } from 'react';
import {
  WORKSPACE_INLINE_PREVIEW_BYTES,
  WORKSPACE_TRANSFER_PROGRESS_EVENT,
  type MobileChangeDiff,
  type MobileLiveEvent,
  type MobileWorkspaceFileContent,
} from '@agentgo/core/mobile';
import { fileRevisionKey } from '@agentgo/core/files';
import type { PreviewCacheEntry } from '../../platform/preview-cache.js';
import { isInAppMediaName, mimeTypeForName } from '../../platform/preview-cache.js';
import { createTransferId } from './transfer-progress.js';
import {
  DIFF_RETRY_MS,
  baseName,
  diffScope,
  fileScope,
  inlineSha256,
  type CachedKind,
  type CachedSnapshot,
  type WorkspaceContentState,
  type WorkspaceDiffState,
} from './workspace-types.js';
import type { WorkspaceStore } from './use-workspace-store.js';

export function useWorkspacePreviews(store: WorkspaceStore) {
  const {
    relayRef,
    connectionRef,
    generationRef,
    sessionRef,
    previewCache,
    transfer,
    computerId,
    filesCopy,
    writeDiffState,
    writeContentState,
    fetchChangesRef,
    fetchDiffRef,
    fetchContentRef,
    ensureFileCachedRef,
    ensureDiffCachedRef,
    diffInflightRef,
    contentInflightRef,
    diffStatesRef,
    contentStatesRef,
    filesByPathRef,
    changesRef,
    changesRevisionRef,
    expandedChangesRef,
    expandedFilesRef,
    diffRetryRef,
    transferPendingRef,
  } = store;

  const fetchDiff = useCallback(
    async (path: string): Promise<void> => {
      const relay = relayRef.current;
      if (relay === null || connectionRef.current !== 'online') return;
      if (diffInflightRef.current.has(path)) return;
      diffInflightRef.current.add(path);
      const generation = generationRef.current;
      const revisionAtRequest = changesRevisionRef.current;

      if (previewCache !== undefined && computerId.length > 0) {
        const cached = await previewCache.lookup(
          diffScope(computerId, sessionRef.current, path, revisionAtRequest),
        );
        if (generation !== generationRef.current) {
          diffInflightRef.current.delete(path);
          return;
        }
        if (cached !== null) {
          const read = cached.binary
            ? { text: '', truncated: false }
            : await previewCache.readText(cached, WORKSPACE_INLINE_PREVIEW_BYTES);
          if (generation === generationRef.current) {
            writeDiffState(path, {
              status: 'ready',
              diff: read.text,
              binary: cached.binary,
              truncated: read.truncated,
              error: null,
              revision: revisionAtRequest,
              sha256: cached.sha256,
              transfer: false,
              cached: true,
              cacheEntry: cached,
              transferLoading: false,
              transferError: null,
              size: cached.size,
            });
          }
          diffInflightRef.current.delete(path);
          return;
        }
      }

      writeDiffState(path, {
        status: 'loading',
        diff: '',
        binary: false,
        truncated: false,
        error: null,
        revision: revisionAtRequest,
        sha256: '',
        transfer: false,
        cached: false,
        transferLoading: false,
        transferError: null,
      });
      try {
        const result = (await relay.request('get_change_diff', {
          sessionId: sessionRef.current,
          path,
        })) as MobileChangeDiff;
        if (generation !== generationRef.current) return;
        const resultRevision =
          typeof result.revision === 'string' ? result.revision : '';
        if (result.error !== undefined && result.error.length > 0) {
          writeDiffState(path, {
            status: 'error',
            diff: '',
            binary: false,
            truncated: false,
            error: result.error,
            revision: resultRevision,
            sha256: '',
            transfer: false,
            cached: false,
            transferLoading: false,
            transferError: null,
          });
          return;
        }
        if (
          resultRevision.length > 0 &&
          resultRevision !== changesRevisionRef.current
        ) {
          void fetchChangesRef.current();
          const retries = diffRetryRef.current.get(path) ?? 0;
          if (retries < 1) {
            diffRetryRef.current.set(path, retries + 1);
            setTimeout(() => {
              if (
                generation === generationRef.current &&
                expandedChangesRef.current.has(path)
              ) {
                void fetchDiffRef.current(path);
              }
            }, DIFF_RETRY_MS);
            return;
          }
          writeDiffState(path, {
            status: 'error',
            diff: '',
            binary: false,
            truncated: false,
            error: filesCopy.workspaceChanged,
            revision: resultRevision,
            sha256: '',
            transfer: false,
            cached: false,
            transferLoading: false,
            transferError: null,
          });
          return;
        }
        diffRetryRef.current.delete(path);
        const sha256 = result.sha256 ?? '';
        const binary = result.binary === true;
        const canTransfer = result.transfer === true && (binary || sha256.length > 0);
        const state: WorkspaceDiffState = {
          status: 'ready',
          diff: result.diff ?? '',
          binary,
          truncated: result.truncated === true,
          error: null,
          revision: resultRevision,
          sha256,
          transfer: canTransfer,
          cached: false,
          transferLoading: false,
          transferError: null,
          size: result.size,
          transferMaxBytes: result.transferMaxBytes,
        };
        writeDiffState(path, state);
        if (!state.binary) {
          if (state.transfer) {
            void ensureDiffCachedRef.current(path);
          } else if (!state.truncated && previewCache !== undefined) {
            const sha = inlineSha256(state.diff);
            void previewCache
              .storeText(
                diffScope(computerId, sessionRef.current, path, resultRevision),
                state.diff,
                {
                  binary: false,
                  originalName: `${baseName(path)}.diff`,
                  mimeType: 'text/plain',
                  sha256: sha,
                },
              )
              .then((entry) => {
                if (generation !== generationRef.current) return;
                const current = diffStatesRef.current.get(path);
                if (current === undefined || current.revision !== resultRevision) return;
                writeDiffState(path, {
                  ...current,
                  cached: true,
                  cacheEntry: entry,
                  sha256: entry.sha256,
                });
              })
              .catch(() => undefined);
          }
        } else if (
          state.transfer &&
          isInAppMediaName(path) &&
          changesRef.current.find((entry) => entry.path === path)?.status !== 'D'
        ) {
          void ensureDiffCachedRef.current(path);
        }
      } catch (error) {
        if (generation === generationRef.current) {
          writeDiffState(path, {
            status: 'error',
            diff: '',
            binary: false,
            truncated: false,
            error: error instanceof Error ? error.message : filesCopy.loadDiffFailed,
            revision: revisionAtRequest,
            sha256: '',
            transfer: false,
            cached: false,
            transferLoading: false,
            transferError: null,
          });
        }
      } finally {
        diffInflightRef.current.delete(path);
      }
    },
    [computerId, previewCache, relayRef, writeDiffState],
  );
  fetchDiffRef.current = fetchDiff;

  const fetchContent = useCallback(
    async (path: string): Promise<void> => {
      const relay = relayRef.current;
      if (relay === null || connectionRef.current !== 'online') return;
      if (contentInflightRef.current.has(path)) return;
      contentInflightRef.current.add(path);
      const generation = generationRef.current;
      const entry = filesByPathRef.current.get(path);
      const key = fileRevisionKey(entry);

      // Links from chat can lack metadata. Revalidate before exporting an
      // output that the agent may have regenerated with the same name.
      if (previewCache !== undefined && computerId.length > 0 && entry?.updatedAt) {
        const cached = await previewCache.lookup(
          fileScope(computerId, sessionRef.current, path, entry),
        );
        if (generation !== generationRef.current) {
          contentInflightRef.current.delete(path);
          return;
        }
        if (cached !== null) {
          const read = cached.binary
            ? { text: '', truncated: false }
            : await previewCache.readText(cached, WORKSPACE_INLINE_PREVIEW_BYTES);
          if (generation === generationRef.current) {
            writeContentState(path, {
              status: 'ready',
              content: read.text,
              size: cached.size,
              binary: cached.binary,
              truncated: read.truncated,
              error: null,
              key,
              sha256: cached.sha256,
              transfer: false,
              cached: true,
              cacheEntry: cached,
              transferLoading: false,
              transferError: null,
            });
          }
          contentInflightRef.current.delete(path);
          return;
        }
      }

      writeContentState(path, {
        status: 'loading',
        content: '',
        size: entry?.size ?? 0,
        binary: false,
        truncated: false,
        error: null,
        key,
        sha256: '',
        transfer: false,
        cached: false,
        transferLoading: false,
        transferError: null,
      });
      try {
        const result = (await relay.request('read_workspace_file', {
          sessionId: sessionRef.current,
          path,
        })) as MobileWorkspaceFileContent;
        if (generation !== generationRef.current) return;
        if (result.error !== undefined && result.error.length > 0) {
          writeContentState(path, {
            status: 'error',
            content: '',
            size: result.size ?? 0,
            binary: false,
            truncated: false,
            error: result.error,
            key,
            sha256: '',
            transfer: false,
            cached: false,
            transferLoading: false,
            transferError: null,
          });
          return;
        }
        const sha256 = result.sha256 ?? '';
        const canTransfer = result.transfer === true && sha256.length > 0;
        const state: WorkspaceContentState = {
          status: 'ready',
          cachePending: !result.binary && !result.truncated && !canTransfer && previewCache !== undefined,
          content: result.content ?? '',
          size: result.size ?? 0,
          binary: result.binary === true,
          truncated: result.truncated === true,
          error: null,
          key,
          sha256,
          transfer: canTransfer,
          cached: false,
          transferLoading: false,
          transferError: null,
          transferMaxBytes: result.transferMaxBytes,
        };
        writeContentState(path, state);
        if (!state.binary) {
          if (state.transfer) {
            void ensureFileCachedRef.current(path);
          } else if (!state.truncated && previewCache !== undefined) {
            const sha = inlineSha256(state.content);
            const detectedMime = mimeTypeForName(path);
            void previewCache
              .storeText(
                fileScope(computerId, sessionRef.current, path, entry),
                state.content,
                {
                  binary: false,
                  originalName: baseName(path),
                  mimeType:
                    detectedMime === 'application/octet-stream'
                      ? 'text/plain'
                      : detectedMime,
                  sha256: sha,
                },
              )
              .then((cacheEntry) => {
                if (generation !== generationRef.current) return;
                const current = contentStatesRef.current.get(path);
                if (current === undefined || current.key !== key) return;
                writeContentState(path, {
                  ...current,
                  cachePending: false,
                  cached: true,
                  cacheEntry,
                  sha256: cacheEntry.sha256,
                });
              })
              .catch(() => {
                if (generation !== generationRef.current) return;
                const current = contentStatesRef.current.get(path);
                if (current === state) writeContentState(path, { ...current, cachePending: false });
              });
          }
        } else if (state.transfer && isInAppMediaName(path)) {
          void ensureFileCachedRef.current(path);
        }
      } catch (error) {
        if (generation === generationRef.current) {
          writeContentState(path, {
            status: 'error',
            content: '',
            size: entry?.size ?? 0,
            binary: false,
            truncated: false,
            error: error instanceof Error ? error.message : filesCopy.readFileFailed,
            key,
            sha256: '',
            transfer: false,
            cached: false,
            transferLoading: false,
            transferError: null,
          });
        }
      } finally {
        contentInflightRef.current.delete(path);
      }
    },
    [computerId, previewCache, relayRef, writeContentState],
  );
  fetchContentRef.current = fetchContent;

  const readCachedSnapshot = useCallback(
    (kind: CachedKind, path: string): CachedSnapshot | undefined => {
      if (kind === 'file') {
        const state = contentStatesRef.current.get(path);
        return state === undefined ? undefined : { kind: 'file', state };
      }
      const state = diffStatesRef.current.get(path);
      return state === undefined ? undefined : { kind: 'diff', state };
    },
    [],
  );

  const ensureCached = useCallback(
    async (kind: CachedKind, path: string): Promise<PreviewCacheEntry | null> => {
      const cache = previewCache;
      const port = transfer;
      const relay = relayRef.current;
      const snapshot = readCachedSnapshot(kind, path);
      if (snapshot === undefined || snapshot.state.status !== 'ready') return null;
      const state = snapshot.state;
      if (state.cached && state.cacheEntry !== undefined) return state.cacheEntry;
      if (cache === undefined || port === null || port === undefined || relay === null) {
        if (snapshot.kind === 'file') {
          writeContentState(path, {
            ...snapshot.state,
            transferError: filesCopy.fileStorageUnavailable,
          });
        } else {
          writeDiffState(path, {
            ...snapshot.state,
            transferError: filesCopy.fileStorageUnavailable,
          });
        }
        return null;
      }
      if (!state.transfer) {
        if (snapshot.kind === 'file') {
          writeContentState(path, {
            ...snapshot.state,
            transferError: filesCopy.fileStorageUnavailable,
          });
        } else {
          writeDiffState(path, {
            ...snapshot.state,
            transferError: filesCopy.fileStorageUnavailable,
          });
        }
        return null;
      }
      const generation = generationRef.current;
      const scope =
        snapshot.kind === 'file'
          ? fileScope(computerId, sessionRef.current, path, filesByPathRef.current.get(path))
          : diffScope(computerId, sessionRef.current, path, snapshot.state.revision);
      const transferId = createTransferId();
      transferPendingRef.current.set(transferId, {
        sessionId: sessionRef.current,
        kind,
        path,
        generation,
      });
      if (snapshot.kind === 'file') {
        writeContentState(path, {
          ...snapshot.state,
          transferLoading: true,
          transferError: null,
          progress: undefined,
          total: undefined,
          transferPhase: undefined,
          uploaded: undefined,
        });
      } else {
        writeDiffState(path, {
          ...snapshot.state,
          transferLoading: true,
          transferError: null,
          progress: undefined,
          total: undefined,
          transferPhase: undefined,
          uploaded: undefined,
        });
      }
      try {
        const staged = await port.stage(
          relay,
          sessionRef.current,
          kind,
          path,
          transferId,
        );
        if (generation !== generationRef.current) return null;
        const uploaded = staged.uploaded === true;
        const originalName =
          snapshot.kind === 'file'
            ? baseName(path)
            : snapshot.state.binary
              ? baseName(path)
              : `${baseName(path)}.diff`;
        const cached = await port.download(
          staged,
          cache,
          scope.kind === 'file' && !scope.updatedAt ? { ...scope, sha256: staged.sha256 } : scope,
          originalName,
          (progress) => {
            if (generation !== generationRef.current) return;
            if (snapshot.kind === 'file') {
              const current = contentStatesRef.current.get(path);
              if (current === undefined || !current.transferLoading) return;
              writeContentState(path, {
                ...current,
                transferPhase: 'download',
                progress: progress.received,
                total: progress.total,
                uploaded: current.uploaded === true || uploaded,
              });
            } else {
              const current = diffStatesRef.current.get(path);
              if (current === undefined || !current.transferLoading) return;
              writeDiffState(path, {
                ...current,
                transferPhase: 'download',
                progress: progress.received,
                total: progress.total,
                uploaded: current.uploaded === true || uploaded,
              });
            }
          },
        );
        if (generation !== generationRef.current) return null;
        const read = cached.binary
          ? { text: '', truncated: false }
          : await cache.readText(cached, WORKSPACE_INLINE_PREVIEW_BYTES);
        if (snapshot.kind === 'file') {
          const latest = contentStatesRef.current.get(path);
          if (latest !== undefined) {
            writeContentState(path, {
              ...latest,
              status: 'ready',
              content: cached.binary ? latest.content : read.text,
              size: cached.size,
              binary: cached.binary,
              truncated: read.truncated,
              error: null,
              sha256: cached.sha256,
              transfer: true,
              cached: true,
              cacheEntry: cached,
              transferLoading: false,
              transferError: null,
              progress: undefined,
              total: undefined,
              transferPhase: undefined,
              uploaded: undefined,
            });
          }
        } else {
          const latest = diffStatesRef.current.get(path);
          if (latest !== undefined) {
            writeDiffState(path, {
              ...latest,
              status: 'ready',
              diff: cached.binary ? latest.diff : read.text,
              binary: cached.binary,
              truncated: read.truncated,
              error: null,
              sha256: cached.sha256,
              transfer: true,
              cached: true,
              cacheEntry: cached,
              transferLoading: false,
              transferError: null,
              progress: undefined,
              total: undefined,
              transferPhase: undefined,
              uploaded: undefined,
            });
          }
        }
        return cached;
      } catch (error) {
        const message =
          error instanceof Error
            ? error.message
            : snapshot.kind === 'file'
              ? filesCopy.fileTransferFailed
              : filesCopy.diffTransferFailed;
        if (generation === generationRef.current) {
          if (snapshot.kind === 'file') {
            const latest = contentStatesRef.current.get(path);
            if (latest !== undefined) {
              writeContentState(path, {
                ...latest,
                transferLoading: false,
                transferError: message,
                progress: undefined,
                total: undefined,
                transferPhase: undefined,
                uploaded: undefined,
              });
            }
          } else {
            const latest = diffStatesRef.current.get(path);
            if (latest !== undefined) {
              writeDiffState(path, {
                ...latest,
                transferLoading: false,
                transferError: message,
                progress: undefined,
                total: undefined,
                transferPhase: undefined,
                uploaded: undefined,
              });
            }
          }
        }
        return null;
      } finally {
        transferPendingRef.current.delete(transferId);
      }
    },
    [
      computerId,
      previewCache,
      readCachedSnapshot,
      relayRef,
      transfer,
      writeContentState,
      writeDiffState,
    ],
  );
  const ensureFileCached = useCallback(
    (path: string) => ensureCached('file', path),
    [ensureCached],
  );
  ensureFileCachedRef.current = ensureFileCached;

  const ensureDiffCached = useCallback(
    (path: string) => ensureCached('diff', path),
    [ensureCached],
  );
  ensureDiffCachedRef.current = ensureDiffCached;

  const handleTransferProgressEvent = useCallback(
    (event: MobileLiveEvent): boolean => {
      if (event.type !== WORKSPACE_TRANSFER_PROGRESS_EVENT) return false;
        if (event.sessionId !== sessionRef.current) return true;
        let progressPayload: {
          transferId?: unknown;
          received?: unknown;
          total?: unknown;
        } = {};
        try {
          progressPayload = JSON.parse(
            event.payloadJson,
          ) as typeof progressPayload;
        } catch {
          return true;
        }
        const transferId =
          typeof progressPayload.transferId === 'string'
            ? progressPayload.transferId
            : '';
        const received =
          typeof progressPayload.received === 'number' &&
          Number.isFinite(progressPayload.received) &&
          progressPayload.received >= 0
            ? progressPayload.received
            : undefined;
        const total =
          typeof progressPayload.total === 'number' &&
          Number.isFinite(progressPayload.total) &&
          progressPayload.total > 0
            ? progressPayload.total
            : undefined;
        if (
          transferId.length === 0 ||
          received === undefined ||
          total === undefined
        ) {
          return true;
        }
        const pending = transferPendingRef.current.get(transferId);
        if (
          pending === undefined ||
          pending.sessionId !== event.sessionId ||
          pending.generation !== generationRef.current
        ) {
          return true;
        }
        const nextProgress = Math.min(total, received);
        if (pending.kind === 'file') {
          const current = contentStatesRef.current.get(pending.path);
          if (
            current === undefined ||
            !current.transferLoading ||
            current.transferPhase === 'download'
          ) {
            return true;
          }
          writeContentState(pending.path, {
            ...current,
            transferPhase: 'upload',
            progress: Math.max(
              current.transferPhase === 'upload' ? (current.progress ?? 0) : 0,
              nextProgress,
            ),
            total,
            uploaded: true,
          });
          return true;
        }
        const current = diffStatesRef.current.get(pending.path);
        if (
          current === undefined ||
          !current.transferLoading ||
          current.transferPhase === 'download'
        ) {
          return true;
        }
        writeDiffState(pending.path, {
          ...current,
          transferPhase: 'upload',
          progress: Math.max(
            current.transferPhase === 'upload' ? (current.progress ?? 0) : 0,
            nextProgress,
          ),
          total,
          uploaded: true,
        });
        return true;
    },
    [transferPendingRef, writeContentState, writeDiffState],
  );
  const retryFileContent = useCallback((path: string) => {
    void fetchContentRef.current(path);
  }, []);

  const retryFileTransfer = useCallback((path: string) => {
    void ensureFileCachedRef.current(path);
  }, []);

  const retryDiffTransfer = useCallback((path: string) => {
    void ensureDiffCachedRef.current(path);
  }, []);

  const openCachedExternally = useCallback(
    (kind: CachedKind, path: string): void => {
      const cache = previewCache;
      if (cache === undefined) return;
      void (async () => {
        const snapshot = readCachedSnapshot(kind, path);
        if (snapshot === undefined) return;
        if (snapshot.kind === 'diff' && snapshot.state.status !== 'ready') return;
        let entry = snapshot.state.cacheEntry ?? null;
        if (entry === null && computerId.length > 0) {
          const scope =
            snapshot.kind === 'file'
              ? fileScope(
                  computerId,
                  sessionRef.current,
                  path,
                  filesByPathRef.current.get(path),
                )
              : diffScope(computerId, sessionRef.current, path, snapshot.state.revision);
          entry = await cache.lookup(scope);
        }
        if (entry === null) {
          entry = await (kind === 'file'
            ? ensureFileCachedRef.current(path)
            : ensureDiffCachedRef.current(path));
        }
        if (entry === null) return;
        try {
          await cache.preview(entry, baseName(path));
        } catch (error) {
          const message =
            error instanceof Error ? error.message : filesCopy.systemPreviewFailed;
          if (snapshot.kind === 'file') {
            const latest = contentStatesRef.current.get(path);
            if (latest !== undefined) {
              writeContentState(path, { ...latest, transferError: message });
            }
          } else {
            const latest = diffStatesRef.current.get(path);
            if (latest !== undefined) {
              writeDiffState(path, { ...latest, transferError: message });
            }
          }
        }
      })();
    },
    [computerId, previewCache, readCachedSnapshot, writeContentState, writeDiffState],
  );

  const openFileExternally = useCallback(
    (path: string): void => openCachedExternally('file', path),
    [openCachedExternally],
  );

  const shareFile = useCallback(
    async (path: string): Promise<boolean> => {
      const state = contentStatesRef.current.get(path);
      if (!previewCache || state?.status !== 'ready' || state.transferLoading) return false;
      const generation = generationRef.current;
      const entry = state.cacheEntry ?? (state.transfer ? await ensureFileCached(path) : null);
      if (!entry || generation !== generationRef.current || !expandedFilesRef.current.has(path)) {
        return false;
      }
      if (entry.size !== state.size || (state.sha256 && entry.sha256 !== state.sha256)) {
        return false;
      }
      await previewCache.share(entry, baseName(path));
      return true;
    },
    [contentStatesRef, ensureFileCached, expandedFilesRef, generationRef, previewCache],
  );

  const openDiffExternally = useCallback(
    (path: string): void => openCachedExternally('diff', path),
    [openCachedExternally],
  );

  return {
    retryFileContent,
    retryFileTransfer,
    retryDiffTransfer,
    openFileExternally,
    shareFile,
    openDiffExternally,
    handleTransferProgressEvent,
  };
}
