import { Buffer } from 'buffer';
import { Directory, Paths } from 'expo-file-system';
import type { ServerAuth, ServerClients } from '@agentgo/client/server';
import {
  ContentEncryptor,
  contentSha256Hex,
  generateSecretKey,
} from '@agentgo/crypto';
import type { MobileRelayClient } from '../relay';
import { PreviewCache } from '../preview-cache';
import { WorkspaceTransfer } from '../workspace-transfer';

function root(name: string): Directory {
  const directory = new Directory(Paths.document, `workspace-transfer-test-${name}`);
  if (directory.exists) directory.delete();
  return directory;
}

function concat(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const output = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.byteLength;
  }
  return output;
}

function encrypt(key: string, plaintext: Uint8Array): Uint8Array {
  const sha256 = contentSha256Hex(plaintext);
  const encryptor = new ContentEncryptor(key, sha256);
  const parts: Uint8Array[] = [encryptor.headerBytes()];
  parts.push(encryptor.push(plaintext));
  encryptor.finish(plaintext.byteLength);
  return concat(parts);
}

function fakeResponse(data: Uint8Array, status: number): Response {
  const body = data.buffer.slice(
    data.byteOffset,
    data.byteOffset + data.byteLength,
  ) as ArrayBuffer;
  return {
    status,
    ok: status >= 200 && status < 300,
    arrayBuffer: async () => body,
    text: async () => '',
  } as unknown as Response;
}

function rangeFetch(
  ciphertext: Uint8Array,
  statuses: number[] = [],
): { fetchImpl: typeof fetch; ranges: Array<{ start: number; end: number }> } {
  const ranges: Array<{ start: number; end: number }> = [];
  let index = 0;
  const fetchImpl = (async (_url: RequestInfo | URL, init?: RequestInit) => {
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const match = /bytes=(\d+)-(\d+)/.exec(headers.Range ?? '');
    if (match === null) throw new Error('missing range');
    const start = Number(match[1]);
    const end = Number(match[2]);
    ranges.push({ start, end });
    const status = statuses[index] ?? 206;
    index += 1;
    if (status !== 200 && status !== 206) {
      return fakeResponse(new Uint8Array(), status);
    }
    return fakeResponse(ciphertext.subarray(start, end + 1), status);
  }) as typeof fetch;
  return { fetchImpl, ranges };
}

function proxiedClients(ciphertext: Uint8Array): {
  clients: ServerClients;
  readCalls: Array<{ offset: number; length: number }>;
  downloadURLs: number;
} {
  const readCalls: Array<{ offset: number; length: number }> = [];
  let downloadURLs = 0;
  const clients = {
    file: {
      getFileDownloadURL: async () => {
        downloadURLs += 1;
        return {
          mode: {
            case: 'proxied',
            value: { ciphertextSize: BigInt(ciphertext.byteLength) },
          },
        };
      },
      readFileChunk: async (request: { offset: bigint; length: bigint }) => {
        const offset = Number(request.offset);
        const length = Number(request.length);
        readCalls.push({ offset, length });
        const end = Math.min(offset + length, ciphertext.byteLength);
        return {
          data: ciphertext.subarray(offset, end),
          eof: end >= ciphertext.byteLength,
          totalSize: BigInt(ciphertext.byteLength),
        };
      },
    },
  } as unknown as ServerClients;
  return {
    clients,
    readCalls,
    get downloadURLs() {
      return downloadURLs;
    },
  };
}

function directClients(ciphertext: Uint8Array): {
  clients: ServerClients;
  downloadURLs: () => number;
} {
  let downloadURLs = 0;
  const clients = {
    file: {
      getFileDownloadURL: async () => {
        downloadURLs += 1;
        return {
          mode: {
            case: 'direct',
            value: {
              downloadUrl: 'https://cos.example/download',
              expiresAt: BigInt(Date.now() + 60_000),
              ciphertextSize: BigInt(ciphertext.byteLength),
            },
          },
        };
      },
    },
  } as unknown as ServerClients;
  return { clients, downloadURLs: () => downloadURLs };
}

