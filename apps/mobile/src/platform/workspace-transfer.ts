import { FileMode, type File } from 'expo-file-system';
import { fetch as expoFetch } from 'expo/fetch';
import {
  ContentDecryptor,
  deriveKeyID,
  type ContentFrameDecryptor,
} from '@agentgo/crypto';
import {
  WORKSPACE_DOWNLOAD_CHUNK_BYTES,
  WORKSPACE_PRESIGN_REFRESH_LIMIT,
  type MobileMethod,
  type MobileStagedWorkspaceContent,
} from '@agentgo/core/mobile';
import type { ServerAuth, ServerClients } from '@agentgo/client/server';
import { messages as zh, type Messages } from '@agentgo/i18n';
import { createMobileServerClients } from './server.js';
import { contentCrypto } from '../../modules/content-crypto/src/index.js';
import type { PreviewCache, PreviewCacheEntry, PreviewScope } from './preview-cache.js';
import { mimeTypeForName, type PreviewContentKind } from './preview-cache.js';

export interface WorkspaceTransferOptions {
  serverUrl: string;
  computerId: string;
  deviceId: string;
  pairingKey: string;
  auth: ServerAuth;
  createServer?: (baseUrl: string, auth?: ServerAuth) => ServerClients;
  /** 测试注入；缺省使用原生 SHA-256 摘要。 */
  digestFile?: (file: File) => Promise<string>;
  /** 测试注入；缺省使用 expo/fetch。 */
  fetchImpl?: typeof fetch;
  /** 单次 Range 下载的密文字节数；测试可调小。 */
  chunkBytes?: number;
  /** 用户可见错误文案；缺省使用简体中文。 */
  messages?: Messages;
}

export interface WorkspaceDownloadProgress {
  received: number;
  total: number;
}

/** The request surface stage needs; shared RelayPort and MobileRelayClient both fit. */
export interface WorkspaceStageRelay {
  request(
    method: MobileMethod,
    params: Record<string, unknown>,
    options?: { timeout?: number },
  ): Promise<unknown>;
}

export interface WorkspaceTransferPort {
  stage(
    relay: WorkspaceStageRelay,
    sessionId: string,
    kind: PreviewContentKind,
    path: string,
    transferId?: string,
  ): Promise<MobileStagedWorkspaceContent>;
  download(
    staged: MobileStagedWorkspaceContent,
    cache: PreviewCache,
    scope: PreviewScope,
    originalName: string,
    onProgress?: (progress: WorkspaceDownloadProgress) => void,
  ): Promise<PreviewCacheEntry>;
}

const STAGE_TIMEOUT_MS = 5 * 60 * 1000;
const WORKSPACE_REQUEST_TIMEOUT_MS = 60 * 1000;
const URL_EXPIRY_MARGIN_MS = 30 * 1000;

function isAbortError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === 'AbortError' || error.name === 'TimeoutError')
  );
}

const nativeCrypto = contentCrypto;
const nativeFrameDecryptor: ContentFrameDecryptor | undefined =
  nativeCrypto === null
    ? undefined
    : {
        decrypt(key, nonce, aad, sealed) {
          return nativeCrypto.decryptFrame(key, nonce, aad, sealed);
        },
      };

class DownloadURLExpiredError extends Error {}
class DownloadObjectMissingError extends Error {}

type DownloadGrant = Awaited<
  ReturnType<ServerClients['file']['getFileDownloadURL']>
>;

/** 移动端文件存储传输：stage、直连或服务端下载、解密、校验与落盘。 */
export class WorkspaceTransfer implements WorkspaceTransferPort {
  private readonly fetchImpl: typeof fetch;
  private readonly chunkBytes: number;
  private readonly messages: Messages;

  constructor(private readonly options: WorkspaceTransferOptions) {
    this.messages = options.messages ?? zh;
    this.fetchImpl =
      options.fetchImpl ?? (expoFetch as unknown as typeof fetch);
    this.chunkBytes = options.chunkBytes ?? WORKSPACE_DOWNLOAD_CHUNK_BYTES;
  }

  async stage(
    relay: WorkspaceStageRelay,
    sessionId: string,
    kind: PreviewContentKind,
    path: string,
    transferId?: string,
  ): Promise<MobileStagedWorkspaceContent> {
    const result = (await relay.request(
      'stage_workspace_content',
      {
        sessionId,
        kind,
        path,
        ...(transferId === undefined ? {} : { transferId }),
      },
      { timeout: STAGE_TIMEOUT_MS },
    )) as MobileStagedWorkspaceContent;
    if (result.error !== undefined && result.error.length > 0) {
      throw new Error(result.error);
    }
    if (result.sha256.length === 0) {
      throw new Error(this.messages.mobile.files.storageNoContentId);
    }
    return result;
  }

