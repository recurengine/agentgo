import { createReadStream, createWriteStream, openAsBlob } from 'node:fs';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Code, ConnectError } from '@connectrpc/connect';
import {
  ContentEncryptor,
  canonicalCiphertextSize,
  deriveKeyID,
} from '@agentgo/crypto';
import { WORKSPACE_TRANSFER_CHUNK_BYTES } from '@agentgo/core/mobile';
import type { CloudSessionStore } from '../cloud/session.js';

export interface WorkspaceUploadProgress {
  /** 已上传的密文字节数。 */
  received: number;
  /** 规范密文总字节数。 */
  total: number;
}

export type WorkspaceUploadProgressListener = (progress: WorkspaceUploadProgress) => void;

export interface WorkspaceTransferResult {
  sha256: string;
  size: number;
  /** 本次是否实际向文件存储发送了内容；Stat 命中为 false。 */
  uploaded: boolean;
}

export interface WorkspaceTransferOptions {
  cloud: CloudSessionStore | undefined;
  computerId: string;
  pairingKey: string;
  /** 测试注入；缺省使用全局 fetch。 */
  fetchImpl?: typeof globalThis.fetch;
}

interface DirectUploadGrant {
  uploadUrl: string;
  expiresAt: bigint;
  ciphertextSize: bigint;
}

type CloudClients = Parameters<
  Parameters<CloudSessionStore['withSession']>[0]
>[0];

class DirectPutError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** Daemon 侧把完整工作区内容加密上传到文件存储。 */
export class WorkspaceTransferService {
  private readonly inflight = new Map<string, Promise<WorkspaceTransferResult>>();
  private readonly fetchImpl: typeof globalThis.fetch;

  constructor(private readonly options: WorkspaceTransferOptions) {
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
  }

  available(): boolean {
    const view = this.options.cloud?.view();
    return (
      view !== undefined &&
      view.loggedIn &&
      !view.offline &&
      this.options.computerId.length > 0 &&
      this.options.pairingKey.length > 0
    );
  }

  uploadFile(
    path: string,
    sha256: string,
    size: number,
    onProgress?: WorkspaceUploadProgressListener,
  ): Promise<WorkspaceTransferResult> {
    return this.dedupe(sha256, () =>
      this.uploadStream(
        createReadStream(path, { highWaterMark: WORKSPACE_TRANSFER_CHUNK_BYTES }),
        sha256,
        size,
        onProgress,
      ),
    );
  }

  uploadBuffer(
    data: Uint8Array,
    sha256: string,
    onProgress?: WorkspaceUploadProgressListener,
  ): Promise<WorkspaceTransferResult> {
    return this.dedupe(sha256, () =>
      this.uploadStream(sliceBuffer(data), sha256, data.byteLength, onProgress),
    );
  }

  private dedupe(
    sha256: string,
    run: () => Promise<WorkspaceTransferResult>,
  ): Promise<WorkspaceTransferResult> {
    const key = `${deriveKeyID(this.options.pairingKey)}:${sha256}`;
    const existing = this.inflight.get(key);
    if (existing !== undefined) return existing;
    const operation = run().finally(() => {
      this.inflight.delete(key);
    });
    this.inflight.set(key, operation);
    return operation;
  }

