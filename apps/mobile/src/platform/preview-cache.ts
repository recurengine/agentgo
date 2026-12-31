import { Buffer } from 'buffer';
import { Platform } from 'react-native';
import * as Sharing from 'expo-sharing';
import { normalizeDocumentMime } from '@agentgo/core/attachments';
import { Directory, File, FileMode, Paths } from 'expo-file-system';
import { PREVIEW_CACHE_DEFAULT_MAX_BYTES } from '@agentgo/core/mobile';
import { cacheLog } from './logging/index.js';
import { messages as zh, type Messages } from '@agentgo/i18n';

export type PreviewContentKind = 'file' | 'diff';

export interface PreviewScope {
  computerId: string;
  sessionId: string;
  kind: PreviewContentKind;
  path: string;
  size?: number;
  updatedAt?: number;
  revision?: string;
  /** 内联 Markdown 图片使用内容 SHA-256 作为额外作用域维度。 */
  sha256?: string;
}

export interface PreviewEntryMeta {
  sha256: string;
  size: number;
  binary: boolean;
  originalName: string;
  mimeType: string;
  fileName: string;
}

export interface PreviewThumbnail {
  fileUri: string;
  size: number;
  width: number;
  height: number;
}

export interface PreviewCacheEntry extends PreviewEntryMeta {
  lastAccess: number;
  fileUri: string;
  /** Cached thumbnail for chat display, keyed to the same content hash. */
  thumb?: PreviewThumbnail;
}

interface StoredThumb {
  fileName: string;
  size: number;
  width: number;
  height: number;
}

interface StoredEntry {
  size: number;
  binary: boolean;
  originalName: string;
  mimeType: string;
  fileName: string;
  lastAccess: number;
  thumb?: StoredThumb;
}

interface CacheIndex {
  scopes: Record<string, string>;
  entries: Record<string, StoredEntry>;
}

export interface PreviewCacheOptions {
  root?: Directory;
  maxBytes?: number;
  now?: () => number;
  messages?: Messages;
}

const CACHE_DIR_NAME = 'agentgo-preview-cache';
const TMP_DIR_NAME = '.tmp';
const INDEX_NAME = 'index.json';
const SHARE_DIR_NAME = 'agentgo-file-exports';
const SHARE_TTL_MS = 24 * 60 * 60 * 1000;

// Android recipients can read the granted URI after the chooser returns.
// Keep independent cache copies until a later launch or share.
function clearExpiredExports(now: number): void {
  try {
    const root = new Directory(Paths.cache, SHARE_DIR_NAME);
    if (!root.exists) return;
    for (const child of root.list()) {
      const createdAt = Number(child.name.split('-')[0]);
      if (child instanceof Directory && createdAt < now - SHARE_TTL_MS) child.delete();
    }
  } catch {
    // OS cache eviction may race cleanup.
  }
}

export function scopeKey(scope: PreviewScope): string {
  if (scope.kind === 'file') {
    const key: Array<string | number> = [
      'file',
      scope.computerId,
      scope.sessionId,
      scope.path,
      scope.size ?? 0,
      scope.updatedAt ?? 0,
    ];
    if (scope.sha256 !== undefined && scope.sha256.length > 0) {
      key.push(scope.sha256);
    }
    return JSON.stringify(key);
  }
  return JSON.stringify([
    'diff',
    scope.computerId,
    scope.sessionId,
    scope.path,
    scope.revision ?? '',
  ]);
}

export function normalizeCacheMaxBytes(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? value
    : PREVIEW_CACHE_DEFAULT_MAX_BYTES;
}

export function formatCacheBytes(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${bytes / 1024 ** 3} GB`;
  if (bytes >= 1024 ** 2) return `${bytes / 1024 ** 2} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}

function fileExtension(name: string): string {
  return name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? '';
}

const IN_APP_IMAGE_EXTENSIONS = new Set([
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'bmp',
]);

const IN_APP_VIDEO_EXTENSIONS = new Set(['mp4', 'm4v', 'mov']);

/** 能否用 React Native Image 直接在应用内解码；SVG/HEIC 仍走系统预览。 */
export function isInAppImageName(name: string): boolean {
  return IN_APP_IMAGE_EXTENSIONS.has(fileExtension(name));
}