  async download(
    staged: MobileStagedWorkspaceContent,
    cache: PreviewCache,
    scope: PreviewScope,
    originalName: string,
    onProgress?: (progress: WorkspaceDownloadProgress) => void,
  ): Promise<PreviewCacheEntry> {
    const cached = await cache.lookup(scope);
    if (cached !== null) return cached;

    const clients = this.options.createServer === undefined
      ? createMobileServerClients(
          this.options.serverUrl,
          this.options.auth,
          WORKSPACE_REQUEST_TIMEOUT_MS,
        )
      : this.options.createServer(this.options.serverUrl, this.options.auth);
    const keyId = deriveKeyID(this.options.pairingKey);
    const temp = await cache.createTempFile(originalName);
    const handle = temp.file.open(FileMode.WriteOnly);
    cache.pin(staged.sha256);
    let closed = false;
    try {
      const decryptor = new ContentDecryptor(
        this.options.pairingKey,
        staged.sha256,
        staged.size,
        nativeFrameDecryptor,
      );
      let grant = await this.getDownloadGrant(clients, keyId, staged.sha256);
      let offset = 0;
      let refreshes = 0;
      for (;;) {
        let data: Uint8Array;
        let total: number;
        let eof: boolean;
        if (grant.mode.case === 'direct') {
          const direct = grant.mode.value;
          total = Number(direct.ciphertextSize);
          if (
            Date.now() + URL_EXPIRY_MARGIN_MS >= Number(direct.expiresAt) &&
            refreshes < WORKSPACE_PRESIGN_REFRESH_LIMIT
          ) {
            grant = await this.getDownloadGrant(clients, keyId, staged.sha256);
            refreshes += 1;
            continue;
          }
          try {
            data = await this.fetchDirectChunk(direct.downloadUrl, offset, total);
          } catch (error) {
            if (
              error instanceof DownloadURLExpiredError &&
              refreshes < WORKSPACE_PRESIGN_REFRESH_LIMIT
            ) {
              grant = await this.getDownloadGrant(clients, keyId, staged.sha256);
              refreshes += 1;
              continue;
            }
            if (error instanceof DownloadObjectMissingError) {
              throw new Error(this.messages.mobile.files.fileExpired);
            }
            throw error;
          }
          eof = offset + data.byteLength >= total;
        } else if (grant.mode.case === 'proxied') {
          const reply = await clients.file.readFileChunk({
            computerId: BigInt(this.options.computerId),
            deviceId: this.options.deviceId,
            keyId,
            sha256: staged.sha256,
            offset: BigInt(offset),
            length: BigInt(this.chunkBytes),
          });
          data = reply.data;
          total = Number(reply.totalSize);
          eof = reply.eof;
        } else {
          throw new Error(this.messages.mobile.files.storageNoDownloadMode);
        }

        offset += data.byteLength;
        for (const plaintext of decryptor.push(data)) {
          await handle.writeBytes(plaintext);
        }
        onProgress?.({ received: offset, total });
        if (eof) break;
        if (data.byteLength === 0) {
          throw new Error(this.messages.mobile.files.downloadInterrupted);
        }
      }
      decryptor.finish();
      handle.close();
      closed = true;
      if (temp.file.size !== staged.size) {
        throw new Error(this.messages.mobile.files.sizeMismatch);
      }
      const digest =
        this.options.digestFile === undefined
          ? await temp.file.digest('SHA-256')
          : await this.options.digestFile(temp.file);
      if (digest.toLowerCase() !== staged.sha256.toLowerCase()) {
        throw new Error(this.messages.mobile.files.checksumMismatch);
      }
      return await cache.adopt(scope, temp.directory, {
        sha256: staged.sha256,
        size: staged.size,
        binary: staged.binary,
        originalName,
        mimeType: mimeTypeForName(originalName),
        fileName: temp.fileName,
      });
    } catch (error) {
      if (!closed) handle.close();
      if (temp.directory.exists) temp.directory.delete();
      throw error;
    } finally {
      cache.unpin(staged.sha256);
    }
  }

  private async getDownloadGrant(
    clients: ServerClients,
    keyId: string,
    sha256: string,
  ): Promise<DownloadGrant> {
    return await clients.file.getFileDownloadURL({
      computerId: BigInt(this.options.computerId),
      deviceId: this.options.deviceId,
      keyId,
      sha256,
    });
  }

  private async fetchDirectChunk(
    url: string,
    offset: number,
    total: number,
  ): Promise<Uint8Array> {
    const remaining = total - offset;
    const expected = Math.min(this.chunkBytes, remaining);
    if (expected <= 0) return new Uint8Array();
    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(),
      WORKSPACE_REQUEST_TIMEOUT_MS,
    );
    try {
      let response: Response;
      try {
        response = await this.fetchImpl(url, {
          headers: {
            Range: `bytes=${offset}-${offset + expected - 1}`,
          },
          signal: controller.signal,
        });
      } catch (error) {
        if (error instanceof DownloadURLExpiredError) throw error;
        if (isAbortError(error)) {
          throw new Error(this.messages.mobile.files.downloadFailed);
        }
        throw new Error(
          error instanceof Error ? error.message : this.messages.mobile.files.downloadFailed,
        );
      }
      if (response.status === 401 || response.status === 403) {
        throw new DownloadURLExpiredError('download url expired');
      }
      if (response.status === 404) {
        throw new DownloadObjectMissingError('download object missing');
      }
      if (!response.ok) {
        throw new Error(
          this.messages.mobile.files.downloadFailedWithStatus.replace(
            '{status}',
            String(response.status),
          ),
        );
      }
      let buffer: ArrayBuffer;
      try {
        // 计时范围必须覆盖响应体读取：代理发完响应头后卡住 body 时也要及时中止。
        buffer = await response.arrayBuffer();
      } catch (error) {
        if (
          error instanceof DownloadURLExpiredError ||
          error instanceof DownloadObjectMissingError
        ) {
          throw error;
        }
        if (isAbortError(error)) {
          throw new Error(this.messages.mobile.files.downloadFailed);
        }
        throw new Error(
          error instanceof Error ? error.message : this.messages.mobile.files.downloadFailed,
        );
      }
      const data = new Uint8Array(buffer);
      if (response.status === 200) {
        if (offset !== 0 || data.byteLength !== total) {
          throw new Error(this.messages.mobile.files.rangeUnsupported);
        }
        return data;
      }
      if (data.byteLength !== expected) {
        throw new Error(this.messages.mobile.files.downloadInterrupted);
      }
      return data;
    } finally {
      clearTimeout(timer);
    }
  }
}