  private async uploadStream(
    source: AsyncIterable<Uint8Array>,
    sha256: string,
    size: number,
    onProgress?: WorkspaceUploadProgressListener,
  ): Promise<WorkspaceTransferResult> {
    const cloud = this.options.cloud;
    if (cloud === undefined || !this.available()) {
      throw new Error('file storage is unavailable');
    }
    const keyID = deriveKeyID(this.options.pairingKey);
    const computerID = this.options.computerId;
    const numericComputerId = BigInt(computerID);
    const expectedCiphertextSize = canonicalCiphertextSize(size);
    return await cloud.withSession(async (clients) => {
      const request = {
        computerId: numericComputerId,
        keyId: keyID,
        sha256,
        plaintextSize: BigInt(size),
      };
      const existing = await clients.file.statFile({
        computerId: numericComputerId,
        keyId: keyID,
        sha256,
      });
      if (
        existing.exists &&
        existing.ciphertextSize === BigInt(expectedCiphertextSize)
      ) {
        return { sha256, size, uploaded: false };
      }

      const reporter = createUploadProgressReporter(
        expectedCiphertextSize,
        onProgress,
      );
      const begin = await clients.file.beginFileUpload(request);
      if (begin.mode.case === 'staged') {
        await this.uploadStaged(
          clients,
          begin.mode.value.uploadId,
          source,
          sha256,
          size,
          reporter?.report,
        );
        reporter?.flush();
        return { sha256, size, uploaded: true };
      }
      if (begin.mode.case !== 'direct') {
        throw new Error('file storage returned an unknown upload mode');
      }

      const directory = await mkdtemp(join(tmpdir(), 'agentgo-upload-'));
      const tempPath = join(directory, 'content');
      try {
        await this.encryptToFile(source, sha256, size, tempPath, expectedCiphertextSize);
        let grant: DirectUploadGrant = begin.mode.value;
        for (let attempt = 0; attempt < 2; attempt += 1) {
          await this.putDirect(
            clients,
            request,
            grant,
            tempPath,
            expectedCiphertextSize,
            reporter?.report,
          );
          try {
            await clients.file.commitFileUpload({
              source: {
                case: 'direct',
                value: {
                  computerId: numericComputerId,
                  keyId: keyID,
                  sha256,
                  plaintextSize: BigInt(size),
                },
              },
            });
            reporter?.flush();
            return { sha256, size, uploaded: true };
          } catch (error) {
            if (attempt === 0 && repairableCommit(error)) {
              grant = await this.beginDirect(clients, request);
              continue;
            }
            throw error;
          }
        }
        throw new Error('file storage commit failed');
      } finally {
        await rm(directory, { recursive: true, force: true }).catch(() => undefined);
      }
    });
  }

  private async uploadStaged(
    clients: CloudClients,
    uploadID: string,
    source: AsyncIterable<Uint8Array>,
    sha256: string,
    size: number,
    report?: (received: number) => void,
  ): Promise<void> {
    const encryptor = new ContentEncryptor(this.options.pairingKey, sha256);
    let offset = 0;
    try {
      const header = encryptor.headerBytes();
      await clients.file.appendFileUpload({
        uploadId: uploadID,
        offset: BigInt(offset),
        data: header,
      });
      offset += header.byteLength;
      report?.(offset);
      for await (const plaintext of source) {
        const frame = encryptor.push(toBytes(plaintext));
        if (frame.byteLength === 0) continue;
        await clients.file.appendFileUpload({
          uploadId: uploadID,
          offset: BigInt(offset),
          data: frame,
        });
        offset += frame.byteLength;
        report?.(offset);
      }
      encryptor.finish(size);
      await clients.file.commitFileUpload({
        source: { case: 'uploadId', value: uploadID },
      });
    } catch (error) {
      await clients.file.abortFileUpload({ uploadId: uploadID }).catch(() => undefined);
      throw error;
    }
  }

  private async encryptToFile(
    source: AsyncIterable<Uint8Array>,
    sha256: string,
    size: number,
    tempPath: string,
    expectedCiphertextSize: number,
  ): Promise<void> {
    const encryptor = new ContentEncryptor(this.options.pairingKey, sha256);
    let written = 0;
    await pipeline(
      source,
      async function* (chunks: AsyncIterable<Uint8Array>) {
        const header = encryptor.headerBytes();
        written += header.byteLength;
        yield header;
        for await (const plaintext of chunks) {
          const frame = encryptor.push(toBytes(plaintext));
          if (frame.byteLength === 0) continue;
          written += frame.byteLength;
          yield frame;
        }
        encryptor.finish(size);
      },
      createWriteStream(tempPath, { mode: 0o600 }),
    );
    if (written !== expectedCiphertextSize) {
      throw new Error('encrypted content size mismatch');
    }
    const info = await stat(tempPath);
    if (info.size !== expectedCiphertextSize) {
      throw new Error('encrypted file size mismatch');
    }
  }

