import { describe, expect, it } from 'vitest';
import { create, fromBinary, toBinary } from '@bufbuild/protobuf';
import {
  CheckForcedUpdateReplySchema,
  CheckUpdateReplySchema,
} from '@agentgo/proto/server';
import {
  CheckForcedUpdateReplySchema as DaemonCheckForcedUpdateReplySchema,
  CheckForcedUpdateRequestSchema as DaemonCheckForcedUpdateRequestSchema,
  CheckUpdateReplySchema as DaemonCheckUpdateReplySchema,
  CheckUpdateRequestSchema as DaemonCheckUpdateRequestSchema,
} from '@agentgo/proto/daemon';
import { checkForcedUpdateViaDaemon, checkUpdateViaDaemon } from './daemon-update.js';

function unary<T extends { $typeName: string }>(
  schema: Parameters<typeof toBinary>[0],
  message: T,
): Response {
  return new Response(toBinary(schema, message) as unknown as BodyInit, {
    status: 200,
    headers: { 'content-type': 'application/proto' },
  });
}

function requestBody(init: RequestInit | undefined): Uint8Array {
  const body = init?.body;
  if (body instanceof Uint8Array) return body;
  throw new Error('expected Uint8Array request body');
}

const options = {
  platform: 'macos' as const,
  arch: 'arm64',
  format: 'zip',
  currentVersion: '0.1.0',
};

describe('desktop daemon update client', () => {
  it('经本地 Daemon 发起强制升级检查并映射结果', async () => {
    let url = '';
    let authorization: string | null = null;
    const captured: {
      decoded?: ReturnType<typeof create<typeof DaemonCheckForcedUpdateRequestSchema>>;
    } = {};
    const fetchImpl: typeof fetch = async (input, init) => {
      url = String(input);
      authorization = new Headers(init?.headers).get('authorization');
      captured.decoded = fromBinary(DaemonCheckForcedUpdateRequestSchema, requestBody(init));
      return unary(
        DaemonCheckForcedUpdateReplySchema,
        create(DaemonCheckForcedUpdateReplySchema, {
          reply: create(CheckForcedUpdateReplySchema, {
            required: true,
            latest: {
              version: '0.2.0',
              tag: 'v0.2.0',
              arch: 'arm64',
              format: 'zip',
              fileName: 'agentgo.zip',
              sizeBytes: 2n,
              sha256: 'b'.repeat(64),
              downloadUrl: 'https://downloads.example.com/agentgo.zip',
            },
          }),
        }),
      );
    };
    const result = await checkForcedUpdateViaDaemon(
      { port: 12345, token: 'local-token' },
      options,
      fetchImpl,
    );
    expect(url).toBe('http://127.0.0.1:12345/daemon.CloudService/CheckForcedUpdate');
    expect(authorization).toBe('Bearer local-token');
    expect(captured.decoded?.request?.currentVersion).toBe('0.1.0');
    expect(result.required).toBe(true);
    expect(result.latest?.version).toBe('0.2.0');
    expect(result.latest?.sizeBytes).toBe(2);
  });

  it('经本地 Daemon 发起检查更新', async () => {
    const captured: {
      decoded?: ReturnType<typeof create<typeof DaemonCheckUpdateRequestSchema>>;
    } = {};
    const fetchImpl: typeof fetch = async (_input, init) => {
      captured.decoded = fromBinary(DaemonCheckUpdateRequestSchema, requestBody(init));
      return unary(
        DaemonCheckUpdateReplySchema,
        create(DaemonCheckUpdateReplySchema, {
          reply: create(CheckUpdateReplySchema, { updateAvailable: false }),
        }),
      );
    };
    const result = await checkUpdateViaDaemon(
      { port: 12346, token: 'local-token' },
      options,
      fetchImpl,
    );
    expect(captured.decoded?.request?.currentVersion).toBe('0.1.0');
    expect(result.updateAvailable).toBe(false);
    expect(result.latest).toBeNull();
  });
});