function transferOptions(
  key: string,
  createServer: () => ServerClients,
  extras: { fetchImpl?: typeof fetch; chunkBytes?: number } = {},
) {
  return {
    serverUrl: 'http://localhost',
    computerId: '42',
    deviceId: 'device-1',
    pairingKey: key,
    auth: {} as ServerAuth,
    createServer,
    digestFile: async (file: { bytes(): Promise<Uint8Array> }) =>
      contentSha256Hex(await file.bytes()),
    ...extras,
  };
}

describe('WorkspaceTransfer', () => {
  it('downloads proxied ciphertext chunks, decrypts and caches plaintext', async () => {
    const directory = root('proxied');
    const cache = new PreviewCache({ root: directory, maxBytes: 1024 * 1024 });
    const key = generateSecretKey();
    const plaintext = new Uint8Array(300_000).fill(7);
    const ciphertext = encrypt(key, plaintext);
    const sha256 = contentSha256Hex(plaintext);
    const fake = proxiedClients(ciphertext);
    const transfer = new WorkspaceTransfer(
      transferOptions(key, () => fake.clients),
    );
    const scope = {
      computerId: 'computer-1',
      sessionId: 'session-1',
      kind: 'file' as const,
      path: 'large.txt',
      size: plaintext.byteLength,
      updatedAt: 1,
    };
    const progress: number[] = [];
    const entry = await transfer.download(
      { sha256, size: plaintext.byteLength, binary: false },
      cache,
      scope,
      'large.txt',
      (value) => progress.push(value.received),
    );
    expect(entry.sha256).toBe(sha256);
    expect(entry.size).toBe(plaintext.byteLength);
    expect(fake.readCalls.length).toBeGreaterThan(0);
    expect(fake.readCalls[0]?.length).toBe(4 * 1024 ** 2);
    expect(fake.downloadURLs).toBe(1);
    expect(progress.at(-1)).toBe(ciphertext.byteLength);
    const read = await cache.readText(entry, plaintext.byteLength);
    expect(Buffer.byteLength(read.text)).toBe(plaintext.byteLength);

    const before = fake.readCalls.length;
    await transfer.download(
      { sha256, size: plaintext.byteLength, binary: false },
      cache,
      scope,
      'large.txt',
    );
    expect(fake.readCalls.length).toBe(before);
    expect(fake.downloadURLs).toBe(1);
    directory.delete();
  });

  it('rejects tampered proxied ciphertext and leaves no cache entry', async () => {
    const directory = root('tamper');
    const cache = new PreviewCache({ root: directory, maxBytes: 1024 * 1024 });
    const key = generateSecretKey();
    const plaintext = new Uint8Array(1000).fill(3);
    const ciphertext = encrypt(key, plaintext);
    const index = ciphertext.byteLength - 1;
    ciphertext[index] = (ciphertext[index] ?? 0) ^ 0xff;
    const fake = proxiedClients(ciphertext);
    const transfer = new WorkspaceTransfer(
      transferOptions(key, () => fake.clients),
    );
    const scope = {
      computerId: 'computer-1',
      sessionId: 'session-1',
      kind: 'file' as const,
      path: 'broken.txt',
      size: plaintext.byteLength,
      updatedAt: 1,
    };
    await expect(
      transfer.download(
        { sha256: contentSha256Hex(plaintext), size: plaintext.byteLength, binary: false },
        cache,
        scope,
        'broken.txt',
      ),
    ).rejects.toThrow();
    expect(await cache.lookup(scope)).toBeNull();
    directory.delete();
  });

  it('downloads direct ciphertext with ranged requests and caches it', async () => {
    const directory = root('direct');
    const cache = new PreviewCache({ root: directory, maxBytes: 1024 * 1024 });
    const key = generateSecretKey();
    const plaintext = new Uint8Array(300_000).fill(9);
    const ciphertext = encrypt(key, plaintext);
    const sha256 = contentSha256Hex(plaintext);
    const direct = directClients(ciphertext);
    const ranged = rangeFetch(ciphertext);
    const transfer = new WorkspaceTransfer(
      transferOptions(key, () => direct.clients, {
        fetchImpl: ranged.fetchImpl,
        chunkBytes: 1000,
      }),
    );
    const scope = {
      computerId: 'computer-1',
      sessionId: 'session-1',
      kind: 'file' as const,
      path: 'large.bin',
      size: plaintext.byteLength,
      updatedAt: 1,
    };
    const entry = await transfer.download(
      { sha256, size: plaintext.byteLength, binary: true },
      cache,
      scope,
      'large.bin',
    );
    expect(entry.sha256).toBe(sha256);
    expect(ranged.ranges.length).toBeGreaterThan(1);
    expect(ranged.ranges[0]).toEqual({ start: 0, end: 999 });
    expect(direct.downloadURLs()).toBe(1);

    const before = ranged.ranges.length;
    await transfer.download(
      { sha256, size: plaintext.byteLength, binary: true },
      cache,
      scope,
      'large.bin',
    );
    expect(ranged.ranges.length).toBe(before);
    directory.delete();
  });

  it('re-signs an expired direct download URL and resumes', async () => {
    const directory = root('direct-refresh');
    const cache = new PreviewCache({ root: directory, maxBytes: 1024 * 1024 });
    const key = generateSecretKey();
    const plaintext = new Uint8Array(10_000).fill(5);
    const ciphertext = encrypt(key, plaintext);
    const direct = directClients(ciphertext);
    const ranged = rangeFetch(ciphertext, [403, 206]);
    const transfer = new WorkspaceTransfer(
      transferOptions(key, () => direct.clients, {
        fetchImpl: ranged.fetchImpl,
        chunkBytes: 1000,
      }),
    );
    const scope = {
      computerId: 'computer-1',
      sessionId: 'session-1',
      kind: 'file' as const,
      path: 'refresh.bin',
      size: plaintext.byteLength,
      updatedAt: 1,
    };
    const entry = await transfer.download(
      { sha256: contentSha256Hex(plaintext), size: plaintext.byteLength, binary: true },
      cache,
      scope,
      'refresh.bin',
    );
    expect(entry.sha256).toBe(contentSha256Hex(plaintext));
    expect(direct.downloadURLs()).toBe(2);
    directory.delete();
  });

  it('does not re-sign a missing direct object', async () => {
    const directory = root('direct-missing');
    const cache = new PreviewCache({ root: directory, maxBytes: 1024 * 1024 });
    const key = generateSecretKey();
    const plaintext = new Uint8Array(1000).fill(2);
    const ciphertext = encrypt(key, plaintext);
    const direct = directClients(ciphertext);
    const ranged = rangeFetch(ciphertext, [404]);
    const transfer = new WorkspaceTransfer(
      transferOptions(key, () => direct.clients, {
        fetchImpl: ranged.fetchImpl,
        chunkBytes: 1000,
      }),
    );
    const scope = {
      computerId: 'computer-1',
      sessionId: 'session-1',
      kind: 'file' as const,
      path: 'missing.bin',
      size: plaintext.byteLength,
      updatedAt: 1,
    };
    await expect(
      transfer.download(
        { sha256: contentSha256Hex(plaintext), size: plaintext.byteLength, binary: true },
        cache,
        scope,
        'missing.bin',
      ),
    ).rejects.toThrow('文件已过期');
    expect(direct.downloadURLs()).toBe(1);
    expect(await cache.lookup(scope)).toBeNull();
    directory.delete();
  });

  it('rejects a full 200 response for a non-zero range', async () => {
    const directory = root('direct-200');
    const cache = new PreviewCache({ root: directory, maxBytes: 1024 * 1024 });
    const key = generateSecretKey();
    const plaintext = new Uint8Array(10_000).fill(4);
    const ciphertext = encrypt(key, plaintext);
    const direct = directClients(ciphertext);
    const ranged = rangeFetch(ciphertext, [206, 200]);
    const transfer = new WorkspaceTransfer(
      transferOptions(key, () => direct.clients, {
        fetchImpl: ranged.fetchImpl,
        chunkBytes: 1000,
      }),
    );
    const scope = {
      computerId: 'computer-1',
      sessionId: 'session-1',
      kind: 'file' as const,
      path: 'range.bin',
      size: plaintext.byteLength,
      updatedAt: 1,
    };
    await expect(
      transfer.download(
        { sha256: contentSha256Hex(plaintext), size: plaintext.byteLength, binary: true },
        cache,
        scope,
        'range.bin',
      ),
    ).rejects.toThrow('范围下载');
    directory.delete();
  });

  it('stages content through the relay with a long timeout', async () => {
    const calls: Array<{ method: string; params: Record<string, unknown>; options?: unknown }> = [];
    const relay = {
      request: async (
        method: string,
        params: Record<string, unknown>,
        options?: unknown,
      ) => {
        calls.push({ method, params, options });
        return { sha256: 'a'.repeat(64), size: 10, binary: false, error: '' };
      },
    } as unknown as MobileRelayClient;
    const transfer = new WorkspaceTransfer(
      transferOptions(generateSecretKey(), () => ({}) as ServerClients),
    );
    const result = await transfer.stage(relay, 'session-1', 'diff', 'src/a.ts');
    expect(result.sha256).toBe('a'.repeat(64));
    expect(calls[0]?.method).toBe('stage_workspace_content');
    expect(calls[0]?.params).not.toHaveProperty('transferId');
    expect(calls[0]?.options).toEqual({ timeout: 5 * 60 * 1000 });

    await transfer.stage(relay, 'session-1', 'diff', 'src/a.ts', 'transfer-1');
    expect(calls[1]?.params).toMatchObject({ transferId: 'transfer-1' });
  });
});

