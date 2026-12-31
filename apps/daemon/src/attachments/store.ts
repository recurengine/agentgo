import { createHash, randomUUID } from 'node:crypto';
import {
  chmod,
  constants,
  copyFile,
  lstat,
  mkdir,
  open,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { join, relative, resolve, sep } from 'node:path';
import {
  normalizeDocumentMime,
  normalizeImageMime,
  type AttachmentMimeType,
  ATTACHMENT_CHUNK_BYTES,
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENTS_PER_TURN,
  type ImageMimeType,
} from '@agentgo/core/attachments';
import { createInflightCache } from '@agentgo/core/async';
import { DaemonError } from '../errors.js';
import { inspectAttachment } from './documents.js';

export type { ImageMimeType } from '@agentgo/core/attachments';

export const STAGING_TTL_MS = 24 * 60 * 60 * 1000;

const MAX_FILE_NAME_LENGTH = 120;
const SAFE_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SHA256_HEX = /^[a-f0-9]{64}$/;

export interface AttachmentMeta {
  id: string;
  name: string;
  mimeType: AttachmentMimeType;
  size: number;
  sha256: string;
}

export interface BeginAttachmentInput {
  sessionId: string;
  clientTurnId: string;
  clientAttachmentId: string;
  name: string;
  mimeType: string;
  size: number;
  sha256: string;
}

export interface MaterializedAttachment {
  relativePath: string;
  absolutePath: string;
}

interface StagingMeta {
  uploadId: string;
  sessionId: string;
  clientTurnId: string;
  clientAttachmentId: string;
  name: string;
  mimeType: AttachmentMimeType;
  declaredSize: number;
  declaredSha256: string;
  createdAt: number;
}

interface SidecarMeta extends AttachmentMeta {
  sessionId: string;
  clientTurnId: string;
  clientAttachmentId: string;
  createdAt: number;
}

export function assertAttachmentCount(attachmentIds: readonly string[]): void {
  if (attachmentIds.length > MAX_ATTACHMENTS_PER_TURN) {
    throw new DaemonError(
      'invalid_argument',
      `attachment_limit_exceeded: at most ${MAX_ATTACHMENTS_PER_TURN} attachments per turn`,
    );
  }
}

export function sanitizeAttachmentName(name: string): string {
  const cleaned = [...name]
    .map((character) => {
      const code = character.codePointAt(0) ?? 0;
      if (
        character === '\\' ||
        character === '/' ||
        /[<>:"|?*\u202a-\u202e\u2066-\u2069]/u.test(character) ||
        code < 0x20 ||
        code === 0x7f
      ) {
        return '_';
      }
      return character;
    })
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
  // Leave room for the digest prefix on filesystems with 255-byte names.
  const extension = /\.[a-z0-9]{1,10}$/i.exec(cleaned)?.[0] ?? '';
  const stem = cleaned.slice(0, cleaned.length - extension.length);
  let limited = '';
  let remaining = 240 - extension.length;
  for (const char of [...stem].slice(0, MAX_FILE_NAME_LENGTH - extension.length)) {
    remaining -= Buffer.byteLength(char);
    if (remaining < 0) break;
    limited += char;
  }
  return (limited || 'file') + extension;
}

export function detectImageMime(data: Uint8Array): ImageMimeType | undefined {
  if (
    data.length >= 8 &&
    data[0] === 0x89 &&
    data[1] === 0x50 &&
    data[2] === 0x4e &&
    data[3] === 0x47 &&
    data[4] === 0x0d &&
    data[5] === 0x0a &&
    data[6] === 0x1a &&
    data[7] === 0x0a
  ) {
    return 'image/png';
  }
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) {
    return 'image/jpeg';
  }
  const header = Buffer.from(data.subarray(0, 12)).toString('ascii');
  if (header.startsWith('GIF87a') || header.startsWith('GIF89a')) {
    return 'image/gif';
  }
  if (data.length >= 12 && header.startsWith('RIFF') && header.slice(8, 12) === 'WEBP') {
    return 'image/webp';
  }
  return undefined;
}

function safeSegment(value: string, label: string): string {
  if (!SAFE_SEGMENT.test(value)) {
    throw new DaemonError('invalid_argument', `invalid ${label}: ${value}`);
  }
  return value;
}

function normalizeMime(mimeType: string, name: string): AttachmentMimeType {
  const normalized = normalizeImageMime(mimeType) ?? normalizeDocumentMime(mimeType, name);
  if (normalized === undefined) {
    throw new DaemonError('invalid_argument', 'attachment_type_not_supported');
  }
  return normalized;
}

function normalizeSha256(value: string): string {
  const normalized = value.trim().toLowerCase();
  if (!SHA256_HEX.test(normalized)) {
    throw new DaemonError('invalid_argument', 'invalid attachment sha256');
  }
  return normalized;
}

function isNotFound(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    ((error as { code?: unknown }).code === 'ENOENT' ||
      (error as { code?: unknown }).code === 'ENOTDIR')
  );
}

