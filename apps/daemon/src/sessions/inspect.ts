import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, open, readdir, realpath, stat } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { createInflightCache, mapLimit } from '@agentgo/core/async';
import {
  WORKSPACE_IMAGE_MAX_BYTES,
  workspaceImageMimeType,
  workspaceMediaType,
} from '@agentgo/core/files';
import { diffContent } from '@agentgo/core/transcript';

const execFileAsync = promisify(execFile);
const MAX_DIFF_BYTES = 256 * 1024;
const MAX_FILE_BYTES = 256 * 1024;
const MAX_FILE_CONTENT_BYTES = 256 * 1024;
// Large enough for media/video workspaces with tens of thousands of files.
// The relay websocket accepts up to 32 MiB per frame, so the resulting list
// still fits comfortably; dependency directories are skipped separately.
const MAX_FILES = 50_000;
const MAX_CHANGES = 2_000;
const DEFAULT_DIR_PAGE_SIZE = 500;
const MAX_DIR_PAGE_SIZE = 2_000;
const MAX_TOTAL_METADATA_BYTES = 1024 * 1024;
const GIT_TIMEOUT_MS = 10_000;
const GIT_MAX_BUFFER = 8 * 1024 * 1024;
const MAX_TRANSFER_DIFF_BYTES = GIT_MAX_BUFFER;
const INTERNAL_DIR = '.agentgo';
const REVISION_PREFIX = 'mw1';

// Dependency, cache and tool directories are not project files. Skipping them
// keeps the bounded file listing representative when a workspace contains a
// large virtualenv or node_modules tree, which would otherwise exhaust the cap
// before the project itself is walked.
const IGNORED_DIRECTORIES = new Set([
  INTERNAL_DIR,
  '.git',
  'node_modules',
  'bower_components',
  '.venv',
  'venv',
  '__pycache__',
  '.mypy_cache',
  '.pytest_cache',
  '.ruff_cache',
  '.tox',
  '.nox',
  '.cache',
  '.next',
  '.nuxt',
  '.svelte-kit',
  '.turbo',
  '.parcel-cache',
  '.gradle',
  'Pods',
  'DerivedData',
]);

export interface SessionChangeView {
  path: string;
  status: string;
  diff: string;
  binary: boolean;
  truncated: boolean;
}

export interface SessionChangeSummary {
  path: string;
  status: string;
  additions: number;
  deletions: number;
  binary: boolean;
  truncated: boolean;
}

export interface SessionFileView {
  path: string;
  size: number;
  updatedAt: number;
}

export interface ChangesProbe {
  count: number;
  revision: string;
  error: string;
}

export interface ChangesMetadata {
  changes: SessionChangeSummary[];
  revision: string;
  error: string;
  truncated: boolean;
  /** Set when the caller's knownRevision matched and no changes were built. */
  unchanged?: boolean;
}

export interface ChangeDiffView {
  path: string;
  diff: string;
  binary: boolean;
  truncated: boolean;
  error: string;
  revision: string;
  size: number;
  sha256: string;
  transfer: boolean;
  /** 服务端配置的单文件传输上限；不可用时省略。 */
  transferMaxBytes?: number;
}

export interface WorkspaceFileView {
  path: string;
  content: string;
  size: number;
  binary: boolean;
  truncated: boolean;
  error: string;
  sha256: string;
  transfer: boolean;
  /** 服务端配置的单文件传输上限；不可用时省略。 */
  transferMaxBytes?: number;
}

export interface ChangeDiffContent {
  path: string;
  data: Buffer;
  size: number;
  binary: boolean;
  truncated: boolean;
  revision: string;
  error: string;
}

export interface WorkspaceFileTransfer {
  path: string;
  filePath: string;
  size: number;
  binary: boolean;
  sha256: string;
  error: string;
}

export interface FilesView {
  files: SessionFileView[];
  error: string;
  revision: string;
  truncated: boolean;
}

interface StatusEntry {
  status: string;
  path: string;
  oldPath?: string;
}

interface StatusSnapshot {
  head: string;
  entries: StatusEntry[];
  revision: string;
}

interface Numstat {
  additions: number;
  deletions: number;
  binary: boolean;
}

const metadataInflight = createInflightCache<string, ChangesMetadata>();
const filesInflight = createInflightCache<string, FilesView>();
const hashInflight = createInflightCache<string, string>();
const fileHashCache = new Map<string, string>();

export function isInternalPath(path: string): boolean {
  return (
    path === INTERNAL_DIR ||
    path.startsWith(`${INTERNAL_DIR}/`) ||
    path === '.git' ||
    path.startsWith('.git/')
  );
}

