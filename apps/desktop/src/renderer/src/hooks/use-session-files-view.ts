import { useCallback, useEffect, useRef, useState } from 'react';
import type { DaemonClient } from '@agentgo/client/daemon';
import { useMessages } from '../lib/i18n.js';
import { collectFolderPaths, fileRevisionKey, folderAncestors } from '@agentgo/core/files';
import type { SessionFilePreviewState, SessionFileView } from '../sessions/types.js';

export interface UseSessionFilesViewOptions {
  client: DaemonClient | null;
  sessionId: string | null;
  files: readonly SessionFileView[];
}

export interface SessionFilesViewController {
  expandedFolders: ReadonlySet<string>;
  activePath: string | null;
  focusedFolder: string | null;
  preview: SessionFilePreviewState | null;
  treeCollapsed: boolean;
  revealFolder(path: string): void;
  toggleFolder(path: string): void;
  toggleTree(): void;
  selectFile(path: string): void;
  /** Preview a workspace path that may not be present in the loaded file tree. */
  openPath(path: string): void;
  retryPreview(): void;
  loadMedia(path: string): Promise<string | null>;
  mediaUrl(path: string): string | null;
}

function fileKeyForPath(files: readonly SessionFileView[], path: string): string {
  return fileRevisionKey(files.find((file) => file.path === path));
}

