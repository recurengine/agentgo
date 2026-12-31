import { Buffer } from 'buffer';
import type { MutableRefObject } from 'react';
import { comparePaths } from '@agentgo/core/files';
import { contentSha256Hex } from '@agentgo/crypto';
import type {
  MobileChange,
  MobileDirEntry,
  MobileFile,
  MobileLiveEvent,
} from '@agentgo/core/mobile';
import type { RelayPort } from '../../platform/relay-provider.js';
import type {
  PreviewCache,
  PreviewCacheEntry,
  PreviewScope,
} from '../../platform/preview-cache.js';
import type { WorkspaceTransferPort } from '../../platform/workspace-transfer.js';
import type { TransferPhase } from './transfer-progress.js';

export type WorkspaceTab = 'chat' | 'changes' | 'files';
export type WorkspaceConnection = 'connecting' | 'online' | 'offline';

export interface WorkspaceDiffState {
  status: 'loading' | 'ready' | 'error';
  diff: string;
  binary: boolean;
  truncated: boolean;
  error: string | null;
  revision: string;
  sha256: string;
  transfer: boolean;
  cached: boolean;
  cacheEntry?: PreviewCacheEntry;
  transferLoading: boolean;
  transferError: string | null;
  size?: number | undefined;
  transferMaxBytes?: number | undefined;
  progress?: number | undefined;
  total?: number | undefined;
  transferPhase?: TransferPhase | undefined;
  uploaded?: boolean | undefined;
}

export interface WorkspaceContentState {
  cachePending?: boolean;
  status: 'loading' | 'ready' | 'error';
  content: string;
  size: number;
  binary: boolean;
  truncated: boolean;
  error: string | null;
  key: string;
  sha256: string;
  transfer: boolean;
  cached: boolean;
  cacheEntry?: PreviewCacheEntry;
  transferLoading: boolean;
  transferError: string | null;
  transferMaxBytes?: number | undefined;
  progress?: number | undefined;
  total?: number | undefined;
  transferPhase?: TransferPhase | undefined;
  uploaded?: boolean | undefined;
}

export interface WorkspaceSummaryState {
  count: number;
  revision: string;
}

export interface UseWorkspaceListsOptions {
  sessionId: string;
  computerId: string;
  tab: WorkspaceTab;
  connection: WorkspaceConnection;
  relayRef: MutableRefObject<RelayPort | null>;
  previewCache?: PreviewCache;
  transfer?: WorkspaceTransferPort | null;
}

export interface WorkspaceDirState {
  status: 'loading' | 'ready' | 'error';
  entries: MobileDirEntry[];
  revision: string;
  hasMore: boolean;
  nextAfter: string;
  error: string | null;
  loadingMore: boolean;
}

export interface ChatImageSource {
  /** URI rendered in chat (thumbnail when the original is large). */
  uri: string;
  /** Original image URI for the full-screen viewer. */
  originalUri: string;
  width?: number;
  height?: number;
}

export interface WorkspaceLists {
  changesCount: number | undefined;
  filesCount: number | undefined;
  changes: MobileChange[];
  changesLoading: boolean;
  changesError: string | null;
  changesTruncated: boolean;
  files: MobileDirEntry[];
  filesByPath: ReadonlyMap<string, MobileDirEntry>;
  dirStates: Map<string, WorkspaceDirState>;
  expandedChanges: Set<string>;
  expandedFiles: Set<string>;
  expandedFolders: Set<string>;
  focusedFolder: string | null;
  diffStates: Map<string, WorkspaceDiffState>;
  contentStates: Map<string, WorkspaceContentState>;
  openChange(path: string): void;
  closeChange(path: string): void;
  openFile(path: string): void;
  /** Preview a workspace path that may not be present in the loaded tree. */
  openLinkedFile(path: string): void;
  closeFile(path: string): void;
  revealFolder(path: string): void;
  isDirectory(path: string): Promise<boolean>;
  toggleFolder(path: string): void;
  loadMoreFolder(path: string): void;
  retryFolder(path: string): void;
  retryChangeDiff(path: string): void;
  retryFileContent(path: string): void;
  retryFileTransfer(path: string): void;
  retryDiffTransfer(path: string): void;
  openFileExternally(path: string): void;
  shareFile(path: string): Promise<boolean>;
  openDiffExternally(path: string): void;
  loadMarkdownImage(path: string): Promise<string | null>;
  loadChatImage(path: string): Promise<ChatImageSource | null>;
  openUrlOnComputer(url: string): Promise<boolean>;
  handleLiveEvent(event: MobileLiveEvent): boolean;
}

export type CachedKind = 'file' | 'diff';

export type CachedSnapshot =
  | { kind: 'file'; state: WorkspaceContentState }
  | { kind: 'diff'; state: WorkspaceDiffState };

export const CHANGES_REFRESH_MS = 300;
export const DIFF_RETRY_MS = 300;
/** Chat images above this size are compressed to a cached thumbnail. */
export const CHAT_THUMBNAIL_MIN_BYTES = 1024 * 1024;
export const CHAT_THUMBNAIL_WIDTH = 1080;
export const CHAT_THUMBNAILABLE_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
]);

export function baseName(path: string): string {
  const index = path.lastIndexOf('/');
  return index < 0 ? path : path.slice(index + 1);
}

export function fileScope(
  computerId: string,
  sessionId: string,
  path: string,
  file: MobileFile | undefined,
): PreviewScope {
  return {
    computerId,
    sessionId,
    kind: 'file',
    path,
    size: file?.size ?? 0,
    updatedAt: file?.updatedAt ?? 0,
  };
}

export function diffScope(
  computerId: string,
  sessionId: string,
  path: string,
  revision: string,
): PreviewScope {
  return { computerId, sessionId, kind: 'diff', path, revision };
}

export function imageScope(
  computerId: string,
  sessionId: string,
  path: string,
  size: number,
  sha256: string,
): PreviewScope {
  return { computerId, sessionId, kind: 'file', path, size, sha256 };
}

export function inlineSha256(text: string): string {
  return contentSha256Hex(new Uint8Array(Buffer.from(text, 'utf8')));
}

export function rebuildLoadedFiles(states: Map<string, WorkspaceDirState>): MobileDirEntry[] {
  const files: MobileDirEntry[] = [];
  for (const state of states.values()) {
    for (const entry of state.entries) {
      if (!entry.directory) files.push(entry);
    }
  }
  return files.sort((left, right) => comparePaths(left.path, right.path));
}

export function knownDirectories(states: Map<string, WorkspaceDirState>): Set<string> {
  const dirs = new Set<string>();
  for (const [dir, state] of states) {
    dirs.add(dir);
    for (const entry of state.entries) {
      if (entry.directory) dirs.add(entry.path);
    }
  }
  return dirs;
}