function comparePaths(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function byteLength(text: string): number {
  return Buffer.byteLength(text, 'utf8');
}

function sliceBytes(text: string, maxBytes: number): string {
  if (byteLength(text) <= maxBytes) return text;
  return Buffer.from(text, 'utf8').subarray(0, maxBytes).toString('utf8');
}

async function git(path: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', ['-C', path, ...args], {
    timeout: GIT_TIMEOUT_MS,
    maxBuffer: GIT_MAX_BUFFER,
    env: {
      ...process.env,
      GIT_OPTIONAL_LOCKS: '0',
      GIT_TERMINAL_PROMPT: '0',
    },
  });
  return stdout;
}

async function isGit(path: string): Promise<boolean> {
  try {
    return (await git(path, ['rev-parse', '--is-inside-work-tree'])).trim() === 'true';
  } catch {
    return false;
  }
}

async function headOid(path: string): Promise<string> {
  try {
    return (await git(path, ['rev-parse', '--verify', '-q', 'HEAD'])).trim() || 'unborn';
  } catch {
    return 'unborn';
  }
}

async function statusEntries(path: string): Promise<StatusEntry[]> {
  const raw = await git(path, ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
  const tokens = raw.split('\0');
  const entries: StatusEntry[] = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index] ?? '';
    if (token.length < 4) continue;
    const status = token.slice(0, 2).trim() || '?';
    const entryPath = token.slice(3);
    let oldPath: string | undefined;
    if (
      token[0] === 'R' ||
      token[0] === 'C' ||
      token[1] === 'R' ||
      token[1] === 'C'
    ) {
      oldPath = tokens[index + 1];
      index += 1;
    }
    if (entryPath.length === 0 || isInternalPath(entryPath)) continue;
    entries.push({ status, path: entryPath, ...(oldPath === undefined ? {} : { oldPath }) });
  }
  return entries;
}

/** 文件修改时间（整数毫秒）；兼容缺失 mtimeNs 的 Electron asar 虚拟 stats。 */
export function fileUpdatedAt(info: {
  mtimeNs?: bigint;
  mtimeMs?: number | bigint;
}): number {
  if (typeof info.mtimeNs === 'bigint') {
    const ms = Math.trunc(Number(info.mtimeNs) / 1_000_000);
    if (Number.isSafeInteger(ms)) return ms;
  }
  const raw = info.mtimeMs;
  const ms = typeof raw === 'number' ? Math.trunc(raw) : typeof raw === 'bigint' ? Number(raw) : NaN;
  return Number.isSafeInteger(ms) ? ms : 0;
}

async function statSignature(path: string): Promise<string> {
  try {
    const info = await lstat(path, { bigint: true });
    return `${info.size}:${info.mtimeNs}:${info.ctimeNs}:${info.ino}:${info.mode}`;
  } catch {
    return 'missing';
  }
}

async function revisionFor(
  workspace: string,
  head: string,
  entries: StatusEntry[],
): Promise<string> {
  const ordered = [...entries].sort((left, right) => comparePaths(left.path, right.path));
  const signatures = await mapLimit(ordered, 16, (entry) =>
    statSignature(join(workspace, entry.path)),
  );
  const parts = [`${REVISION_PREFIX}:changes`, head];
  for (let index = 0; index < ordered.length; index += 1) {
    const entry = ordered[index] as StatusEntry;
    parts.push(`${entry.status}\0${entry.path}\0${entry.oldPath ?? ''}\0${signatures[index]}`);
  }
  return `${REVISION_PREFIX}:${createHash('sha256').update(parts.join('\0')).digest('hex')}`;
}

async function statusSnapshot(workspace: string): Promise<StatusSnapshot> {
  const head = await headOid(workspace);
  const entries = await statusEntries(workspace);
  const revision = await revisionFor(workspace, head, entries);
  return { head, entries, revision };
}

function isContained(workspaceReal: string, target: string): boolean {
  const relativeTarget = relative(workspaceReal, target);
  return (
    relativeTarget !== '..' &&
    !relativeTarget.startsWith(`..${sep}`) &&
    !isAbsolute(relativeTarget)
  );
}

async function workspaceFilePath(workspace: string, path: string): Promise<string | null> {
  try {
    const workspaceReal = await realpath(workspace);
    const target = resolve(workspaceReal, path);
    const targetReal = await realpath(target);
    if (!isContained(workspaceReal, targetReal)) return null;
    return targetReal;
  } catch {
    return null;
  }
}

async function readBounded(path: string, maxBytes: number): Promise<Buffer> {
  const handle = await open(path, 'r');
  try {
    const info = await handle.stat();
    const size = Math.min(Number(info.size), maxBytes);
    const buffer = Buffer.alloc(size);
    await handle.read(buffer, 0, size, 0);
    return buffer;
  } finally {
    await handle.close();
  }
}

function isBinaryBuffer(buffer: Buffer): boolean {
  if (buffer.includes(0)) return true;
  for (let trim = 0; trim <= 3 && trim <= buffer.length; trim += 1) {
    try {
      new TextDecoder('utf-8', { fatal: true }).decode(
        buffer.subarray(0, buffer.length - trim),
      );
      return false;
    } catch {
      // Retry after trimming a possibly split multi-byte suffix.
    }
  }
  return true;
}