describe('[mobile-remote-access/workspace-download-timeout] 分块下载超时覆盖响应体', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('响应头到达后响应体挂起会在超时后中止并映射为下载失败', async () => {
    jest.useFakeTimers();
    const seen: { signal: AbortSignal | null } = { signal: null };
    let bodyRequested = false;
    const fetchImpl = jest.fn(
      (_url: RequestInfo | URL, init?: RequestInit) => {
        seen.signal = init?.signal ?? null;
        return Promise.resolve({
          status: 206,
          ok: true,
          arrayBuffer: () => {
            bodyRequested = true;
            return new Promise<ArrayBuffer>((_resolve, reject) => {
              init?.signal?.addEventListener('abort', () => {
                reject(
                  Object.assign(new Error('The operation was aborted.'), {
                    name: 'AbortError',
                  }),
                );
              });
            });
          },
        } as unknown as Response);
      },
    ) as unknown as typeof fetch;
    const transfer = new WorkspaceTransfer(
      transferOptions(generateSecretKey(), () => ({}) as ServerClients, {
        fetchImpl,
        chunkBytes: 10,
      }),
    );
    const chunk = (
      transfer as unknown as {
        fetchDirectChunk(url: string, offset: number, total: number): Promise<Uint8Array>;
      }
    ).fetchDirectChunk('https://cos.example/download', 0, 10);
    for (let index = 0; index < 20 && !bodyRequested; index += 1) {
      await Promise.resolve();
    }
    expect(bodyRequested).toBe(true);
    expect(jest.getTimerCount()).toBe(1);
    jest.advanceTimersByTime(60_000);
    await expect(chunk).rejects.toThrow('文件下载失败');
    expect(seen.signal?.aborted).toBe(true);
    expect(jest.getTimerCount()).toBe(0);
  });
});
