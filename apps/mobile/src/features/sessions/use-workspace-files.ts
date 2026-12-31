import { useCallback, useRef } from 'react';
import {
  comparePaths,
  fileRevisionKey,
  folderAncestors,
} from '@agentgo/core/files';
import type { MobileDirResult } from '@agentgo/core/mobile';
import { baseName } from './workspace-types.js';
import type { WorkspaceStore } from './use-workspace-store.js';

export function useWorkspaceFiles(store: WorkspaceStore) {
  const {
    relayRef,
    connectionRef,
    generationRef,
    sessionRef,
    filesCopy,
    dirStatesRef,
    writeDirState,
    filesLoadedRef,
    dirInflightRef,
    dirDirtyRef,
    expandedFoldersRef,
    expandedFilesRef,
    focusedFolderRef,
    filesByPathRef,
    contentStatesRef,
    fetchContentRef,
    setExpandedFiles,
    setExpandedFolders,
    setFocusedFolder,
    setFilesByPath,
  } = store;

  const fetchDir = useCallback(
    async (
      dir: string,
      options: { after?: string; revalidate?: boolean } = {},
    ): Promise<void> => {
      const relay = relayRef.current;
      if (relay === null || connectionRef.current !== 'online') return;
      if (dirInflightRef.current.has(dir)) {
        dirDirtyRef.current.add(dir);
        return;
      }
      dirInflightRef.current.add(dir);
      const generation = generationRef.current;
      const after = options.after ?? '';
      const loadingMore = after.length > 0;
      const previous = dirStatesRef.current.get(dir);
      const knownRevision =
        !loadingMore &&
        options.revalidate === true &&
        previous !== undefined &&
        previous.revision.length > 0
          ? previous.revision
          : undefined;
      writeDirState(dir, {
        status: 'loading',
        entries: previous?.entries ?? [],
        revision: previous?.revision ?? '',
        hasMore: previous?.hasMore ?? false,
        nextAfter: previous?.nextAfter ?? '',
        error: null,
        loadingMore,
      });
      try {
        const result = (await relay.request('list_dir', {
          sessionId: sessionRef.current,
          directory: dir,
          ...(knownRevision === undefined ? {} : { knownRevision }),
          ...(loadingMore ? { after } : {}),
        })) as MobileDirResult;
        if (generation !== generationRef.current) return;
        const error = typeof result.error === 'string' ? result.error : '';
        const base = dirStatesRef.current.get(dir);
        if (error.length > 0) {
          writeDirState(dir, {
            status: 'error',
            entries: base?.entries ?? [],
            revision: base?.revision ?? '',
            hasMore: base?.hasMore ?? false,
            nextAfter: base?.nextAfter ?? '',
            error,
            loadingMore: false,
          });
          return;
        }
        if (result.unchanged === true) {
          writeDirState(dir, {
            status: 'ready',
            entries: base?.entries ?? [],
            revision: result.revision.length > 0 ? result.revision : (base?.revision ?? ''),
            hasMore: base?.hasMore ?? false,
            nextAfter: base?.nextAfter ?? '',
            error: null,
            loadingMore: false,
          });
          if (dir === '') filesLoadedRef.current = true;
          return;
        }
        let entries = result.entries;
        if (loadingMore) {
          const existing = new Set((base?.entries ?? []).map((entry) => entry.path));
          entries = [
            ...(base?.entries ?? []),
            ...result.entries.filter((entry) => !existing.has(entry.path)),
          ];
        }
        writeDirState(dir, {
          status: 'ready',
          entries,
          revision: result.revision.length > 0 ? result.revision : (base?.revision ?? ''),
          hasMore: result.hasMore,
          nextAfter: result.nextAfter,
          error: null,
          loadingMore: false,
        });
        if (dir === '') filesLoadedRef.current = true;
      } catch (caught) {
        if (generation !== generationRef.current) return;
        const base = dirStatesRef.current.get(dir);
        writeDirState(dir, {
          status: 'error',
          entries: base?.entries ?? [],
          revision: base?.revision ?? '',
          hasMore: base?.hasMore ?? false,
          nextAfter: base?.nextAfter ?? '',
          error: caught instanceof Error ? caught.message : filesCopy.loadDirectoryFailed,
          loadingMore: false,
        });
      } finally {
        if (generation === generationRef.current) {
          dirInflightRef.current.delete(dir);
          if (dirDirtyRef.current.delete(dir)) void fetchDirRef.current(dir, options);
        }
      }
    },
    [relayRef, writeDirState],
  );
  const fetchDirRef = useRef(fetchDir);
  fetchDirRef.current = fetchDir;

  const revalidateFiles = useCallback(async (): Promise<void> => {
    await fetchDirRef.current('', { revalidate: true });
    const folders = [...expandedFoldersRef.current].sort(comparePaths);
    for (const dir of folders) {
      if (dirStatesRef.current.get(dir)?.status === 'ready') {
        await fetchDirRef.current(dir, { revalidate: true });
      }
    }
  }, []);

  const openFile = useCallback((path: string) => {
    focusedFolderRef.current = null;
    setFocusedFolder(null);
    if (!expandedFilesRef.current.has(path)) {
      const next = new Set(expandedFilesRef.current);
      next.add(path);
      expandedFilesRef.current = next;
      setExpandedFiles(next);
    }
    const entry = filesByPathRef.current.get(path);
    const state = contentStatesRef.current.get(path);
    if (
      state === undefined ||
      state.status === 'error' ||
      state.key !== fileRevisionKey(entry) ||
      state.cached
    ) {
      void fetchContentRef.current(path);
    }
  }, []);

  const openLinkedFile = useCallback(
    (path: string) => {
      if (!filesByPathRef.current.has(path)) {
        const next = new Map(filesByPathRef.current);
        next.set(path, {
          path,
          name: baseName(path),
          directory: false,
          size: 0,
          updatedAt: 0,
        });
        filesByPathRef.current = next;
        setFilesByPath(next);
      }
      openFile(path);
    },
    [openFile],
  );

  const closeFile = useCallback((path: string) => {
    if (!expandedFilesRef.current.has(path)) return;
    const next = new Set(expandedFilesRef.current);
    next.delete(path);
    expandedFilesRef.current = next;
    setExpandedFiles(next);
  }, []);

  const isDirectory = useCallback(async (path: string): Promise<boolean> => {
    if (path.length === 0) return true;
    const known = filesByPathRef.current.get(path);
    if (known !== undefined) return known.directory;
    const relay = relayRef.current;
    if (relay === null || connectionRef.current !== 'online') return false;
    try {
      const result = (await relay.request('list_dir', {
        sessionId: sessionRef.current,
        directory: path,
      })) as { error?: unknown };
      return typeof result.error !== 'string' || result.error.length === 0;
    } catch {
      return false;
    }
  }, []);

  const revealFolder = useCallback((path: string): void => {
    const folders = folderAncestors(path);
    const next = new Set(expandedFoldersRef.current);
    let changed = false;
    for (const folder of folders) {
      if (!next.has(folder)) {
        next.add(folder);
        changed = true;
      }
      const state = dirStatesRef.current.get(folder);
      if (state === undefined || state.status === 'error') {
        void fetchDirRef.current(folder);
      }
    }
    if (changed) {
      expandedFoldersRef.current = next;
      setExpandedFolders(next);
    }
    focusedFolderRef.current = path;
    setFocusedFolder(path);
  }, []);

  const toggleFolder = useCallback((path: string) => {
    const next = new Set(expandedFoldersRef.current);
    if (next.has(path)) {
      next.delete(path);
      expandedFoldersRef.current = next;
      setExpandedFolders(next);
      return;
    }
    next.add(path);
    expandedFoldersRef.current = next;
    setExpandedFolders(next);
    const state = dirStatesRef.current.get(path);
    if (state === undefined || state.status === 'error') {
      void fetchDirRef.current(path);
    }
  }, []);

  const loadMoreFolder = useCallback((path: string) => {
    const state = dirStatesRef.current.get(path);
    if (state === undefined || !state.hasMore || state.loadingMore) return;
    void fetchDirRef.current(path, { after: state.nextAfter });
  }, []);

  const retryFolder = useCallback((path: string) => {
    void fetchDirRef.current(path);
  }, []);

  return {
    revalidateFiles,
    openFile,
    openLinkedFile,
    closeFile,
    revealFolder,
    isDirectory,
    toggleFolder,
    loadMoreFolder,
    retryFolder,
  };
}
