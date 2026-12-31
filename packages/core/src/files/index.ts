export interface FileTreeFolder<T extends { path: string }> {
  kind: 'folder';
  name: string;
  path: string;
  children: Array<FileTreeNode<T>>;
}

export interface FileTreeFile<T extends { path: string }> {
  kind: 'file';
  name: string;
  path: string;
  file: T;
}

export type FileTreeNode<T extends { path: string }> = FileTreeFolder<T> | FileTreeFile<T>;

/** Group workspace-relative POSIX paths into a folder tree. */
export function buildFileTree<T extends { path: string }>(
  files: readonly T[],
): Array<FileTreeNode<T>> {
  const roots: Array<FileTreeNode<T>> = [];
  const folders = new Map<string, FileTreeFolder<T>>();
  const seen = new Set<string>();

  for (const file of files) {
    if (seen.has(file.path)) continue;
    seen.add(file.path);
    const parts = file.path.split('/').filter((part) => part.length > 0);
    const name = parts[parts.length - 1];
    if (name === undefined) continue;

    let level = roots;
    let prefix = '';
    for (const part of parts.slice(0, -1)) {
      prefix = prefix.length === 0 ? part : `${prefix}/${part}`;
      let folder = folders.get(prefix);
      if (folder === undefined) {
        folder = { kind: 'folder', name: part, path: prefix, children: [] };
        folders.set(prefix, folder);
        level.push(folder);
      }
      level = folder.children;
    }
    level.push({ kind: 'file', name, path: file.path, file });
  }

  sortTree(roots);
  return roots;
}

function sortTree<T extends { path: string }>(nodes: Array<FileTreeNode<T>>): void {
  nodes.sort((left, right) => {
    if (left.kind !== right.kind) return left.kind === 'folder' ? -1 : 1;
    if (left.name < right.name) return -1;
    if (left.name > right.name) return 1;
    return 0;
  });
  for (const node of nodes) {
    if (node.kind === 'folder') sortTree(node.children);
  }
}

/** All folder paths implied by a file list, used to prune expansion state. */
export function collectFolderPaths(files: readonly { path: string }[]): Set<string> {
  const paths = new Set<string>();
  for (const file of files) {
    const parts = file.path.split('/').filter((part) => part.length > 0);
    let prefix = '';
    for (const part of parts.slice(0, -1)) {
      prefix = prefix.length === 0 ? part : `${prefix}/${part}`;
      paths.add(prefix);
    }
  }
  return paths;
}

const MARKDOWN_EXTENSIONS = new Set(['md', 'markdown']);

function fileExtension(path: string): string {
  return path.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? '';
}

/** 是否为可渲染 Markdown 预览的文件（.md/.markdown，大小写不敏感）。 */
export function isMarkdownPath(path: string): boolean {
  return MARKDOWN_EXTENSIONS.has(fileExtension(path));
}

const HTML_EXTENSIONS = new Set(['html', 'htm']);

/** 是否为 HTML 产物（.html/.htm，大小写不敏感）。 */
export function isHtmlPath(path: string): boolean {
  return HTML_EXTENSIONS.has(fileExtension(path));
}

const WORKSPACE_IMAGE_MIME_TYPES: Readonly<Record<string, string>> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
};

const WORKSPACE_VIDEO_MIME_TYPES: Readonly<Record<string, string>> = {
  mp4: 'video/mp4',
  m4v: 'video/x-m4v',
  mov: 'video/quicktime',
};

/** Markdown 内嵌工作区图片的单图字节上限：20 MiB。 */
export const WORKSPACE_IMAGE_MAX_BYTES = 20 * 1024 * 1024;

/** 可内嵌图片的 MIME；SVG/HEIC 等不支持内嵌时返回 null。 */
export function workspaceImageMimeType(path: string): string | null {
  return WORKSPACE_IMAGE_MIME_TYPES[fileExtension(path)] ?? null;
}

/** 可预览视频的 MIME；其他视频容器返回 null。 */
export function workspaceVideoMimeType(path: string): string | null {
  return WORKSPACE_VIDEO_MIME_TYPES[fileExtension(path)] ?? null;
}

export type WorkspaceMediaKind = 'image' | 'video';

