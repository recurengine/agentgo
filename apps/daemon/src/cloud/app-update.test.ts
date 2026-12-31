import { describe, expect, it } from 'vitest';
import { create, toBinary } from '@bufbuild/protobuf';
import { Code } from '@connectrpc/connect';
import {
  CheckForcedUpdateReplySchema,
  CheckForcedUpdateRequestSchema,
  CheckUpdateReplySchema,
  CheckUpdateRequestSchema,
} from '@agentgo/proto/server';
import {
  CheckForcedUpdateRequestSchema as DaemonForcedUpdateRequestSchema,
} from '@agentgo/proto/daemon';
import { createDaemonAppUpdate } from './app-update.js';
import { CloudGateway } from './gateway.js';
import type { CloudSessionStore } from './session.js';

const encoder = new TextEncoder();

function envelope(flags: number, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(5 + data.length);
  out[0] = flags;
  new DataView(out.buffer).setUint32(1, data.length);
  out.set(data, 5);
  return out;
}

function unary<T extends { $typeName: string }>(
  schema: { runtime: never } | Parameters<typeof toBinary>[0],
  message: T,
): Response {
  const frame = envelope(0, toBinary(schema as Parameters<typeof toBinary>[0], message));
  const trailer = envelope(0x80, encoder.encode('grpc-status: 0\r\n'));
  const body = new Uint8Array(frame.length + trailer.length);
  body.set(frame);
  body.set(trailer, frame.length);
  return new Response(body as unknown as BodyInit, {
    status: 200,
    headers: { 'content-type': 'application/grpc-web+proto' },
  });
}

const serverForcedRequest = create(CheckForcedUpdateRequestSchema, {
  arch: 'arm64',
  format: 'zip',
  currentVersion: '0.1.0',
});
const serverUpdateRequest = create(CheckUpdateRequestSchema, {
  arch: 'arm64',
  format: 'zip',
  currentVersion: '0.1.0',
});

describe('daemon app update client', () => {
  it('强制升级检查携带设备标识与系统信息，不携带电脑列表', async () => {
    const captured: { url?: string; headers?: Headers } = {};
    const hooks = createDaemonAppUpdate({
      deviceId: () => 'daemon-device-1',
      serverUrl: () => 'https://api.example.com',
      platform: 'darwin',
      osVersion: '25.0',
      fetch: async (input, init) => {
        captured.url = String(input);
        captured.headers = new Headers(init?.headers);
        return unary(CheckForcedUpdateReplySchema, create(CheckForcedUpdateReplySchema, {}));
      },
    });
    await hooks.checkForcedUpdate(serverForcedRequest);
    expect(captured.url).toBe(
      'https://api.example.com/server.AppUpdateService/CheckForcedUpdate',
    );
    expect(captured.headers?.get('x-device-id')).toBe('daemon-device-1');
    expect(captured.headers?.get('x-os')).toBe('darwin');
    expect(captured.headers?.get('x-os-version')).toBe('25.0');
    expect(captured.headers?.has('x-computer-ids')).toBe(false);
  });

  it('检查更新不携带设备标识请求头', async () => {
    const captured: { headers?: Headers } = {};
    const hooks = createDaemonAppUpdate({
      deviceId: () => 'daemon-device-1',
      serverUrl: () => 'https://api.example.com',
      platform: 'darwin',
      osVersion: '25.0',
      fetch: async (_input, init) => {
        captured.headers = new Headers(init?.headers);
        return unary(CheckUpdateReplySchema, create(CheckUpdateReplySchema, {}));
      },
    });
    await hooks.checkUpdate(serverUpdateRequest);
    expect(captured.headers?.has('x-device-id')).toBe(false);
    expect(captured.headers?.has('x-os')).toBe(false);
  });
});

describe('cloud gateway update validation', () => {
  const gateway = new CloudGateway({} as CloudSessionStore, {
    checkForcedUpdate: async () => {
      throw new Error('unexpected call');
    },
    checkUpdate: async () => {
      throw new Error('unexpected call');
    },
  });

  it('缺少请求消息时返回无效参数', async () => {
    await expect(
      gateway.checkForcedUpdate(create(DaemonForcedUpdateRequestSchema, {})),
    ).rejects.toMatchObject({ code: Code.InvalidArgument });
  });
});