async function fileSha256(path: string, signature: string): Promise<string> {
  const key = `${path}\0${signature}`;
  const cached = fileHashCache.get(key);
  if (cached !== undefined) return cached;
  const value = await hashInflight.run(key, async () => {
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(path)) {
      hash.update(chunk as Buffer);
    }
    return hash.digest('hex');
  });
  if (fileHashCache.size > 1024) fileHashCache.clear();
  fileHashCache.set(key, value);
  return value;
}

type ResolvedWorkspaceTarget =
  | { workspaceReal: string; targetReal: string }
  | { error: string };

async function resolveWorkspaceTarget(
  workspace: string,
  path: string,
): Promise<ResolvedWorkspaceTarget> {
  if (!isSafeRelativePath(path)) return { error: 'invalid path' };
  let workspaceReal: string;
  let targetReal: string;
  try {
    workspaceReal = await realpath(workspace);
    const target = resolve(workspaceReal, path);
    if (!isContained(workspaceReal, target)) {
      return { error: 'path escapes the workspace' };
    }
    targetReal = await realpath(target);
    if (!isContained(workspaceReal, targetReal)) {
      return { error: 'path escapes the workspace' };
    }
  } catch {
    return { error: 'file is not readable' };
  }
  return { workspaceReal, targetReal };
}

function newFileLineCount(content: string): number {
  if (content.length === 0) return 0;
  const normalized = content.endsWith('\n') ? content.slice(0, -1) : content;
  return normalized.split('\n').length;
}

function textDiff(
  path: string,
  content: string,
  binary: boolean,
): { diff: string; binary: boolean; truncated: boolean } {
  if (binary) return { diff: '', binary: true, truncated: false };
  if (byteLength(content) > MAX_DIFF_BYTES) {
    return { diff: sliceBytes(content, MAX_DIFF_BYTES), binary: false, truncated: true };
  }
  return { diff: content, binary: false, truncated: false };
}

/** Build a canonical new-file unified diff from already-capped file content. */
function newFileDiff(
  path: string,
  content: string,
  truncated: boolean,
): { diff: string; binary: boolean; truncated: boolean } {
  const lines =
    content.length === 0
      ? []
      : (content.endsWith('\n') ? content.slice(0, -1) : content).split('\n');
  const result = [
    `diff --git a/${path} b/${path}`,
    'new file mode 100644',
    '--- /dev/null',
    `+++ b/${path}`,
  ];
  if (lines.length > 0) {
    result.push(`@@ -0,0 +1${lines.length === 1 ? '' : `,${lines.length}`} @@`);
    for (const line of lines) result.push(`+${line}`);
    if (!truncated && !content.endsWith('\n')) {
      result.push('\\ No newline at end of file');
    }
  }
  return { diff: `${result.join('\n')}\n`, binary: false, truncated };
}

function isSafeRelativePath(path: string): boolean {
  if (path.length === 0 || path.includes('\0') || isAbsolute(path)) return false;
  if (/^[A-Za-z]:[\\/]/.test(path)) return false;
  const segments = path.split(/[\\/]+/);
  if (segments.some((segment) => segment === '..')) return false;
  if (segments.some((segment) => segment === INTERNAL_DIR || segment === '.git')) return false;
  return true;
}

function numstatMap(raw: string): Map<string, Numstat> {
  const map = new Map<string, Numstat>();
  const tokens = raw.split('\0');
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index] ?? '';
    if (token.length === 0) continue;
    const firstTab = token.indexOf('\t');
    if (firstTab < 0) continue;
    const secondTab = token.indexOf('\t', firstTab + 1);
    if (secondTab < 0) continue;
    const additionsText = token.slice(0, firstTab);
    const deletionsText = token.slice(firstTab + 1, secondTab);
    let path = token.slice(secondTab + 1);
    if (path.length === 0) {
      // Rename/copy records carry old and new paths as separate NUL tokens.
      index += 1;
      path = tokens[index + 1] ?? '';
      index += 1;
    }
    if (path.length === 0 || isInternalPath(path)) continue;
    const binary = additionsText === '-' || deletionsText === '-';
    map.set(path, {
      additions: binary ? 0 : Number.parseInt(additionsText, 10) || 0,
      deletions: binary ? 0 : Number.parseInt(deletionsText, 10) || 0,
      binary,
    });
  }
  return map;
}

async function diffForPath(workspace: string, head: string, path: string): Promise<string> {
  return await git(workspace, [
    'diff',
    head === 'unborn' ? '--cached' : 'HEAD',
    '--no-ext-diff',
    '--no-color',
    '--',
    path,
  ]);
}