  private async beginDirect(
    clients: CloudClients,
    request: {
      computerId: bigint;
      keyId: string;
      sha256: string;
      plaintextSize: bigint;
    },
  ): Promise<DirectUploadGrant> {
    const reply = await clients.file.beginFileUpload(request);
    if (reply.mode.case !== 'direct') {
      throw new Error('file storage mode changed during upload');
    }
    return reply.mode.value;
  }

  private async putDirect(
    clients: CloudClients,
    request: {
      computerId: bigint;
      keyId: string;
      sha256: string;
      plaintextSize: bigint;
    },
    grant: DirectUploadGrant,
    tempPath: string,
    size: number,
    report?: (received: number) => void,
  ): Promise<void> {
    let current = grant;
    let refreshed = false;
    for (let attempt = 0; ; attempt += 1) {
      try {
        await this.putBlob(current.uploadUrl, tempPath, size, report);
        return;
      } catch (error) {
        if (
          error instanceof DirectPutError &&
          (error.status === 401 || error.status === 403) &&
          !refreshed
        ) {
          refreshed = true;
          current = await this.beginDirect(clients, request);
          continue;
        }
        if (
          attempt === 0 &&
          (error instanceof DirectPutError
            ? error.status >= 500
            : error instanceof TypeError)
        ) {
          continue;
        }
        throw error;
      }
    }
  }

  private async putBlob(
    url: string,
    path: string,
    size: number,
    report?: (received: number) => void,
  ): Promise<void> {
    const blob = await openAsBlob(path);
    const headers = {
      'Content-Length': String(size),
      'x-cos-forbid-overwrite': 'true',
    };
    const init: RequestInit & { duplex?: 'half' } = {
      method: 'PUT',
      body: blob,
      redirect: 'error',
      headers,
    };
    if (report !== undefined) {
      init.body = countedBody(blob, size, report);
      // Node fetch 要求流式 body 声明 half duplex。
      init.duplex = 'half';
    }
    const response = await this.fetchImpl(url, init);
    if (response.status === 409) return;
    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      throw new DirectPutError(
        response.status,
        `file storage upload failed (${response.status})${
          detail === '' ? '' : `: ${detail.slice(0, 200)}`
        }`,
      );
    }
  }
}

function createUploadProgressReporter(
  total: number,
  onProgress: WorkspaceUploadProgressListener | undefined,
): { report(received: number): void; flush(): void } | undefined {
  if (onProgress === undefined) return undefined;
  const step = Math.max(256 * 1024, Math.ceil(total / 100));
  let last = -1;
  let finished = false;
  return {
    report(received: number): void {
      if (finished || !Number.isFinite(received) || received < 0) return;
      // 最终值在 commit 成功后由 flush 发送，确保 50% 代表对象已提交。
      if (received >= total) return;
      if (received < last) {
        // 重试重新计数：重置基准，不把百分比拉回。
        last = received;
        return;
      }
      if (received === last) return;
      if (received - last < step) return;
      last = received;
      onProgress({ received, total });
    },
    flush(): void {
      if (finished) return;
      finished = true;
      onProgress({ received: total, total });
    },
  };
}

/** 把 Blob 转成可计数读取的流；fetch 拉取时按实际读出字节上报。 */
function countedBody(
  blob: Blob,
  size: number,
  report: (received: number) => void,
): ReadableStream<Uint8Array> {
  const reader = blob.stream().getReader();
  let sent = 0;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { value, done } = await reader.read();
      if (done) {
        controller.close();
        return;
      }
      sent += value.byteLength;
      report(Math.min(sent, size));
      controller.enqueue(value);
    },
    async cancel(reason) {
      await reader.cancel(reason);
    },
  });
}

function repairableCommit(error: unknown): boolean {
  return (
    error instanceof ConnectError &&
    (error.code === Code.NotFound || error.code === Code.FailedPrecondition)
  );
}

function toBytes(chunk: Uint8Array): Uint8Array {
  return chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
}

async function* sliceBuffer(data: Uint8Array): AsyncGenerator<Uint8Array> {
  for (let offset = 0; offset < data.byteLength; offset += WORKSPACE_TRANSFER_CHUNK_BYTES) {
    yield data.subarray(
      offset,
      Math.min(offset + WORKSPACE_TRANSFER_CHUNK_BYTES, data.byteLength),
    );
  }
}