export interface WorkspaceMediaType {
  kind: WorkspaceMediaKind;
  mimeType: string;
}

/** 工作区可预览媒体的类型；不支持时返回 null。 */
export function workspaceMediaType(path: string): WorkspaceMediaType | null {
  const image = workspaceImageMimeType(path);
  if (image !== null) return { kind: 'image', mimeType: image };
  const video = workspaceVideoMimeType(path);
  if (video !== null) return { kind: 'video', mimeType: video };
  return null;
}

export interface ResolvedWorkspaceImageSource {
  /** 归一化后的工作区相对 POSIX 路径。 */
  path: string;
  mimeType: string;
}

const SCHEME_PATTERN = /^[a-z][a-z0-9+.-]*:/i;

/** Format an already decoded workspace entry using the computer's path separators. */
export function workspaceFileAddress(
  projectPath: string | undefined,
  path: string,
): string | null {
  if (
    path.includes('\\') || path.includes('\0') || SCHEME_PATTERN.test(path) ||
    path.split('/').some((part) => !part || part === '.' || part === '..' || /^\.(git|agentgo)$/i.test(part))
  ) return null;

  if (!projectPath) return path;
  if (projectPath.includes('\0')) return null;
  if (/^[a-z]:[\\/]/i.test(projectPath) || projectPath.startsWith('\\\\')) {
    const root = projectPath.replaceAll('/', '\\').replace(/\\+$/, '');
    return root + '\\' + path.replaceAll('/', '\\');
  }
  if (!projectPath.startsWith('/')) return path;
  return projectPath.replace(/\/+$/, '') + '/' + path;
}

/** Keep a path with spaces together without adding unbalanced backticks. */
export function formatComposerFilePath(path: string): string {
  return /\s/.test(path) && !path.includes('`') ? `\`${path}\`` : path;
}