function revokeObjectURL(url: string): void {
  if (typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(url);
}

function emptyPreview(
  path: string,
  key: string,
  status: 'loading' | 'error',
  error: string | null,
): SessionFilePreviewState {
  return {
    status,
    path,
    key,
    content: '',
    size: 0,
    binary: false,
    truncated: false,
    error,
  };
}

interface CachedMedia {
  key: string;
  url: string;
}

/**
 * Owns the selected session's file-tree expansion, active file and preview
 * content. Expansion and selection survive tab switches but reset when the
 * client or session changes.
 */
export function useSessionFilesView({
  client,
  sessionId,
  files,
}: UseSessionFilesViewOptions): SessionFilesViewController {
  const errorCopy = useMessages().desktop.errors;
  const [expandedFolders, setExpandedFolders] = useState<Set<string>>(new Set());
  const [activePath, setActivePath] = useState<string | null>(null);
  const [focusedFolder, setFocusedFolder] = useState<string | null>(null);
  const [preview, setPreview] = useState<SessionFilePreviewState | null>(null);
  const [treeCollapsed, setTreeCollapsed] = useState(false);

  const cacheRef = useRef<Map<string, SessionFilePreviewState>>(new Map());
  const mediaCacheRef = useRef<Map<string, CachedMedia>>(new Map());
  const mediaInflightRef = useRef<Map<string, Promise<string | null>>>(new Map());
  const mediaEpochRef = useRef(0);
  const generationRef = useRef(0);
  const clientRef = useRef(client);
  clientRef.current = client;
  const sessionIdRef = useRef(sessionId);
  sessionIdRef.current = sessionId;
  const filesRef = useRef(files);
  filesRef.current = files;
  const expandedFoldersRef = useRef(expandedFolders);
  expandedFoldersRef.current = expandedFolders;
  const activePathRef = useRef(activePath);
  activePathRef.current = activePath;
  const focusedFolderRef = useRef(focusedFolder);
  focusedFolderRef.current = focusedFolder;

  const revealFolder = useCallback((path: string): void => {
    const ancestors = folderAncestors(path);
    setTreeCollapsed(false);
    setExpandedFolders((previous) => {
      const next = new Set(previous);
      let changed = false;
      for (const folder of ancestors) {
        if (!next.has(folder)) {
          next.add(folder);
          changed = true;
        }
      }
      if (!changed) return previous;
      expandedFoldersRef.current = next;
      return next;
    });
    focusedFolderRef.current = path;
    setFocusedFolder(path);
    requestAnimationFrame(() => {
      const rows = document.querySelectorAll<HTMLElement>('[data-testid^="folder-"]');
      for (const row of rows) {
        if (row.getAttribute('data-testid') === `folder-${path}`) {
          row.scrollIntoView({ block: 'nearest' });
          break;
        }
      }
    });
  }, []);

  const load = useCallback(async (path: string, key: string): Promise<void> => {
    const currentClient = clientRef.current;
    const currentSession = sessionIdRef.current;
    if (currentClient === null || currentSession === null) return;
    const generation = generationRef.current;
    const loading = emptyPreview(path, key, 'loading', null);
    cacheRef.current.set(path, loading);
    if (activePathRef.current === path) setPreview(loading);
    try {
      const reply = await currentClient.readSessionFile({
        sessionId: currentSession,
        path,
      });
      if (generation !== generationRef.current) return;
      const error = reply.error.length > 0 ? reply.error : null;
      if (error === 'path is a directory') {
        revealFolder(path);
        activePathRef.current = null;
        setActivePath(null);
        setPreview(null);
        cacheRef.current.delete(path);
        return;
      }
      const state: SessionFilePreviewState = {
        status: error === null ? 'ready' : 'error',
        path,
        key,
        content: reply.content,
        size: Number(reply.size),
        binary: reply.binary,
        truncated: reply.truncated,
        error,
      };
      cacheRef.current.set(path, state);
      if (activePathRef.current === path) setPreview(state);
    } catch (caught) {
      if (generation !== generationRef.current) return;
      const state = emptyPreview(
        path,
        key,
        'error',
        caught instanceof Error ? caught.message : errorCopy.previewFailed,
      );
      cacheRef.current.set(path, state);
      if (activePathRef.current === path) setPreview(state);
    }
  }, [revealFolder]);

  const resetMedia = useCallback((): void => {
    mediaEpochRef.current += 1;
    for (const entry of mediaCacheRef.current.values()) {
      revokeObjectURL(entry.url);
    }
    mediaCacheRef.current.clear();
    mediaInflightRef.current.clear();
  }, []);

  const loadMedia = useCallback(async (path: string): Promise<string | null> => {
    const currentClient = clientRef.current;
    const currentSession = sessionIdRef.current;
    if (currentClient === null || currentSession === null) return null;
    const epoch = mediaEpochRef.current;
    const key = fileKeyForPath(filesRef.current, path);
    const cacheKey = `${path}:${key}`;
    const cached = mediaCacheRef.current.get(path);
    if (cached !== undefined && cached.key === key) return cached.url;
    if (cached !== undefined) {
      revokeObjectURL(cached.url);
      mediaCacheRef.current.delete(path);
    }
    const inflight = mediaInflightRef.current.get(cacheKey);
    if (inflight !== undefined) return inflight;

    const promise = (async (): Promise<string | null> => {
      try {
        const reply = await currentClient.readSessionFileImage({
          sessionId: currentSession,
          path,
        });
        if (epoch !== mediaEpochRef.current) return null;
        if (reply.error.length > 0 || reply.data.length === 0) return null;
        if (fileKeyForPath(filesRef.current, path) !== key) return null;
        if (typeof URL.createObjectURL !== 'function') return null;
        const url = URL.createObjectURL(
          new Blob([new Uint8Array(reply.data)], {
            type: reply.mimeType.length > 0 ? reply.mimeType : 'application/octet-stream',
          }),
        );
        if (epoch !== mediaEpochRef.current) {
          revokeObjectURL(url);
          return null;
        }
        mediaCacheRef.current.set(path, { key, url });
        return url;
      } catch {
        return null;
      } finally {
        mediaInflightRef.current.delete(cacheKey);
      }
    })();
    mediaInflightRef.current.set(cacheKey, promise);
    return promise;
  }, []);

  const mediaUrl = useCallback((path: string): string | null => {
    const currentClient = clientRef.current;
    const currentSession = sessionIdRef.current;
    if (currentClient === null || currentSession === null) return null;
    const buildUrl = currentClient.sessionMediaUrl;
    if (typeof buildUrl !== 'function') return null;
    const version = fileKeyForPath(filesRef.current, path);
    return buildUrl.call(currentClient, {
      sessionId: currentSession,
      path,
      ...(version.length > 0 ? { version } : {}),
    });
  }, []);

  useEffect(() => {
    generationRef.current += 1;
    cacheRef.current = new Map();
    expandedFoldersRef.current = new Set();
    activePathRef.current = null;
    focusedFolderRef.current = null;
    setExpandedFolders(new Set());
    setActivePath(null);
    setFocusedFolder(null);
    setPreview(null);
    setTreeCollapsed(false);
    resetMedia();
  }, [client, sessionId, resetMedia]);

  useEffect(() => () => resetMedia(), [resetMedia]);

  useEffect(() => {
    const paths = new Set(files.map((file) => file.path));
    const keys = new Map(
      files.map((file) => [file.path, fileRevisionKey(file)] as const),
    );
    for (const [path, entry] of mediaCacheRef.current) {
      if (keys.get(path) !== entry.key) {
        revokeObjectURL(entry.url);
        mediaCacheRef.current.delete(path);
      }
    }
    const folderPaths = collectFolderPaths(files);
    setExpandedFolders((previous) => {
      let changed = false;
      const next = new Set<string>();
      for (const path of previous) {
        if (folderPaths.has(path)) next.add(path);
        else changed = true;
      }
      const focused = focusedFolderRef.current;
      if (focused !== null) {
        for (const folder of folderAncestors(focused)) {
          if (!next.has(folder)) {
            next.add(folder);
            changed = true;
          }
        }
      }
      if (!changed) return previous;
      expandedFoldersRef.current = next;
      return next;
    });
    for (const [path, cached] of [...cacheRef.current.entries()]) {
      if (!paths.has(path) && cached.key !== `path:${path}`) {
        cacheRef.current.delete(path);
      }
    }
    const active = activePathRef.current;
    if (active === null) return;
    const entry = files.find((file) => file.path === active);
    if (entry === undefined) {
      // Paths opened from chat links are previewed without a tree entry.
      if (cacheRef.current.get(active)?.key === `path:${active}`) return;
      activePathRef.current = null;
      setActivePath(null);
      setPreview(null);
      return;
    }
    const key = fileRevisionKey(entry);
    const cached = cacheRef.current.get(active);
    if (cached !== undefined && cached.key !== key) {
      cacheRef.current.delete(active);
      void load(active, key);
    }
  }, [files, load]);

  const toggleFolder = useCallback((path: string): void => {
    setExpandedFolders((previous) => {
      const next = new Set(previous);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      expandedFoldersRef.current = next;
      return next;
    });
  }, []);

  const toggleTree = useCallback((): void => {
    setTreeCollapsed((previous) => !previous);
  }, []);

  const selectFile = useCallback(
    (path: string): void => {
      activePathRef.current = path;
      setActivePath(path);
      focusedFolderRef.current = null;
      setFocusedFolder(null);
      const entry = filesRef.current.find((file) => file.path === path);
      if (entry === undefined) return;
      const key = fileRevisionKey(entry);
      const cached = cacheRef.current.get(path);
      if (cached !== undefined && cached.key === key && cached.status !== 'error') {
        setPreview(cached);
        return;
      }
      void load(path, key);
    },
    [load],
  );

  const openPath = useCallback(
    (path: string): void => {
      activePathRef.current = path;
      setActivePath(path);
      focusedFolderRef.current = null;
      setFocusedFolder(null);
      const entry = filesRef.current.find((file) => file.path === path);
      const key = entry === undefined ? `path:${path}` : fileRevisionKey(entry);
      const cached = cacheRef.current.get(path);
      if (cached !== undefined && cached.key === key && cached.status !== 'error') {
        setPreview(cached);
        return;
      }
      void load(path, key);
    },
    [load],
  );

  const retryPreview = useCallback((): void => {
    const path = activePathRef.current;
    if (path === null) return;
    const entry = filesRef.current.find((file) => file.path === path);
    const key = entry === undefined ? `path:${path}` : fileRevisionKey(entry);
    cacheRef.current.delete(path);
    void load(path, key);
  }, [load]);

  return {
    expandedFolders,
    activePath,
    focusedFolder,
    preview,
    treeCollapsed,
    revealFolder,
    toggleFolder,
    toggleTree,
    selectFile,
    openPath,
    retryPreview,
    loadMedia,
    mediaUrl,
  };
}
