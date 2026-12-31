import { useCallback, useEffect, useRef, useState } from 'react';
import { useMessages } from '../../ui/i18n.js';
import type { MobileChange, MobileDirEntry } from '@agentgo/core/mobile';
import type { PreviewCacheEntry } from '../../platform/preview-cache.js';
import {
  knownDirectories,
  rebuildLoadedFiles,
  type UseWorkspaceListsOptions,
  type WorkspaceContentState,
  type WorkspaceDiffState,
  type WorkspaceDirState,
  type WorkspaceSummaryState,
  type WorkspaceTab,
  type WorkspaceConnection,
  type ChatImageSource,
} from './workspace-types.js';

export type WorkspaceStore = ReturnType<typeof useWorkspaceStore>;

export function useWorkspaceStore(options: UseWorkspaceListsOptions) {
  const {
    sessionId,
    computerId,
    tab,
    connection,
    relayRef,
    previewCache,
    transfer,
  } = options;
  const filesCopy = useMessages().mobile.files;
  const [summary, setSummary] = useState<WorkspaceSummaryState | null>(null);
  const [changes, setChanges] = useState<MobileChange[]>([]);
  const [changesLoading, setChangesLoading] = useState(false);
  const [changesError, setChangesError] = useState<string | null>(null);
  const [changesTruncated, setChangesTruncated] = useState(false);
  const [dirStates, setDirStates] = useState<Map<string, WorkspaceDirState>>(new Map());
  const [files, setFiles] = useState<MobileDirEntry[]>([]);
  const [filesByPath, setFilesByPath] = useState<Map<string, MobileDirEntry>>(new Map());
  const [expandedChanges, setExpandedChanges] = useState<Set<string>>(new Set());
  const [expandedFiles, setExpandedFiles] = useState<Set<string>>(new Set());
  const [expandedFolders, setExpandedFolders] = useState<Set<string>>(new Set());
  const [focusedFolder, setFocusedFolder] = useState<string | null>(null);
  const [diffStates, setDiffStates] = useState<Map<string, WorkspaceDiffState>>(new Map());
  const [contentStates, setContentStates] = useState<Map<string, WorkspaceContentState>>(
    new Map(),
  );

  const sessionRef = useRef(sessionId);
  sessionRef.current = sessionId;
  const tabRef = useRef<WorkspaceTab>(tab);
  tabRef.current = tab;
  const connectionRef = useRef<WorkspaceConnection>(connection);
  connectionRef.current = connection;
  const generationRef = useRef(0);
  const changesRef = useRef<MobileChange[]>([]);
  const changesLoadedRef = useRef(false);
  const changesRevisionRef = useRef('');
  const changesInFlightRef = useRef(false);
  const changesDirtyRef = useRef(false);
  const dirStatesRef = useRef<Map<string, WorkspaceDirState>>(new Map());
  const filesByPathRef = useRef<Map<string, MobileDirEntry>>(new Map());
  const filesLoadedRef = useRef(false);
  const dirInflightRef = useRef<Set<string>>(new Set());
  const dirDirtyRef = useRef<Set<string>>(new Set());
  const expandedChangesRef = useRef<Set<string>>(new Set());
  const expandedFilesRef = useRef<Set<string>>(new Set());
  const expandedFoldersRef = useRef<Set<string>>(new Set());
  const focusedFolderRef = useRef<string | null>(null);
  const diffStatesRef = useRef<Map<string, WorkspaceDiffState>>(new Map());
  const contentStatesRef = useRef<Map<string, WorkspaceContentState>>(new Map());
  const diffInflightRef = useRef<Set<string>>(new Set());
  const contentInflightRef = useRef<Set<string>>(new Set());
  const imageEntriesRef = useRef<Map<string, PreviewCacheEntry>>(new Map());
  const imageInflightRef = useRef<
    Map<string, Promise<PreviewCacheEntry | null>>
  >(new Map());
  const chatImageSourcesRef = useRef<Map<string, ChatImageSource>>(new Map());
  const chatImageInflightRef = useRef<
    Map<string, Promise<ChatImageSource | null>>
  >(new Map());
  /** transferId -> 当前预览的中转目标；用于消费上传阶段进度事件。 */
  const transferPendingRef = useRef<
    Map<
      string,
      { sessionId: string; kind: 'file' | 'diff'; path: string; generation: number }
    >
  >(new Map());
  const diffRetryRef = useRef<Map<string, number>>(new Map());
  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fetchChangesRef = useRef<() => Promise<void>>(async () => undefined);
  const fetchDiffRef = useRef<(path: string) => Promise<void>>(async () => undefined);
  const fetchContentRef = useRef<(path: string) => Promise<void>>(async () => undefined);
  const ensureFileCachedRef = useRef<
    (path: string) => Promise<PreviewCacheEntry | null>
  >(async () => null);
  const ensureDiffCachedRef = useRef<
    (path: string) => Promise<PreviewCacheEntry | null>
  >(async () => null);

  const writeChanges = useCallback((next: MobileChange[]) => {
    changesRef.current = next;
    setChanges(next);
  }, []);

  const writeDirState = useCallback((dir: string, state: WorkspaceDirState) => {
    const previous = dirStatesRef.current.get(dir);
    const nextStates = new Map(dirStatesRef.current);
    nextStates.set(dir, state);
    dirStatesRef.current = nextStates;
    setDirStates(nextStates);

    const nextFiles = rebuildLoadedFiles(nextStates);
    setFiles(nextFiles);
    const nextFilesByPath = new Map(nextFiles.map((entry) => [entry.path, entry]));
    filesByPathRef.current = nextFilesByPath;
    setFilesByPath(nextFilesByPath);

    const filePaths = new Set(nextFilesByPath.keys());
    const nextExpandedFiles = new Set<string>();
    for (const path of expandedFilesRef.current) {
      if (filePaths.has(path)) nextExpandedFiles.add(path);
    }
    if (nextExpandedFiles.size !== expandedFilesRef.current.size) {
      expandedFilesRef.current = nextExpandedFiles;
      setExpandedFiles(nextExpandedFiles);
    }

    const nextContentStates = new Map(contentStatesRef.current);
    if (previous !== undefined) {
      const currentByPath = new Map(state.entries.map((entry) => [entry.path, entry]));
      for (const entry of previous.entries) {
        if (entry.directory) continue;
        const current = currentByPath.get(entry.path);
        if (
          current === undefined ||
          current.size !== entry.size ||
          current.updatedAt !== entry.updatedAt
        ) {
          nextContentStates.delete(entry.path);
        }
      }
    }
    for (const path of nextContentStates.keys()) {
      if (!filePaths.has(path)) nextContentStates.delete(path);
    }
    if (nextContentStates.size !== contentStatesRef.current.size) {
      contentStatesRef.current = nextContentStates;
      setContentStates(nextContentStates);
    }

    const directories = knownDirectories(nextStates);
    const nextExpandedFolders = new Set<string>();
    for (const path of expandedFoldersRef.current) {
      if (directories.has(path)) nextExpandedFolders.add(path);
    }
    if (nextExpandedFolders.size !== expandedFoldersRef.current.size) {
      expandedFoldersRef.current = nextExpandedFolders;
      setExpandedFolders(nextExpandedFolders);
    }
  }, []);

  const writeDiffState = useCallback(
    (path: string, state: WorkspaceDiffState | null) => {
      const next = new Map(diffStatesRef.current);
      if (state === null) next.delete(path);
      else next.set(path, state);
      diffStatesRef.current = next;
      setDiffStates(next);
    },
    [],
  );

  const writeContentState = useCallback(
    (path: string, state: WorkspaceContentState | null) => {
      const next = new Map(contentStatesRef.current);
      if (state === null) next.delete(path);
      else next.set(path, state);
      contentStatesRef.current = next;
      setContentStates(next);
    },
    [],
  );

  const clearDiffStates = useCallback(() => {
    diffStatesRef.current = new Map();
    diffRetryRef.current.clear();
    setDiffStates(new Map());
  }, []);

  const clearContentStates = useCallback(() => {
    contentStatesRef.current = new Map();
    setContentStates(new Map());
  }, []);

  const reset = useCallback(() => {
    generationRef.current += 1;
    if (refreshTimerRef.current !== null) {
      clearTimeout(refreshTimerRef.current);
      refreshTimerRef.current = null;
    }
    setSummary(null);
    writeChanges([]);
    changesLoadedRef.current = false;
    changesRevisionRef.current = '';
    changesInFlightRef.current = false;
    changesDirtyRef.current = false;
    setChangesLoading(false);
    setChangesError(null);
    setChangesTruncated(false);
    dirStatesRef.current = new Map();
    setDirStates(new Map());
    setFiles([]);
    filesByPathRef.current = new Map();
    setFilesByPath(new Map());
    filesLoadedRef.current = false;
    dirInflightRef.current.clear();
    dirDirtyRef.current.clear();
    expandedChangesRef.current = new Set();
    setExpandedChanges(new Set());
    expandedFilesRef.current = new Set();
    setExpandedFiles(new Set());
    expandedFoldersRef.current = new Set();
    setExpandedFolders(new Set());
    focusedFolderRef.current = null;
    setFocusedFolder(null);
    diffInflightRef.current.clear();
    contentInflightRef.current.clear();
    imageEntriesRef.current.clear();
    imageInflightRef.current.clear();
    chatImageSourcesRef.current.clear();
    chatImageInflightRef.current.clear();
    transferPendingRef.current.clear();
    clearDiffStates();
    clearContentStates();
  }, [clearContentStates, clearDiffStates, writeChanges]);

  useEffect(() => {
    reset();
  }, [sessionId, reset]);

  return {
    sessionId,
    computerId,
    tab,
    connection,
    relayRef,
    previewCache,
    transfer,
    filesCopy,
    summary,
    setSummary,
    changes,
    setChanges,
    changesLoading,
    setChangesLoading,
    changesError,
    setChangesError,
    changesTruncated,
    setChangesTruncated,
    dirStates,
    setDirStates,
    files,
    setFiles,
    filesByPath,
    setFilesByPath,
    expandedChanges,
    setExpandedChanges,
    expandedFiles,
    setExpandedFiles,
    expandedFolders,
    setExpandedFolders,
    focusedFolder,
    setFocusedFolder,
    diffStates,
    setDiffStates,
    contentStates,
    setContentStates,
    sessionRef,
    tabRef,
    connectionRef,
    generationRef,
    changesRef,
    changesLoadedRef,
    changesRevisionRef,
    changesInFlightRef,
    changesDirtyRef,
    dirStatesRef,
    filesByPathRef,
    filesLoadedRef,
    dirInflightRef,
    dirDirtyRef,
    expandedChangesRef,
    expandedFilesRef,
    expandedFoldersRef,
    focusedFolderRef,
    diffStatesRef,
    contentStatesRef,
    diffInflightRef,
    contentInflightRef,
    imageEntriesRef,
    imageInflightRef,
    chatImageSourcesRef,
    chatImageInflightRef,
    transferPendingRef,
    diffRetryRef,
    refreshTimerRef,
    fetchChangesRef,
    fetchDiffRef,
    fetchContentRef,
    ensureFileCachedRef,
    ensureDiffCachedRef,
    writeChanges,
    writeDirState,
    writeDiffState,
    writeContentState,
    clearDiffStates,
    clearContentStates,
    reset,
  };
}