function decodeURIComponentSafe(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

/**
 * 把 Markdown 中的图片 src 解析为工作区相对路径。
 * 只接受工作区内的 PNG/JPEG/GIF/WebP/BMP；远程、data、反斜杠/UNC、
 * 越界路径与内部目录一律返回 null，由调用方回退为替代文本。
 */
export function resolveWorkspaceImageSource(
  markdownPath: string,
  src: string,
): ResolvedWorkspaceImageSource | null {
  const trimmed = src.trim();
  if (trimmed.length === 0) return null;
  const end = trimmed.search(/[?#]/);
  const withoutQuery = end === -1 ? trimmed : trimmed.slice(0, end);
  if (withoutQuery.length === 0) return null;
  const decoded = decodeURIComponentSafe(withoutQuery);
  if (decoded === null) return null;
  if (decoded.includes('\0') || decoded.includes('\\')) return null;
  if (SCHEME_PATTERN.test(decoded) || decoded.startsWith('//')) return null;

  const rootRelative = decoded.startsWith('/');
  const parts = rootRelative
    ? []
    : markdownPath.split('/').slice(0, -1).filter((part) => part.length > 0);
  for (const segment of decoded.split('/')) {
    if (segment.length === 0 || segment === '.') continue;
    if (segment === '..') {
      if (parts.length === 0) return null;
      parts.pop();
      continue;
    }
    parts.push(segment);
  }
  if (parts.length === 0) return null;
  if (
    parts.some((part) => {
      const lower = part.toLowerCase();
      return lower === '.git' || lower === '.agentgo';
    })
  ) {
    return null;
  }
  const path = parts.join('/');
  const mimeType = workspaceImageMimeType(path);
  if (mimeType === null) return null;
  return { path, mimeType };
}

/**
 * Resolve a Markdown image src from a chat message to a workspace path.
 * Chat messages have no base file: file:// URLs and absolute paths are
 * mapped through the session project path; relative paths and leading
 * `/` paths resolve from the workspace root. file:// URLs outside the
 * workspace are rejected instead of being reinterpreted.
 */
export function resolveChatImageSource(
  projectPath: string | undefined,
  src: string,
): ResolvedWorkspaceImageSource | null {
  const trimmed = src.trim();
  if (trimmed.length === 0) return null;
  const fileUrl = /^file:\/\//i.test(trimmed);
  const absolute = decodeLocalFileHref(trimmed);
  if (absolute !== null) {
    const relative = toWorkspaceRelativePath(projectPath, absolute);
    if (relative !== null) return resolveWorkspaceImageSource('', relative);
    if (fileUrl) return null;
  }
  return resolveWorkspaceImageSource('', trimmed);
}

const SIZE_UNITS = ['B', 'KB', 'MB', 'GB'] as const;

/**
 * 把字节数格式化为人类可读大小：1024 进制，B 为整数，
 * 非 B 单位小于 10 时最多保留 1 位小数，其余取整。
 */
export function formatFileSize(size: number): string {
  const bytes = Number.isFinite(size) && size > 0 ? Math.floor(size) : 0;
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < SIZE_UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  if (unit === 0) return `${Math.round(value)} B`;
  const precise = Math.round(value * 10) / 10;
  const text =
    precise < 10
      ? precise.toFixed(1).replace(/\.0$/, '')
      : String(Math.round(value));
  return `${text} ${SIZE_UNITS[unit]}`;
}

/** Extensions eligible for plain-text path detection in chat messages. */
const LOCAL_FILE_EXTENSIONS = new Set([
  'mp4', 'm4v', 'mov', 'webm', 'mkv', 'avi',
  'mp3', 'm4a', 'wav', 'ogg', 'flac',
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'heic',
  'pdf', 'docx', 'xlsx', 'pptx', 'md', 'markdown', 'txt', 'json', 'jsonl', 'csv', 'log', 'html', 'htm',
  'css', 'mjs', 'xml', 'mdx', 'tsv', 'sql', 'vue', 'svelte',
  'ts', 'tsx', 'js', 'jsx', 'go', 'py', 'rs', 'yaml', 'yml', 'toml', 'sh', 'zip',
]);

/** A chat paragraph split into plain text and local file path segments. */
export type LocalFileTextSegment =
  | { kind: 'text'; text: string }
  | { kind: 'path'; path: string };

/**
 * Decode a local file reference: absolute POSIX path or file:// URL.
 * Returns null for external URLs and malformed values.
 */
export function decodeLocalFileHref(href: string): string | null {
  const value = href.trim();
  if (/^file:\/\//i.test(value)) {
    let rest = value.slice('file://'.length);
    if (rest.startsWith('localhost/')) rest = rest.slice('localhost'.length);
    if (!rest.startsWith('/')) return null;
    try {
      return decodeURIComponent(rest);
    } catch {
      return rest;
    }
  }
  if (!value.startsWith('/') || value.startsWith('//')) return null;
  // Markdown link destinations are percent-encoded (CJK paths included);
  // decode them so the path matches the workspace on disk.
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** Resolve `.`/`..` and duplicate slashes for workspace boundary checks. */
function normalizeAbsolutePath(value: string): string {
  const parts = value.replaceAll('\\', '/').split('/');
  const stack: string[] = [];
  for (const part of parts) {
    if (part.length === 0 || part === '.') continue;
    if (part === '..') {
      if (stack.length > 0) stack.pop();
      continue;
    }
    stack.push(part);
  }
  return `/${stack.join('/')}`;
}

/**
 * Convert an absolute file path into a workspace-relative POSIX path.
 * Returns null when the workspace is unknown or the target escapes it.
 */
export function toWorkspaceRelativePath(
  projectPath: string | undefined,
  absolutePath: string,
): string | null {
  if (projectPath === undefined || projectPath.length === 0) return null;
  const root = normalizeAbsolutePath(projectPath);
  const target = normalizeAbsolutePath(absolutePath);
  if (root === '/' || target === root) return null;
  const prefix = `${root}/`;
  if (!target.startsWith(prefix)) return null;
  const relative = target.slice(prefix.length);
  if (relative.length === 0) return null;
  return relative.split('/').some((part) => part.length === 0 || part === '..')
    ? null
    : relative;
}

/**
 * Resolve a local file Markdown link from a chat message to a workspace-relative
 * POSIX path. Chat messages have no base file: file:// URLs and absolute paths
 * are mapped through the session project path, while relative paths resolve
 * from the workspace root and decode Markdown URL encoding. Returns null for
 * missing project paths, external/unsafe links, internal directories, malformed
 * encodings, or paths that escape the workspace.
 */
export function resolveChatLocalFileHref(
  projectPath: string | undefined,
  href: string,
): string | null {
  if (projectPath === undefined || projectPath.trim().length === 0) return null;
  const trimmed = href.trim();
  if (trimmed.length === 0) return null;
  const end = trimmed.search(/[?#]/);
  const withoutQuery = end === -1 ? trimmed : trimmed.slice(0, end);
  if (withoutQuery.length === 0) return null;
  const fileUrl = /^file:\/\//i.test(withoutQuery);
  const absolute = decodeLocalFileHref(withoutQuery);
  if (absolute !== null) {
    return toWorkspaceRelativePath(projectPath, absolute);
  }
  if (fileUrl) return null;
  const decoded = decodeURIComponentSafe(withoutQuery);
  if (decoded === null) return null;
  if (
    decoded.includes('\0') ||
    decoded.includes('\\') ||
    decoded.startsWith('/') ||
    SCHEME_PATTERN.test(decoded)
  ) {
    return null;
  }
  const parts: string[] = [];
  for (const segment of decoded.split('/')) {
    if (segment.length === 0 || segment === '.') continue;
    if (segment === '..') {
      if (parts.length === 0) return null;
      parts.pop();
      continue;
    }
    parts.push(segment);
  }
  if (parts.length === 0) return null;
  if (
    parts.some((part) => {
      const lower = part.toLowerCase();
      return lower === '.git' || lower === '.agentgo';
    })
  ) {
    return null;
  }
  return parts.join('/');
}

function isDetectableLocalPath(value: string): boolean {
  if (!value.startsWith('/') || value.startsWith('//') || value.includes('://')) {
    return false;
  }
  const name = value.slice(value.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  if (dot <= 0 || dot === name.length - 1) return false;
  return LOCAL_FILE_EXTENSIONS.has(name.slice(dot + 1).toLowerCase());
}

const TRAILING_PATH_PUNCTUATION = /[，。；：、！？,.;:!?)）\]】」』"'`]+$/;
const LOCAL_PATH_PATTERN = /(^|[\s(（【「：:，,。；;、])(\/[^\s<>"'`）)】」，。；：、！？,;]+)/g;

/**
 * Split a plain chat paragraph into text and local absolute file paths.
 * Code blocks/inline code are not passed here by renderers. Detection is
 * intentionally conservative: absolute path + known file extension.
 */
export function splitLocalFilePaths(text: string): LocalFileTextSegment[] {
  if (text.length === 0) return [];
  if (!text.includes('/')) return [{ kind: 'text', text }];
  const segments: LocalFileTextSegment[] = [];
  let cursor = 0;
  for (const match of text.matchAll(LOCAL_PATH_PATTERN)) {
    const index = match.index ?? 0;
    const boundary = match[1] ?? '';
    const raw = match[2] ?? '';
    const path = raw.replace(TRAILING_PATH_PUNCTUATION, '');
    if (!isDetectableLocalPath(path)) continue;
    const pathStart = index + boundary.length;
    if (pathStart > cursor) {
      segments.push({ kind: 'text', text: text.slice(cursor, pathStart) });
    }
    segments.push({ kind: 'path', path });
    cursor = pathStart + path.length;
  }
  if (cursor < text.length) {
    segments.push({ kind: 'text', text: text.slice(cursor) });
  }
  return segments;
}


/** Every ancestor folder path of a workspace-relative POSIX path, outermost first. */
export function folderAncestors(path: string): string[] {
  const folders: string[] = [];
  let prefix = '';
  for (const part of path.split('/')) {
    if (part.length === 0) continue;
    prefix = prefix.length === 0 ? part : `${prefix}/${part}`;
    folders.push(prefix);
  }
  return folders;
}

/** Deterministic lexicographic path order used by workspace lists. */
export function comparePaths(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

export interface FileRevisionFields {
  size: number;
  updatedAt: number;
}

/** Cache key for a file entry's size/update revision. */
export function fileRevisionKey(file: FileRevisionFields | undefined): string {
  return file === undefined ? '' : `${file.size}:${file.updatedAt}`;
}