async function untrackedChange(
  workspace: string,
  path: string,
): Promise<SessionChangeSummary> {
  const filePath = await workspaceFilePath(workspace, path);
  if (filePath === null) {
    return { path, status: 'untracked', additions: 0, deletions: 0, binary: false, truncated: false };
  }
  const info = await stat(filePath).catch(() => null);
  if (info === null || !info.isFile()) {
    return { path, status: 'untracked', additions: 0, deletions: 0, binary: false, truncated: false };
  }
  const truncated = info.size > MAX_FILE_BYTES;
  const content = await readBounded(filePath, MAX_FILE_BYTES).catch(() => null);
  if (content === null) {
    return { path, status: 'untracked', additions: 0, deletions: 0, binary: false, truncated };
  }
  if (content.includes(0)) {
    return { path, status: 'untracked', additions: 0, deletions: 0, binary: true, truncated };
  }
  return {
    path,
    status: 'untracked',
    additions: newFileLineCount(content.toString('utf8')),
    deletions: 0,
    binary: false,
    truncated,
  };
}

async function trackedChange(
  workspace: string,
  head: string,
  entry: StatusEntry,
  numstat: Map<string, Numstat>,
): Promise<SessionChangeSummary> {
  const known = numstat.get(entry.path);
  if (known !== undefined) {
    return { path: entry.path, status: entry.status, ...known, truncated: false };
  }
  try {
    const diff = await diffForPath(workspace, head, entry.path);
    const binary = diff.includes('Binary files');
    const counts = binary ? { additions: 0, removals: 0 } : diffContent(diff);
    return {
      path: entry.path,
      status: entry.status,
      additions: counts.additions,
      deletions: counts.removals,
      binary,
      truncated: false,
    };
  } catch {
    return { path: entry.path, status: entry.status, additions: 0, deletions: 0, binary: false, truncated: true };
  }
}

function capChanges(changes: SessionChangeSummary[]): {
  changes: SessionChangeSummary[];
  truncated: boolean;
} {
  const ordered = [...changes].sort((left, right) => comparePaths(left.path, right.path));
  const kept: SessionChangeSummary[] = [];
  let bytes = 0;
  for (const change of ordered) {
    if (kept.length >= MAX_CHANGES) break;
    bytes += byteLength(change.path) + 48;
    if (kept.length > 0 && bytes > MAX_TOTAL_METADATA_BYTES) break;
    kept.push(change);
  }
  return { changes: kept, truncated: kept.length < ordered.length };
}

async function buildMetadata(workspace: string, snapshot: StatusSnapshot): Promise<ChangesMetadata> {
  let raw = '';
  try {
    raw = await git(workspace, [
      'diff',
      '--numstat',
      '--no-renames',
      '-z',
      snapshot.head === 'unborn' ? '--cached' : 'HEAD',
    ]);
  } catch {
    // Fall back to per-file diffs when the aggregate numstat output is too large.
  }
  const numstat = numstatMap(raw);
  const changes = await mapLimit(snapshot.entries, 8, (entry) =>
    entry.status.startsWith('?')
      ? untrackedChange(workspace, entry.path)
      : trackedChange(workspace, snapshot.head, entry, numstat),
  );
  const capped = capChanges(changes);
  return { changes: capped.changes, revision: snapshot.revision, error: '', truncated: capped.truncated };
}

async function buildChangesMetadataUncached(
  workspace: string,
  knownRevision?: string,
): Promise<ChangesMetadata> {
  if (!(await isGit(workspace))) {
    return { changes: [], revision: '', error: 'workspace is not a git repository', truncated: false };
  }
  try {
    let snapshot = await statusSnapshot(workspace);
    if (
      knownRevision !== undefined &&
      knownRevision.length > 0 &&
      snapshot.revision === knownRevision
    ) {
      return {
        changes: [],
        revision: snapshot.revision,
        error: '',
        truncated: false,
        unchanged: true,
      };
    }
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const metadata = await buildMetadata(workspace, snapshot);
      const next = await statusSnapshot(workspace);
      if (next.revision === snapshot.revision) return metadata;
      snapshot = next;
    }
    const metadata = await buildMetadata(workspace, snapshot);
    return { ...metadata, revision: '' };
  } catch (error) {
    return {
      changes: [],
      revision: '',
      error: error instanceof Error ? error.message : String(error),
      truncated: false,
    };
  }
}