/** 能否用 expo-video 直接在应用内播放；WebM/MKV/AVI 仍走系统预览。 */
export function isInAppVideoName(name: string): boolean {
  return IN_APP_VIDEO_EXTENSIONS.has(fileExtension(name));
}

/** 是否属于应用内可直接渲染的媒体。 */
export function isInAppMediaName(name: string): boolean {
  return isInAppImageName(name) || isInAppVideoName(name);
}

export function mimeTypeForName(name: string): string {
  const extension = fileExtension(name);
  switch (extension) {
    case 'png':
      return 'image/png';
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg';
    case 'gif':
      return 'image/gif';
    case 'webp':
      return 'image/webp';
    case 'bmp':
      return 'image/bmp';
    case 'svg':
      return 'image/svg+xml';
    case 'log':
      return 'text/plain';
    case 'json':
      return 'application/json';
    case 'html':
      return 'text/html';
    case 'css':
      return 'text/css';
    case 'js':
    case 'mjs':
    case 'cjs':
      return 'text/javascript';
    case 'ts':
    case 'tsx':
      return 'text/typescript';
    case 'xml':
      return 'application/xml';
    case 'zip':
      return 'application/zip';
    case 'mp4':
    case 'm4v':
      return 'video/mp4';
    case 'mov':
      return 'video/quicktime';
    case 'webm':
      return 'video/webm';
    case 'mkv':
      return 'video/x-matroska';
    case 'avi':
      return 'video/x-msvideo';
    case 'mp3':
      return 'audio/mpeg';
    case 'm4a':
      return 'audio/mp4';
    case 'wav':
      return 'audio/wav';
    case 'ogg':
      return 'audio/ogg';
    case 'flac':
      return 'audio/flac';
    default:
      return normalizeDocumentMime('', name) ?? 'application/octet-stream';
  }
}

function safeExtension(name: string): string {
  const extension = name.toLowerCase().match(/\.([a-z0-9]{1,10})$/)?.[1];
  return extension === undefined ? '.bin' : `.${extension}`;
}

function contentFileName(originalName: string): string {
  return `content${safeExtension(originalName)}`;
}

function emptyIndex(): CacheIndex {
  return { scopes: {}, entries: {} };
}

const THUMB_FILE_NAME = 'thumb.jpg';

function parseThumb(value: unknown): StoredThumb | undefined {
  if (value === null || typeof value !== 'object') return undefined;
  const data = value as Record<string, unknown>;
  if (
    typeof data.fileName !== 'string' ||
    data.fileName.length === 0 ||
    typeof data.size !== 'number' ||
    data.size < 0 ||
    typeof data.width !== 'number' ||
    data.width <= 0 ||
    typeof data.height !== 'number' ||
    data.height <= 0
  ) {
    return undefined;
  }
  return {
    fileName: data.fileName,
    size: data.size,
    width: data.width,
    height: data.height,
  };
}

function parseIndex(value: unknown): CacheIndex {
  const index = emptyIndex();
  if (value === null || typeof value !== 'object') return index;
  const record = value as Record<string, unknown>;
  const scopes = record.scopes;
  const entries = record.entries;
  if (scopes !== null && typeof scopes === 'object') {
    for (const [key, sha] of Object.entries(scopes as Record<string, unknown>)) {
      if (typeof sha === 'string' && sha.length === 64) index.scopes[key] = sha;
    }
  }
  if (entries !== null && typeof entries === 'object') {
    for (const [sha, entry] of Object.entries(entries as Record<string, unknown>)) {
      if (sha.length !== 64 || entry === null || typeof entry !== 'object') continue;
      const data = entry as Record<string, unknown>;
      if (
        typeof data.size !== 'number' ||
        data.size < 0 ||
        typeof data.fileName !== 'string' ||
        data.fileName.length === 0 ||
        typeof data.lastAccess !== 'number'
      ) {
        continue;
      }
      const thumb = parseThumb(data.thumb);
      index.entries[sha] = {
        size: data.size,
        binary: data.binary === true,
        originalName:
          typeof data.originalName === 'string' ? data.originalName : data.fileName,
        mimeType:
          typeof data.mimeType === 'string'
            ? data.mimeType
            : mimeTypeForName(data.fileName),
        fileName: data.fileName,
        lastAccess: data.lastAccess,
        ...(thumb === undefined ? {} : { thumb }),
      };
    }
  }
  for (const [key, sha] of Object.entries(index.scopes)) {
    if (index.entries[sha] === undefined) delete index.scopes[key];
  }
  return index;
}