async function assertRegularFile(path: string): Promise<void> {
  const info = await lstat(path);
  if (info.isSymbolicLink() || !info.isFile()) {
    throw new DaemonError('failed_precondition', `attachment is not a regular file: ${path}`);
  }
}

async function ensureDirectory(path: string): Promise<void> {
  try {
    const info = await lstat(path);
    if (info.isSymbolicLink() || !info.isDirectory()) {
      throw new DaemonError('failed_precondition', `attachment path is not a directory: ${path}`);
    }
  } catch (error) {
    if (!isNotFound(error)) throw error;
    await mkdir(path, { recursive: true, mode: 0o700 });
  }
}

export class AttachmentStore {
  private readonly root: string;
  private readonly stagingRoot: string;
  private readonly now: () => number;
  private readonly commits = createInflightCache<string, AttachmentMeta>();
  private readonly publications = createInflightCache<string, AttachmentMeta>();

  constructor(home: string, now: () => number = Date.now) {
    this.root = join(home, 'attachments');
    this.stagingRoot = join(this.root, '.staging');
    this.now = now;
  }

  async init(): Promise<void> {
    await ensureDirectory(this.root);
    await ensureDirectory(this.stagingRoot);
    await this.cleanupStaging();
  }

  async begin(input: BeginAttachmentInput): Promise<{ uploadId: string }> {
    const sessionId = safeSegment(input.sessionId, 'session id');
    const clientTurnId = safeSegment(input.clientTurnId, 'client turn id');
    const clientAttachmentId = safeSegment(input.clientAttachmentId, 'client attachment id');
    const name = sanitizeAttachmentName(input.name);
    const mimeType = normalizeMime(input.mimeType, name);
    const sha256 = normalizeSha256(input.sha256);
    if (
      !Number.isSafeInteger(input.size) ||
      input.size <= 0 ||
      input.size > MAX_ATTACHMENT_BYTES
    ) {
      throw new DaemonError(
        'invalid_argument',
        `attachment_too_large: file must be 1..${MAX_ATTACHMENT_BYTES} bytes`,
      );
    }

    const uploadId = randomUUID();
    await ensureDirectory(this.stagingRoot);
    const stagingDir = join(this.stagingRoot, uploadId);
    await mkdir(stagingDir, { recursive: false, mode: 0o700 });
    const meta: StagingMeta = {
      uploadId,
      sessionId,
      clientTurnId,
      clientAttachmentId,
      name,
      mimeType,
      declaredSize: input.size,
      declaredSha256: sha256,
      createdAt: this.now(),
    };
    await writeFile(join(stagingDir, 'meta.json'), JSON.stringify(meta), { mode: 0o600 });
    await writeFile(join(stagingDir, 'data'), Buffer.alloc(0), { mode: 0o600 });
    return { uploadId };
  }

  async append(uploadId: string, offset: number, data: Uint8Array): Promise<number> {
    const stagingDir = this.stagingDir(uploadId);
    const meta = await this.readStagingMeta(uploadId);
    if (data.byteLength === 0) {
      throw new DaemonError('invalid_argument', 'attachment chunk is empty');
    }
    if (data.byteLength > ATTACHMENT_CHUNK_BYTES) {
      throw new DaemonError(
        'invalid_argument',
        `attachment chunk exceeds ${ATTACHMENT_CHUNK_BYTES} bytes`,
      );
    }
    const dataPath = join(stagingDir, 'data');
    const info = await stat(dataPath);
    if (!Number.isSafeInteger(offset) || offset !== info.size) {
      throw new DaemonError(
        'invalid_argument',
        `attachment chunk offset mismatch: expected ${info.size}, got ${offset}`,
      );
    }
    if (info.size + data.byteLength > meta.declaredSize) {
      throw new DaemonError(
        'invalid_argument',
        `attachment exceeds declared size: ${meta.declaredSize}`,
      );
    }
    const handle = await open(dataPath, 'r+');
    try {
      let written = 0;
      while (written < data.byteLength) {
        const { bytesWritten } = await handle.write(
          data, written, data.byteLength - written, offset + written,
        );
        if (!bytesWritten) throw new DaemonError('failed_precondition', 'attachment write failed');
        written += bytesWritten;
      }
    } finally {
      await handle.close();
    }
    return info.size + data.byteLength;
  }