export async function probeChanges(workspace: string): Promise<ChangesProbe> {
  if (!(await isGit(workspace))) {
    return { count: 0, revision: '', error: 'workspace is not a git repository' };
  }
  try {
    const snapshot = await statusSnapshot(workspace);
    return { count: snapshot.entries.length, revision: snapshot.revision, error: '' };
  } catch (error) {
    return {
      count: 0,
      revision: '',
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export async function buildChangesMetadata(
  workspace: string,
  knownRevision?: string,
): Promise<ChangesMetadata> {
  if (knownRevision !== undefined && knownRevision.length > 0) {
    return await buildChangesMetadataUncached(workspace, knownRevision);
  }
  return await metadataInflight.run(resolve(workspace), () => buildChangesMetadataUncached(workspace));
}

export async function readChangeDiffContent(
  workspace: string,
  path: string,
  maxBytes = MAX_TRANSFER_DIFF_BYTES,
): Promise<ChangeDiffContent> {
  const empty: ChangeDiffContent = {
    path,
    data: Buffer.alloc(0),
    size: 0,
    binary: false,
    truncated: false,
    revision: '',
    error: '',
  };
  if (!isSafeRelativePath(path)) return { ...empty, error: 'invalid path' };
  if (!(await isGit(workspace))) {
    return { ...empty, error: 'workspace is not a git repository' };
  }
  const head = await headOid(workspace);
  const entries = await statusEntries(workspace);
  const entry = entries.find((candidate) => candidate.path === path);
  if (entry === undefined) {
    return { ...empty, error: 'path is not in the current change list' };
  }
  const revision = await revisionFor(workspace, head, entries);
  if (entry.status.startsWith('?')) {
    const resolved = await resolveWorkspaceTarget(workspace, path);
    if ('error' in resolved) {
      return {
        ...empty,
        revision,
        error:
          resolved.error === 'path escapes the workspace'
            ? 'file is not readable'
            : resolved.error,
      };
    }
    const info = await stat(resolved.targetReal).catch(() => null);
    if (info === null || !info.isFile()) {
      return { ...empty, revision, error: 'file is not readable' };
    }
    const size = info.size;
    const truncated = size > maxBytes;
    const content = await readBounded(resolved.targetReal, Math.min(size, maxBytes)).catch(
      () => null,
    );
    if (content === null) return { ...empty, revision, error: 'file is not readable' };
    const binary = isBinaryBuffer(content);
    if (binary) {
      return { ...empty, size, binary: true, truncated, revision };
    }
    const diff = newFileDiff(path, content.toString('utf8'), truncated);
    const data = Buffer.from(diff.diff, 'utf8');
    return {
      path,
      data,
      size: data.byteLength,
      binary: false,
      truncated,
      revision,
      error: '',
    };
  }
  try {
    const diff = await diffForPath(workspace, head, path);
    const binary = diff.includes('Binary files');
    if (binary) {
      return { ...empty, binary: true, revision, error: '' };
    }
    const data = Buffer.from(diff, 'utf8');
    if (data.byteLength > maxBytes) {
      return {
        path,
        data: data.subarray(0, maxBytes),
        size: data.byteLength,
        binary: false,
        truncated: true,
        revision,
        error: '',
      };
    }
    return {
      path,
      data,
      size: data.byteLength,
      binary: false,
      truncated: false,
      revision,
      error: '',
    };
  } catch (error) {
    return {
      ...empty,
      revision,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export async function inspectChangeDiff(
  workspace: string,
  path: string,
  transferMaxBytes?: number,
): Promise<ChangeDiffView> {
  const content = await readChangeDiffContent(workspace, path);
  const maxField = transferMaxBytes === undefined ? {} : { transferMaxBytes };
  const empty: ChangeDiffView = {
    path,
    diff: '',
    binary: false,
    truncated: false,
    error: content.error,
    revision: content.revision,
    size: content.size,
    sha256: '',
    transfer: false,
    ...maxField,
  };
  if (content.error.length > 0) return empty;
  if (content.binary) {
    // 二进制变更不生成文本 diff；手机端会按当前工作区文件内容中转预览。
    return { ...empty, binary: true, transfer: transferMaxBytes !== undefined };
  }
  const diff = content.data.toString('utf8');
  const truncated = content.truncated || byteLength(diff) > MAX_DIFF_BYTES;
  let sha256 = '';
  let transfer = false;
  if (
    transferMaxBytes !== undefined &&
    !content.truncated &&
    content.data.byteLength > MAX_DIFF_BYTES &&
    content.data.byteLength <= transferMaxBytes
  ) {
    sha256 = createHash('sha256').update(content.data).digest('hex');
    transfer = true;
  }
  return {
    path,
    diff: sliceBytes(diff, MAX_DIFF_BYTES),
    binary: false,
    truncated,
    error: '',
    revision: content.revision,
    size: content.size,
    sha256,
    transfer,
    ...maxField,
  };
}

export async function resolveWorkspaceFileForTransfer(
  workspace: string,
  path: string,
  maxBytes: number,
): Promise<WorkspaceFileTransfer> {
  const empty: WorkspaceFileTransfer = {
    path,
    filePath: '',
    size: 0,
    binary: false,
    sha256: '',
    error: '',
  };
  const resolved = await resolveWorkspaceTarget(workspace, path);
  if ('error' in resolved) return { ...empty, error: resolved.error };
  try {
    const info = await stat(resolved.targetReal);
    if (!info.isFile()) return { ...empty, error: 'path is not a regular file' };
    if (info.size > maxBytes) {
      return { ...empty, size: info.size, error: 'file exceeds transfer limit' };
    }
    const prefix = await readBounded(resolved.targetReal, MAX_FILE_CONTENT_BYTES);
    const signature = await statSignature(resolved.targetReal);
    return {
      path,
      filePath: resolved.targetReal,
      size: info.size,
      binary: isBinaryBuffer(prefix),
      sha256: await fileSha256(resolved.targetReal, signature),
      error: '',
    };
  } catch (error) {
    return {
      ...empty,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export interface WorkspaceImageView {
  path: string;
  data: Buffer;
  mimeType: string;
  size: number;
  error: string;
}

/**
 * 读取会话工作区内一张受支持图片的完整字节，供桌面端 Markdown 内嵌预览。
 * 路径作用域与符号链接校验复用 resolveWorkspaceTarget；只接受
 * PNG/JPEG/GIF/WebP/BMP，且单图不超过 maxBytes（默认 20 MiB）。
 */
export async function readWorkspaceImage(
  workspace: string,
  path: string,
  maxBytes = WORKSPACE_IMAGE_MAX_BYTES,
): Promise<WorkspaceImageView> {
  const empty: WorkspaceImageView = {
    path,
    data: Buffer.alloc(0),
    mimeType: '',
    size: 0,
    error: '',
  };
  const resolved = await resolveWorkspaceTarget(workspace, path);
  if ('error' in resolved) return { ...empty, error: resolved.error };
  const mimeType = workspaceImageMimeType(path);
  if (mimeType === null) return { ...empty, error: 'unsupported image type' };
  try {
    const info = await stat(resolved.targetReal);
    if (!info.isFile()) return { ...empty, error: 'path is not a regular file' };
    if (info.size > maxBytes) {
      return { ...empty, size: info.size, error: 'image exceeds size limit' };
    }
    const data = await readBounded(resolved.targetReal, maxBytes);
    if (data.byteLength !== info.size) {
      return { ...empty, size: info.size, error: 'file changed while reading' };
    }
    return { path, data, mimeType, size: info.size, error: '' };
  } catch (error) {
    return {
      ...empty,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export interface WorkspaceMediaSource {
  path: string;
  /** 解析并校验后的真实文件路径。 */
  filePath: string;
  mimeType: string;
  size: number;
  kind: 'image' | 'video';
}

/**
 * 解析会话工作区内可流式预览的图片或视频路径。路径作用域与符号链接
 * 校验复用 resolveWorkspaceTarget；不读取内容，供本地 HTTP 媒体路由使用。
 */
export async function resolveWorkspaceMedia(
  workspace: string,
  path: string,
): Promise<WorkspaceMediaSource | { error: string }> {
  const resolved = await resolveWorkspaceTarget(workspace, path);
  if ('error' in resolved) return { error: resolved.error };
  const media = workspaceMediaType(path);
  if (media === null) return { error: 'unsupported media type' };
  try {
    const info = await stat(resolved.targetReal);
    if (!info.isFile()) return { error: 'path is not a regular file' };
    return {
      path,
      filePath: resolved.targetReal,
      mimeType: media.mimeType,
      size: info.size,
      kind: media.kind,
    };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

export async function readWorkspaceFile(
  workspace: string,
  path: string,
  transferMaxBytes?: number,
): Promise<WorkspaceFileView> {
  const maxField = transferMaxBytes === undefined ? {} : { transferMaxBytes };
  const empty: WorkspaceFileView = {
    path,
    content: '',
    size: 0,
    binary: false,
    truncated: false,
    error: '',
    sha256: '',
    transfer: false,
    ...maxField,
  };
  const resolved = await resolveWorkspaceTarget(workspace, path);
  if ('error' in resolved) return { ...empty, error: resolved.error };
  try {
    const info = await stat(resolved.targetReal);
    if (!info.isFile()) {
      return {
        ...empty,
        error: info.isDirectory() ? 'path is a directory' : 'path is not a regular file',
      };
    }
    const size = info.size;
    const truncated = size > MAX_FILE_CONTENT_BYTES;
    const content = await readBounded(resolved.targetReal, MAX_FILE_CONTENT_BYTES);
    const binary = isBinaryBuffer(content);
    let sha256 = '';
    let transfer = false;
    if (
      transferMaxBytes !== undefined &&
      (binary || truncated) &&
      size <= transferMaxBytes
    ) {
      sha256 = await fileSha256(
        resolved.targetReal,
        await statSignature(resolved.targetReal),
      );
      transfer = true;
    }
    return {
      path,
      content: binary ? '' : content.toString('utf8'),
      size,
      binary,
      truncated,
      error: '',
      sha256,
      transfer,
      ...maxField,
    };
  } catch (error) {
    return {
      ...empty,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export async function inspectChanges(workspace: string): Promise<{
  changes: SessionChangeView[];
  error: string;
}> {
  if (!(await isGit(workspace))) {
    return { changes: [], error: 'workspace is not a git repository' };
  }
  const head = await headOid(workspace);
  const entries = await statusEntries(workspace);
  const changes = await mapLimit(
    entries,
    8,
    async (entry): Promise<SessionChangeView> => {
      try {
        if (entry.status.startsWith('?')) {
          const filePath = await workspaceFilePath(workspace, entry.path);
          const info = filePath === null ? null : await stat(filePath).catch(() => null);
          if (filePath === null || info === null || !info.isFile()) {
            return { path: entry.path, status: 'untracked', diff: '', binary: false, truncated: false };
          }
          const truncated = info.size > MAX_FILE_BYTES;
          const buffer = await readBounded(filePath, MAX_FILE_BYTES).catch(() => null);
          if (buffer === null) {
            return { path: entry.path, status: 'untracked', diff: '', binary: false, truncated };
          }
          if (buffer.includes(0)) {
            return { path: entry.path, status: 'untracked', diff: '', binary: true, truncated };
          }
          return {
            path: entry.path,
            status: 'untracked',
            ...newFileDiff(entry.path, buffer.toString('utf8'), truncated),
          };
        }
        const diff = await diffForPath(workspace, head, entry.path).catch(() => '');
        const binary = diff.includes('Binary files');
        return { path: entry.path, status: entry.status, ...textDiff(entry.path, diff, binary) };
      } catch {
        return { path: entry.path, status: entry.status, diff: '', binary: false, truncated: false };
      }
    },
  );
  return { changes, error: '' };
}

async function inspectFilesUncached(workspace: string, maxFiles: number): Promise<FilesView> {
  const files: SessionFileView[] = [];
  const signatures: string[] = [];
  let truncated = false;
  try {
    // Breadth-first so shallow project files claim the budget before deep
    // dependency trees. Entries are sorted for a deterministic truncation set.
    const queue: string[] = [workspace];
    while (queue.length > 0 && !truncated) {
      const directory = queue.shift() ?? '';
      const entries = await readdir(directory, { withFileTypes: true });
      entries.sort((left, right) => comparePaths(left.name, right.name));
      for (const item of entries) {
        if (item.isDirectory() && IGNORED_DIRECTORIES.has(item.name)) continue;
        if (files.length >= maxFiles) {
          truncated = true;
          break;
        }
        const path = join(directory, item.name);
        if (item.isDirectory()) {
          queue.push(path);
          continue;
        }
        if (!item.isFile()) continue;
        const info = await stat(path, { bigint: true });
        const relativePath = relative(workspace, path).split(sep).join('/');
        files.push({
          path: relativePath,
          size: Number(info.size),
          updatedAt: fileUpdatedAt(info),
        });
        signatures.push(
          `${relativePath}\0${info.size}\0${info.mtimeNs}\0${info.ctimeNs}\0${info.ino}`,
        );
      }
    }
    const ordered = files
      .map((file, index) => ({ file, signature: signatures[index] ?? '' }))
      .sort((left, right) => comparePaths(left.file.path, right.file.path));
    const revision = `${REVISION_PREFIX}:${createHash('sha256')
      .update([`${REVISION_PREFIX}:files`, ...ordered.map((entry) => entry.signature)].join('\0'))
      .digest('hex')}`;
    return { files: ordered.map((entry) => entry.file), error: '', revision, truncated };
  } catch (error) {
    return {
      files,
      error: error instanceof Error ? error.message : String(error),
      revision: '',
      truncated,
    };
  }
}

export async function inspectFiles(
  workspace: string,
  options: { maxFiles?: number } = {},
): Promise<FilesView> {
  const maxFiles = options.maxFiles ?? MAX_FILES;
  return await filesInflight.run(resolve(workspace), () =>
    inspectFilesUncached(workspace, maxFiles),
  );
}

export interface DirectoryEntryView {
  path: string;
  name: string;
  directory: boolean;
  size: number;
  updatedAt: number;
}

export interface DirectoryView {
  entries: DirectoryEntryView[];
  error: string;
  revision: string;
  hasMore: boolean;
  nextAfter: string;
}

async function resolveWorkspaceDirectory(
  workspace: string,
  relativeDir: string,
): Promise<{ workspaceReal: string; directoryReal: string } | { error: string }> {
  if (relativeDir.length === 0) {
    try {
      const workspaceReal = await realpath(workspace);
      const info = await stat(workspaceReal);
      if (!info.isDirectory()) return { error: 'not a directory' };
      return { workspaceReal, directoryReal: workspaceReal };
    } catch {
      return { error: 'directory is not readable' };
    }
  }
  if (relativeDir.split(/[\\/]+/).some((segment) => IGNORED_DIRECTORIES.has(segment))) {
    return { error: 'invalid path' };
  }
  const resolved = await resolveWorkspaceTarget(workspace, relativeDir);
  if ('error' in resolved) return resolved;
  try {
    const info = await stat(resolved.targetReal);
    if (!info.isDirectory()) return { error: 'not a directory' };
  } catch {
    return { error: 'directory is not readable' };
  }
  return { workspaceReal: resolved.workspaceReal, directoryReal: resolved.targetReal };
}

async function inspectDirectoryUncached(
  workspace: string,
  relativeDir: string,
  options: { limit?: number; after?: string },
): Promise<DirectoryView> {
  const resolved = await resolveWorkspaceDirectory(workspace, relativeDir);
  if ('error' in resolved) {
    return { entries: [], error: resolved.error, revision: '', hasMore: false, nextAfter: '' };
  }
  try {
    const dirents = await readdir(resolved.directoryReal, { withFileTypes: true });
    const items = dirents
      .filter((item) => !IGNORED_DIRECTORIES.has(item.name))
      .filter((item) => !item.isSymbolicLink())
      .filter((item) => item.isDirectory() || item.isFile())
      .sort((left, right) => {
        const leftIsDir = left.isDirectory();
        const rightIsDir = right.isDirectory();
        if (leftIsDir !== rightIsDir) return leftIsDir ? -1 : 1;
        return comparePaths(left.name, right.name);
      });
    const normalizedDir = relative(resolved.workspaceReal, resolved.directoryReal)
      .split(sep)
      .join('/');
    const after = options.after ?? '';
    const limit = Math.min(
      Math.max(1, Math.trunc(options.limit ?? DEFAULT_DIR_PAGE_SIZE)),
      MAX_DIR_PAGE_SIZE,
    );
    let start = 0;
    if (after.length > 0) {
      const exact = items.findIndex((item) => item.name === after);
      if (exact >= 0) {
        start = exact + 1;
      } else {
        const next = items.findIndex((item) => comparePaths(item.name, after) > 0);
        start = next < 0 ? items.length : next;
      }
    }
    const page = items.slice(start, start + limit);
    const hasMore = start + page.length < items.length;
    const nextAfter = hasMore && page.length > 0 ? (page[page.length - 1] as { name: string }).name : '';
    // A first-page response also computes the directory revision, which needs
    // the signature of every direct child. Later pages only stat the page.
    const statsToRead = after.length === 0 ? items : page;
    const stats = await mapLimit(statsToRead, 32, async (item) => {
      try {
        return {
          item,
          info: await lstat(join(resolved.directoryReal, item.name), { bigint: true }),
        };
      } catch {
        return null;
      }
    });
    let revision = '';
    if (after.length === 0) {
      const parts = [`${REVISION_PREFIX}:dir`, normalizedDir];
      for (const entry of stats) {
        if (entry === null) continue;
        const { item, info } = entry;
        parts.push(
          `${item.isDirectory() ? 'd' : 'f'}\0${item.name}\0${info.size}\0${info.mtimeNs}\0${info.ctimeNs}\0${info.ino}`,
        );
      }
      revision = `${REVISION_PREFIX}:dir:${createHash('sha256')
        .update(parts.join('\0'))
        .digest('hex')}`;
    }
    const statsByName = new Map(
      stats.flatMap((entry) => (entry === null ? [] : [[entry.item.name, entry.info] as const])),
    );
    const entries: DirectoryEntryView[] = [];
    for (const item of page) {
      const info = statsByName.get(item.name);
      if (info === undefined) continue;
      entries.push({
        path: relative(resolved.workspaceReal, join(resolved.directoryReal, item.name))
          .split(sep)
          .join('/'),
        name: item.name,
        directory: item.isDirectory(),
        size: item.isDirectory() ? 0 : Number(info.size),
        updatedAt: item.isDirectory() ? 0 : fileUpdatedAt(info),
      });
    }
    return { entries, error: '', revision, hasMore, nextAfter };
  } catch (error) {
    return {
      entries: [],
      error: error instanceof Error ? error.message : String(error),
      revision: '',
      hasMore: false,
      nextAfter: '',
    };
  }
}

const directoryInflight = createInflightCache<string, DirectoryView>();

export async function inspectDirectory(
  workspace: string,
  relativeDir: string,
  options: { limit?: number; after?: string } = {},
): Promise<DirectoryView> {
  const normalized = relativeDir.replace(/\/+$/g, '');
  const key = [
    resolve(workspace),
    normalized,
    String(options.limit ?? DEFAULT_DIR_PAGE_SIZE),
    options.after ?? '',
  ].join('\0');
  return await directoryInflight.run(key, () =>
    inspectDirectoryUncached(workspace, normalized, options),
  );
}
