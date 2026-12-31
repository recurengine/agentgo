import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Code, ConnectError } from '@connectrpc/connect';
import {
  CONTENT_HEADER_BYTES,
  ContentDecryptor,
  canonicalCiphertextSize,
  contentSha256Hex,
  generateSecretKey,
} from '@agentgo/crypto';
import type { ServerClients } from '@agentgo/client/server';
import type { CloudSessionStore } from '../cloud/session.js';
import { WorkspaceTransferService } from './workspace-transfer.js';

interface UploadRequest {
  body: Buffer;
  headers: IncomingHttpHeaders;
}

interface UploadServer {
  url: string;
  requests: UploadRequest[];
  close(): Promise<void>;
}

async function startUploadServer(
  status: (index: number) => number = () => 200,
): Promise<UploadServer> {
  const requests: UploadRequest[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      requests.push({ body: Buffer.concat(chunks), headers: request.headers });
      response.statusCode = status(requests.length - 1);
      response.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${address.port}/object`,
    requests,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
  };
}

function fakeCloud(clients: ServerClients, online = true): CloudSessionStore {
  return {
    view: () => ({
      loggedIn: online,
      offline: !online,
      serverUrl: 'http://localhost',
    }),
    withSession: async <T>(operation: (clients: ServerClients) => Promise<T>) =>
      operation(clients),
  } as unknown as CloudSessionStore;
}

function stagedHarness(
  key: string,
  options: { online?: boolean; exists?: boolean; ciphertextSize?: bigint } = {},
) {
  const appends: Uint8Array[] = [];
  let exists = options.exists === true;
  const begin = vi.fn(async () => ({
    mode: { case: 'staged' as const, value: { uploadId: 'upload-1' } },
  }));
  const append = vi.fn(async (request: { offset: bigint; data: Uint8Array }) => ({
    accepted: request.offset + BigInt(request.data.byteLength),
  }));
  const commit = vi.fn(async () => ({}));
  const abort = vi.fn(async () => ({}));
  const clients = {
    file: {
      statFile: async () => ({
        exists,
        ciphertextSize: options.ciphertextSize ?? 0n,
      }),
      beginFileUpload: begin,
      appendFileUpload: async (request: { offset: bigint; data: Uint8Array }) => {
        appends.push(request.data);
        return append(request);
      },
      commitFileUpload: commit,
      abortFileUpload: abort,
    },
  } as unknown as ServerClients;
  const service = new WorkspaceTransferService({
    cloud: fakeCloud(clients, options.online !== false),
    computerId: '42',
    pairingKey: key,
  });
  return { service, appends, begin, commit, abort, setExists: (value: boolean) => (exists = value) };
}

function directHarness(
  key: string,
  uploadURL: string,
  options: { exists?: boolean; ciphertextSize?: bigint } = {},
) {
  const begin = vi.fn(async (request: { plaintextSize: bigint }) => ({
    mode: {
      case: 'direct' as const,
      value: {
        uploadUrl: uploadURL,
        expiresAt: BigInt(Date.now() + 60_000),
        ciphertextSize: BigInt(canonicalCiphertextSize(Number(request.plaintextSize))),
      },
    },
  }));
  const commit = vi.fn(async () => ({}));
  const clients = {
    file: {
      statFile: async () => ({
        exists: options.exists === true,
        ciphertextSize: options.ciphertextSize ?? 0n,
      }),
      beginFileUpload: begin,
      commitFileUpload: commit,
    },
  } as unknown as ServerClients;
  return {
    service: new WorkspaceTransferService({
      cloud: fakeCloud(clients),
      computerId: '42',
      pairingKey: key,
      fetchImpl: globalThis.fetch,
    }),
    begin,
    commit,
  };
}

const servers: UploadServer[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
});

describe('WorkspaceTransferService', () => {
  it('encrypts and uploads staged frames, then commits', async () => {
    const key = generateSecretKey();
    const test = stagedHarness(key);
    const plaintext = Uint8Array.from({ length: 200_000 }, (_, index) => index % 253);
    const sha256 = contentSha256Hex(plaintext);
    const progress: Array<{ received: number; total: number }> = [];
    const result = await test.service.uploadBuffer(plaintext, sha256, (event) =>
      progress.push(event),
    );
    expect(result).toEqual({ sha256, size: plaintext.byteLength, uploaded: true });
    const expectedCiphertextSize = canonicalCiphertextSize(plaintext.byteLength);
    expect(progress.at(-1)).toEqual({
      received: expectedCiphertextSize,
      total: expectedCiphertextSize,
    });
    for (const [index, event] of progress.entries()) {
      const previous = progress[index - 1];
      if (previous !== undefined) expect(event.received).toBeGreaterThanOrEqual(previous.received);
    }
    expect(test.begin).toHaveBeenCalledOnce();
    expect(test.commit).toHaveBeenCalledWith({
      source: { case: 'uploadId', value: 'upload-1' },
    });
    expect(test.abort).not.toHaveBeenCalled();

    const ciphertext = Buffer.concat(test.appends.map((part) => Buffer.from(part)));
    expect(ciphertext.byteLength).toBeGreaterThan(CONTENT_HEADER_BYTES);
    const decryptor = new ContentDecryptor(key, sha256, plaintext.byteLength);
    const parts = decryptor.push(ciphertext);
    decryptor.finish();
    expect(Buffer.concat(parts.map((part) => Buffer.from(part))).equals(Buffer.from(plaintext))).toBe(true);
  });

  it('skips staged upload when the object exists with the expected size', async () => {
    const key = generateSecretKey();
    const plaintext = new Uint8Array([1, 2, 3]);
    const test = stagedHarness(key, {
      exists: true,
      ciphertextSize: BigInt(canonicalCiphertextSize(plaintext.byteLength)),
    });
    const progress: Array<{ received: number; total: number }> = [];
    const result = await test.service.uploadBuffer(
      plaintext,
      contentSha256Hex(plaintext),
      (event) => progress.push(event),
    );
    expect(result.uploaded).toBe(false);
    expect(progress).toEqual([]);
    expect(test.begin).not.toHaveBeenCalled();
    expect(test.commit).not.toHaveBeenCalled();
  });

  it('dedupes concurrent uploads of the same content', async () => {
    const key = generateSecretKey();
    const test = stagedHarness(key);
    const plaintext = new Uint8Array(1000).fill(9);
    const sha256 = contentSha256Hex(plaintext);
    await Promise.all([
      test.service.uploadBuffer(plaintext, sha256),
      test.service.uploadBuffer(plaintext, sha256),
    ]);
    expect(test.begin).toHaveBeenCalledOnce();
  });

  it('fails when file storage is unavailable', async () => {
    const test = stagedHarness(generateSecretKey(), { online: false });
    await expect(test.service.uploadBuffer(new Uint8Array([1]), 'a'.repeat(64))).rejects.toThrow(
      'file storage is unavailable',
    );
  });

  it('aborts staged upload when commit fails', async () => {
    const key = generateSecretKey();
    const test = stagedHarness(key);
    test.commit.mockRejectedValueOnce(new Error('commit failed'));
    await expect(
      test.service.uploadBuffer(new Uint8Array([1, 2]), contentSha256Hex(new Uint8Array([1, 2]))),
    ).rejects.toThrow('commit failed');
    expect(test.abort).toHaveBeenCalledOnce();
  });

  it('uploads ciphertext directly to a presigned URL and commits', async () => {
    const server = await startUploadServer();
    servers.push(server);
    const key = generateSecretKey();
    const test = directHarness(key, server.url);
    const plaintext = Uint8Array.from({ length: 200_000 }, (_, index) => index % 251);
    const sha256 = contentSha256Hex(plaintext);
    const expected = canonicalCiphertextSize(plaintext.byteLength);

    const progress: Array<{ received: number; total: number }> = [];
    const result = await test.service.uploadBuffer(plaintext, sha256, (event) =>
      progress.push(event),
    );
    expect(result).toEqual({ sha256, size: plaintext.byteLength, uploaded: true });
    expect(progress.at(-1)).toEqual({ received: expected, total: expected });
    for (const [index, event] of progress.entries()) {
      const previous = progress[index - 1];
      if (previous !== undefined) expect(event.received).toBeGreaterThanOrEqual(previous.received);
    }
    expect(server.requests).toHaveLength(1);
    const request = server.requests[0];
    if (request === undefined) throw new Error('missing request');
    expect(request.headers['x-cos-forbid-overwrite']).toBe('true');
    expect(Number(request.headers['content-length'])).toBe(expected);
    expect(request.body.byteLength).toBe(expected);

    const decryptor = new ContentDecryptor(key, sha256, plaintext.byteLength);
    const parts = decryptor.push(request.body);
    decryptor.finish();
    expect(Buffer.concat(parts.map((part) => Buffer.from(part))).equals(Buffer.from(plaintext))).toBe(true);

    expect(test.commit).toHaveBeenCalledWith({
      source: {
        case: 'direct',
        value: {
          computerId: 42n,
          keyId: expect.stringMatching(/^[0-9a-f]{32}$/),
          sha256,
          plaintextSize: BigInt(plaintext.byteLength),
        },
      },
    });
    expect(test.begin).toHaveBeenCalledOnce();
  });

  it('treats 409 as an existing object and still commits', async () => {
    const server = await startUploadServer(() => 409);
    servers.push(server);
    const plaintext = new Uint8Array(1000).fill(4);
    const test = directHarness(generateSecretKey(), server.url);
    await test.service.uploadBuffer(plaintext, contentSha256Hex(plaintext));
    expect(test.commit).toHaveBeenCalledOnce();
  });

  it('re-begins when the presigned URL is rejected', async () => {
    const server = await startUploadServer((index) => (index === 0 ? 403 : 200));
    servers.push(server);
    const plaintext = new Uint8Array(1000).fill(5);
    const test = directHarness(generateSecretKey(), server.url);
    await test.service.uploadBuffer(plaintext, contentSha256Hex(plaintext));
    expect(test.begin).toHaveBeenCalledTimes(2);
    expect(test.commit).toHaveBeenCalledOnce();
  });

  it('repairs a failed direct commit once', async () => {
    const server = await startUploadServer();
    servers.push(server);
    const plaintext = new Uint8Array(1000).fill(6);
    const test = directHarness(generateSecretKey(), server.url);
    test.commit.mockRejectedValueOnce(new ConnectError('repair', Code.FailedPrecondition));
    await test.service.uploadBuffer(plaintext, contentSha256Hex(plaintext));
    expect(test.begin).toHaveBeenCalledTimes(2);
    expect(test.commit).toHaveBeenCalledTimes(2);
    expect(server.requests).toHaveLength(2);
  });

  it('does not skip a mismatched existing object', async () => {
    const server = await startUploadServer();
    servers.push(server);
    const plaintext = new Uint8Array(10).fill(7);
    const test = directHarness(generateSecretKey(), server.url, {
      exists: true,
      ciphertextSize: 1n,
    });
    await test.service.uploadBuffer(plaintext, contentSha256Hex(plaintext));
    expect(test.begin).toHaveBeenCalledOnce();
  });

  it('skips a size-matched existing object', async () => {
    const server = await startUploadServer();
    servers.push(server);
    const plaintext = new Uint8Array(10).fill(8);
    const test = directHarness(generateSecretKey(), server.url, {
      exists: true,
      ciphertextSize: BigInt(canonicalCiphertextSize(plaintext.byteLength)),
    });
    await test.service.uploadBuffer(plaintext, contentSha256Hex(plaintext));
    expect(test.begin).not.toHaveBeenCalled();
    expect(server.requests).toHaveLength(0);
  });
});