  commit(uploadId: string): Promise<AttachmentMeta> {
    return this.commits.run(uploadId, () => this.commitStaged(uploadId));
  }

  private async commitStaged(uploadId: string): Promise<AttachmentMeta> {
    const stagingDir = this.stagingDir(uploadId);
    const meta = await this.readStagingMeta(uploadId);
    const dataPath = join(stagingDir, 'data');
    await assertRegularFile(dataPath);
    const info = await stat(dataPath);
    if (info.size !== meta.declaredSize) {
      throw new DaemonError(
        'failed_precondition',
        `attachment size mismatch: expected ${meta.declaredSize}, got ${info.size}`,
      );
    }
    const document = normalizeDocumentMime(meta.mimeType, meta.name);
    const { sha256: digest, header, valid } = await inspectAttachment(dataPath, info.size, document);
    if (digest !== meta.declaredSha256) {
      throw new DaemonError('failed_precondition', 'attachment sha256 mismatch');
    }
    if (document !== undefined) {
      if (!valid) {
        throw new DaemonError('invalid_argument', 'attachment_type_mismatch: invalid document');
      }
    } else {
      const detected = detectImageMime(header);
      if (detected === undefined) {
        throw new DaemonError('invalid_argument', 'attachment_type_not_supported: unknown image payload');
      }
      if (detected !== meta.mimeType) {
        throw new DaemonError(
          'invalid_argument',
          'attachment_type_mismatch: image payload does not match declared type',
        );
      }
    }

    // A retry has a fresh uploadId. Deduplicate only after checking its actual
    // bytes, and scope the identity to this exact client attachment and turn.
    const identity = {
      sessionId: meta.sessionId,
      clientTurnId: meta.clientTurnId,
      clientAttachmentId: meta.clientAttachmentId,
      name: meta.name,
      mimeType: meta.mimeType,
      size: info.size,
      sha256: digest,
    };
    const id = createHash('sha256').update(JSON.stringify(identity)).digest('hex');
    const result = await this.publications.run(id, async () => {
      const sessionDir = join(this.root, meta.sessionId);
      await ensureDirectory(sessionDir);
      try {
        return await this.meta(meta.sessionId, id);
      } catch (error) {
        if (!(error instanceof DaemonError && error.code === 'not_found')) throw error;
      }

      const sidecar: SidecarMeta = { id, ...identity, createdAt: this.now() };
      // Readers discover the data through the sidecar. Publish it atomically
      // and last so a retry after interruption can reuse the same data path.
      const pending = join(stagingDir, 'committed.json');
      await writeFile(pending, JSON.stringify(sidecar), { mode: 0o600 });
      await chmod(dataPath, 0o600);
      await rename(dataPath, join(sessionDir, id));
      await rename(pending, join(sessionDir, `${id}.json`));
      return { id, name: meta.name, mimeType: meta.mimeType, size: info.size, sha256: digest };
    });
    await rm(stagingDir, { recursive: true, force: true });
    return result;
  }

  async abort(uploadId: string): Promise<void> {
    await rm(this.stagingDir(uploadId), { recursive: true, force: true });
  }

  async sessionIdForUpload(uploadId: string): Promise<string> {
    return (await this.readStagingMeta(uploadId)).sessionId;
  }