/** 移动端预览内容缓存：内容哈希去重、作用域索引、LRU 淘汰。 */
export class PreviewCache {
  readonly root: Directory;
  private readonly indexFile: File;
  private readonly now: () => number;
  private readonly messages: Messages;
  private readonly ready: Promise<void>;
  private index: CacheIndex = emptyIndex();
  private maxBytes: number;
  private pinned = new Map<string, number>();
  private saveTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: PreviewCacheOptions = {}) {
    this.root = options.root ?? new Directory(Paths.document, CACHE_DIR_NAME);
    this.indexFile = new File(this.root, INDEX_NAME);
    this.now = options.now ?? Date.now;
    this.messages = options.messages ?? zh;
    this.maxBytes =
      options.maxBytes === undefined
        ? PREVIEW_CACHE_DEFAULT_MAX_BYTES
        : normalizeCacheMaxBytes(options.maxBytes);
    this.ready = this.load();
  }

  private async load(): Promise<void> {
    clearExpiredExports(this.now());
    this.root.create({ intermediates: true, idempotent: true });
    const temp = new Directory(this.root, TMP_DIR_NAME);
    if (temp.exists) temp.delete();
    if (!this.indexFile.exists) return;
    try {
      this.index = parseIndex(JSON.parse(await this.indexFile.text()));
    } catch {
      this.index = emptyIndex();
    }
  }

  private async flush(): Promise<void> {
    await this.ready;
    if (this.saveTimer !== null) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    try {
      if (!this.indexFile.exists) {
        this.indexFile.create({ intermediates: true, overwrite: true });
      }
      await this.indexFile.write(JSON.stringify(this.index));
    } catch (error) {
      // 缓存索引保存失败不应影响已完成的预览；下次操作会重试。
      cacheLog.warn('preview_index_save_failed', { error });
    }
  }

  private scheduleSave(): void {
    if (this.saveTimer !== null) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      void this.flush();
    }, 500);
  }

  private entryFile(sha256: string, fileName: string): File {
    return new File(this.root, sha256, fileName);
  }

  private toEntry(sha256: string, entry: StoredEntry): PreviewCacheEntry {
    const { thumb, ...stored } = entry;
    return {
      sha256,
      ...stored,
      fileUri: this.entryFile(sha256, stored.fileName).uri,
      ...(thumb === undefined ? {} : { thumb: this.toThumbnail(sha256, thumb) }),
    };
  }

  private toThumbnail(sha256: string, thumb: StoredThumb): PreviewThumbnail {
    return {
      fileUri: this.entryFile(sha256, thumb.fileName).uri,
      size: thumb.size,
      width: thumb.width,
      height: thumb.height,
    };
  }

  async lookup(scope: PreviewScope): Promise<PreviewCacheEntry | null> {
    await this.ready;
    const sha256 = this.index.scopes[scopeKey(scope)];
    if (sha256 === undefined) return null;
    const entry = this.index.entries[sha256];
    if (entry === undefined) return null;
    const file = this.entryFile(sha256, entry.fileName);
    if (!file.exists) {
      this.removeEntry(sha256);
      this.scheduleSave();
      return null;
    }
    entry.lastAccess = this.now();
    this.scheduleSave();
    return this.toEntry(sha256, entry);
  }

  async readText(
    entry: PreviewCacheEntry,
    maxBytes: number,
  ): Promise<{ text: string; truncated: boolean }> {
    const file = new File(entry.fileUri);
    const readBytes = Math.min(entry.size, Math.max(0, maxBytes));
    if (readBytes === 0) return { text: '', truncated: entry.size > 0 };
    const handle = file.open(FileMode.ReadOnly);
    try {
      const bytes = await handle.readBytes(readBytes);
      return {
        text: Buffer.from(bytes).toString('utf8'),
        truncated: entry.size > readBytes,
      };
    } finally {
      handle.close();
    }
  }

  async storeText(
    scope: PreviewScope,
    text: string,
    meta: {
      binary: boolean;
      originalName: string;
      mimeType: string;
      sha256: string;
    },
  ): Promise<PreviewCacheEntry> {
    await this.ready;
    const bytes = new Uint8Array(Buffer.from(text, 'utf8'));
    const existing = this.index.entries[meta.sha256];
    if (existing !== undefined) {
      this.index.scopes[scopeKey(scope)] = meta.sha256;
      existing.lastAccess = this.now();
      await this.enforceLimit();
      this.scheduleSave();
      return this.toEntry(meta.sha256, existing);
    }
    const temp = await this.createTempFile(meta.originalName);
    try {
      temp.file.create({ intermediates: true, overwrite: true });
      await temp.file.write(bytes);
      return await this.adopt(scope, temp.directory, {
        sha256: meta.sha256,
        size: bytes.byteLength,
        binary: meta.binary,
        originalName: meta.originalName,
        mimeType: meta.mimeType,
        fileName: temp.fileName,
      });
    } catch (error) {
      if (temp.directory.exists) temp.directory.delete();
      throw error;
    }
  }

  async createTempFile(
    originalName: string,
  ): Promise<{ directory: Directory; file: File; fileName: string }> {
    await this.ready;
    const directory = new Directory(
      this.root,
      TMP_DIR_NAME,
      `${this.now()}-${Math.random().toString(16).slice(2)}`,
    );
    directory.create({ intermediates: true });
    const fileName = contentFileName(originalName);
    const file = new File(directory, fileName);
    file.create({ intermediates: true, overwrite: true });
    return { directory, file, fileName };
  }

  /** 把已写入临时目录的完整内容转为正式缓存项。 */
  async adopt(
    scope: PreviewScope,
    directory: Directory,
    meta: PreviewEntryMeta,
  ): Promise<PreviewCacheEntry> {
    await this.ready;
    const existing = this.index.entries[meta.sha256];
    if (existing !== undefined) {
      if (directory.exists) directory.delete();
      this.index.scopes[scopeKey(scope)] = meta.sha256;
      existing.lastAccess = this.now();
      await this.enforceLimit();
      await this.flush();
      return this.toEntry(meta.sha256, existing);
    }
    const final = new Directory(this.root, meta.sha256);
    if (final.exists) {
      final.delete();
    }
    final.create({ intermediates: true });
    const source = new File(directory, meta.fileName);
    const file = new File(final, meta.fileName);
    await source.move(file);
    if (directory.exists) directory.delete();
    if (!file.exists) {
      throw new Error('preview cache content missing');
    }
    const stored: StoredEntry = {
      size: meta.size,
      binary: meta.binary,
      originalName: meta.originalName,
      mimeType: meta.mimeType,
      fileName: meta.fileName,
      lastAccess: this.now(),
    };
    this.index.entries[meta.sha256] = stored;
    this.index.scopes[scopeKey(scope)] = meta.sha256;
    await this.enforceLimit();
    await this.flush();
    return this.toEntry(meta.sha256, stored);
  }

  async lookupThumbnail(sha256: string): Promise<PreviewThumbnail | null> {
    await this.ready;
    const entry = this.index.entries[sha256];
    if (entry === undefined || entry.thumb === undefined) return null;
    const file = this.entryFile(sha256, entry.thumb.fileName);
    if (!file.exists) {
      delete entry.thumb;
      this.scheduleSave();
      return null;
    }
    return this.toThumbnail(sha256, entry.thumb);
  }

  /**
   * Move a locally generated thumbnail into the content-addressed entry and
   * persist the original ↔ thumbnail mapping in the cache index.
   */
  async storeThumbnail(
    sha256: string,
    sourceUri: string,
    meta: { width: number; height: number },
  ): Promise<PreviewThumbnail | null> {
    await this.ready;
    const entry = this.index.entries[sha256];
    if (entry === undefined || meta.width <= 0 || meta.height <= 0) return null;
    const source = new File(sourceUri);
    if (!source.exists) return null;
    const directory = new Directory(this.root, sha256);
    if (!directory.exists) directory.create({ intermediates: true });
    const target = new File(directory, THUMB_FILE_NAME);
    if (target.exists) target.delete();
    await source.move(target);
    const stored: StoredThumb = {
      fileName: THUMB_FILE_NAME,
      size: target.size,
      width: meta.width,
      height: meta.height,
    };
    entry.thumb = stored;
    entry.lastAccess = this.now();
    await this.enforceLimit();
    await this.flush();
    return this.toThumbnail(sha256, stored);
  }

  pin(sha256: string): void {
    this.pinned.set(sha256, (this.pinned.get(sha256) ?? 0) + 1);
  }

  unpin(sha256: string): void {
    const count = this.pinned.get(sha256) ?? 0;
    if (count <= 1) this.pinned.delete(sha256);
    else this.pinned.set(sha256, count - 1);
  }

  async setMaxBytes(maxBytes: number): Promise<void> {
    this.maxBytes = normalizeCacheMaxBytes(maxBytes);
    await this.enforceLimit();
    await this.flush();
  }

  private async enforceLimit(): Promise<void> {
    const total = (): number =>
      Object.values(this.index.entries).reduce(
        (sum, entry) => sum + entry.size + (entry.thumb?.size ?? 0),
        0,
      );
    if (total() <= this.maxBytes) return;
    const candidates = Object.entries(this.index.entries)
      .filter(([sha]) => !this.pinned.has(sha))
      .sort((left, right) => left[1].lastAccess - right[1].lastAccess);
    for (const [sha] of candidates) {
      if (total() <= this.maxBytes) break;
      this.removeEntry(sha);
    }
  }

  private removeEntry(sha256: string): void {
    delete this.index.entries[sha256];
    for (const [key, value] of Object.entries(this.index.scopes)) {
      if (value === sha256) delete this.index.scopes[key];
    }
    const directory = new Directory(this.root, sha256);
    if (directory.exists) directory.delete();
  }

  /** Use the selected path's basename, not the name of an earlier cache hit with the same bytes. */
  async share(entry: PreviewCacheEntry, name: string): Promise<void> {
    await this.ready;
    const failed = this.messages.mobile.fileInbox.shareFailed;
    const stored = this.index.entries[entry.sha256];
    if (
      !name.trim() || name === '.' || name === '..' || /[\\/\p{Cc}]/u.test(name) ||
      stored === undefined || stored.size !== entry.size ||
      !(await Sharing.isAvailableAsync())
    ) {
      throw new Error(failed);
    }
    const source = this.entryFile(entry.sha256, stored.fileName);
    if (!source.exists || source.size !== entry.size) throw new Error(failed);
    const now = this.now();
    clearExpiredExports(now);
    const directory = new Directory(
      Paths.cache,
      SHARE_DIR_NAME,
      `${now}-${Math.random().toString(16).slice(2)}`,
    );
    directory.create({ intermediates: true });
    this.pin(entry.sha256);
    try {
      const copy = new File(directory, name);
      await source.copy(copy);
      if (!copy.exists || copy.size !== entry.size) throw new Error(failed);
      // Passing a MIME hint can append another extension to a valid filename on iOS.
      await Sharing.shareAsync(copy.uri, {
        dialogTitle: name,
        ...(Platform.OS === 'android' ? { mimeType: mimeTypeForName(name) } : {}),
      });
    } catch (error) {
      if (directory.exists) directory.delete();
      throw error;
    } finally {
      this.unpin(entry.sha256);
    }
  }

  async preview(entry: PreviewCacheEntry, title?: string): Promise<void> {
    const file = new File(entry.fileUri);
    const options = { mimeType: entry.mimeType, ...(title === undefined ? {} : { title }) };
    if (!(await file.canPreview(options))) {
      throw new Error(this.messages.mobile.files.previewUnsupported);
    }
    await file.preview(options);
  }
}