  async read(
    sessionId: string,
    attachmentId: string,
    offset = 0,
    length = ATTACHMENT_CHUNK_BYTES,
  ): Promise<{ data: Buffer; eof: boolean; totalSize: number }> {
    const record = await this.record(sessionId, attachmentId);
    const info = await stat(record.path);
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > info.size) {
      throw new DaemonError('invalid_argument', `invalid attachment offset: ${offset}`);
    }
    if (!Number.isSafeInteger(length) || length <= 0) {
      throw new DaemonError('invalid_argument', `invalid attachment length: ${length}`);
    }
    const size = Math.min(length, ATTACHMENT_CHUNK_BYTES, info.size - offset);
    const buffer = Buffer.alloc(size);
    const handle = await open(record.path, 'r');
    try {
      const { bytesRead } = await handle.read(buffer, 0, size, offset);
      return {
        data: buffer.subarray(0, bytesRead),
        eof: offset + bytesRead >= info.size,
        totalSize: info.size,
      };
    } finally {
      await handle.close();
    }
  }

  async readAll(sessionId: string, attachmentId: string): Promise<Buffer> {
    const record = await this.record(sessionId, attachmentId);
    return readFile(record.path);
  }

  async meta(sessionId: string, attachmentId: string): Promise<AttachmentMeta> {
    const record = await this.record(sessionId, attachmentId);
    return record.meta;
  }

  async daemonPathFor(sessionId: string, attachmentId: string): Promise<string> {
    return (await this.record(sessionId, attachmentId)).path;
  }

  async materialize(input: {
    sessionId: string;
    clientTurnId: string;
    attachmentId: string;
    workspacePath: string;
  }): Promise<MaterializedAttachment> {
    const sessionId = safeSegment(input.sessionId, 'session id');
    const clientTurnId = safeSegment(input.clientTurnId, 'client turn id');
    const record = await this.record(sessionId, input.attachmentId);
    const workspace = resolve(input.workspacePath);
    const agentgoDir = join(workspace, '.agentgo');
    const uploadDir = join(agentgoDir, 'uploads', sessionId, clientTurnId);
    await ensureDirectory(agentgoDir);
    await ensureDirectory(join(agentgoDir, 'uploads'));
    await ensureDirectory(join(agentgoDir, 'uploads', sessionId));
    await ensureDirectory(uploadDir);
    await this.ensureGitignore(agentgoDir);

    // Keep the display name in metadata, but avoid shell metacharacters in
    // paths an Agent may use in a command.
    const safeName = sanitizeAttachmentName(record.meta.name).replace(/[^\p{L}\p{M}\p{N}_. -]/gu, '_');
    const target = join(uploadDir, `${record.meta.sha256.slice(0, 8)}-${safeName}`);
    if (!target.startsWith(`${uploadDir}${sep}`)) {
      throw new DaemonError('failed_precondition', `attachment path escapes workspace: ${target}`);
    }
    // The Agent may edit its working copy. Keep the stored original immutable
    // and never follow or overwrite an existing link in the workspace.
    try {
      await copyFile(record.path, target, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      await assertRegularFile(target);
      if ((await stat(target)).size !== record.meta.size ||
          (await inspectAttachment(target, record.meta.size)).sha256 !== record.meta.sha256) {
        throw new DaemonError('failed_precondition', 'attachment target already exists');
      }
    }
    return {
      relativePath: relative(workspace, target).split(sep).join('/'),
      absolutePath: target,
    };
  }

  async cleanupStaging(
    now = this.now(),
    ttl = STAGING_TTL_MS,
  ): Promise<number> {
    let entries;
    try {
      entries = await readdir(this.stagingRoot, { withFileTypes: true });
    } catch (error) {
      if (isNotFound(error)) return 0;
      throw error;
    }
    let removed = 0;
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const stagingDir = join(this.stagingRoot, entry.name);
      let modifiedAt: number;
      try {
        modifiedAt = (await stat(join(stagingDir, 'data'))).mtimeMs;
      } catch (error) {
        if (!isNotFound(error)) throw error;
        modifiedAt = (await stat(stagingDir)).mtimeMs;
      }
      if (now - modifiedAt <= ttl) continue;
      await rm(stagingDir, { recursive: true, force: true });
      removed += 1;
    }
    return removed;
  }

  async removeSession(sessionId: string): Promise<void> {
    const id = safeSegment(sessionId, 'session id');
    await rm(join(this.root, id), { recursive: true, force: true });
  }

  private stagingDir(uploadId: string): string {
    const id = safeSegment(uploadId, 'upload id');
    return join(this.stagingRoot, id);
  }

  private async readStagingMeta(uploadId: string): Promise<StagingMeta> {
    const stagingDir = this.stagingDir(uploadId);
    let raw: string;
    try {
      raw = await readFile(join(stagingDir, 'meta.json'), 'utf8');
    } catch (error) {
      if (isNotFound(error)) {
        throw new DaemonError('not_found', `attachment upload not found: ${uploadId}`);
      }
      throw error;
    }
    return parseStagingMeta(raw, uploadId);
  }

  private async record(
    sessionId: string,
    attachmentId: string,
  ): Promise<{ meta: AttachmentMeta; path: string }> {
    const sid = safeSegment(sessionId, 'session id');
    const aid = safeSegment(attachmentId, 'attachment id');
    const sidecarPath = join(this.root, sid, `${aid}.json`);
    let raw: string;
    try {
      raw = await readFile(sidecarPath, 'utf8');
    } catch (error) {
      if (isNotFound(error)) {
        throw new DaemonError('not_found', `attachment not found: ${attachmentId}`);
      }
      throw error;
    }
    const sidecar = parseSidecar(raw, aid);
    if (sidecar.sessionId !== sid) {
      throw new DaemonError('not_found', `attachment not found: ${attachmentId}`);
    }
    const dataPath = join(this.root, sid, aid);
    await assertRegularFile(dataPath);
    return {
      meta: {
        id: sidecar.id,
        name: sidecar.name,
        mimeType: sidecar.mimeType,
        size: sidecar.size,
        sha256: sidecar.sha256,
      },
      path: dataPath,
    };
  }

  private async ensureGitignore(agentgoDir: string): Promise<void> {
    const path = join(agentgoDir, '.gitignore');
    try {
      await lstat(path);
    } catch (error) {
      if (!isNotFound(error)) throw error;
      await writeFile(path, '*\n', { mode: 0o600 });
    }
  }
}

function parseStagingMeta(raw: string, uploadId: string): StagingMeta {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new DaemonError('failed_precondition', `attachment upload is corrupt: ${uploadId}`);
  }
  if (typeof value !== 'object' || value === null) {
    throw new DaemonError('failed_precondition', `attachment upload is corrupt: ${uploadId}`);
  }
  const record = value as Record<string, unknown>;
  if (
    record['uploadId'] !== uploadId ||
    typeof record['sessionId'] !== 'string' ||
    typeof record['clientTurnId'] !== 'string' ||
    typeof record['clientAttachmentId'] !== 'string' ||
    typeof record['name'] !== 'string' ||
    typeof record['mimeType'] !== 'string' ||
    typeof record['declaredSize'] !== 'number' ||
    typeof record['declaredSha256'] !== 'string' ||
    typeof record['createdAt'] !== 'number'
  ) {
    throw new DaemonError('failed_precondition', `attachment upload is corrupt: ${uploadId}`);
  }
  return {
    uploadId,
    sessionId: record['sessionId'],
    clientTurnId: record['clientTurnId'],
    clientAttachmentId: record['clientAttachmentId'],
    name: record['name'],
    mimeType: normalizeMime(record['mimeType'], record['name']),
    declaredSize: record['declaredSize'],
    declaredSha256: normalizeSha256(record['declaredSha256']),
    createdAt: record['createdAt'],
  };
}

function parseSidecar(raw: string, attachmentId: string): SidecarMeta {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new DaemonError(
      'failed_precondition',
      `attachment metadata is corrupt: ${attachmentId}`,
    );
  }
  if (typeof value !== 'object' || value === null) {
    throw new DaemonError(
      'failed_precondition',
      `attachment metadata is corrupt: ${attachmentId}`,
    );
  }
  const record = value as Record<string, unknown>;
  if (
    record['id'] !== attachmentId ||
    typeof record['sessionId'] !== 'string' ||
    typeof record['clientTurnId'] !== 'string' ||
    typeof record['clientAttachmentId'] !== 'string' ||
    typeof record['name'] !== 'string' ||
    typeof record['mimeType'] !== 'string' ||
    typeof record['size'] !== 'number' ||
    typeof record['sha256'] !== 'string' ||
    typeof record['createdAt'] !== 'number'
  ) {
    throw new DaemonError(
      'failed_precondition',
      `attachment metadata is corrupt: ${attachmentId}`,
    );
  }
  return {
    id: attachmentId,
    sessionId: record['sessionId'],
    clientTurnId: record['clientTurnId'],
    clientAttachmentId: record['clientAttachmentId'],
    name: record['name'],
    mimeType: normalizeMime(record['mimeType'], record['name']),
    size: record['size'],
    sha256: normalizeSha256(record['sha256']),
    createdAt: record['createdAt'],
  };
}
