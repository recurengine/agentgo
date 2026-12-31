import { create, fromBinary, toBinary } from '@bufbuild/protobuf';
import type { GenMessage } from '@bufbuild/protobuf/codegenv2';
import { Code, ConnectError } from '@connectrpc/connect';
import { setTrailerStatus } from '@connectrpc/connect/protocol-grpc';
import {
  RefreshReplySchema,
  RefreshRequestSchema,
  ServerErrorCode,
  ServerErrorDetailSchema,
  SessionTokensSchema,
} from '@agentgo/proto/server';
import type { ServerAuthTokens } from '@agentgo/client/server';
import { createMobileAuth } from '../auth';
import { appLog } from '../logging/index.js';
import { newState, type MobileState } from '../storage';

function envelope(flags: number, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(5 + data.length);
  out[0] = flags;
  new DataView(out.buffer).setUint32(1, data.length);
  out.set(data, 5);
  return out;
}

function unary<T extends { $typeName: string }>(schema: GenMessage<T>, message: T): Response {
  const encoder = new TextEncoder();
  const messageFrame = envelope(0, toBinary(schema, message));
  const trailer = envelope(0x80, encoder.encode('grpc-status: 0\r\n'));
  const body = new Uint8Array(messageFrame.length + trailer.length);
  body.set(messageFrame);
  body.set(trailer, messageFrame.length);
  return new Response(body as unknown as BodyInit, {
    status: 200,
    headers: { 'content-type': 'application/grpc-web+proto' },
  });
}

function failure(): Response {
  const headers = new Headers();
  setTrailerStatus(
    headers,
    new ConnectError('rejected', Code.Unknown, undefined, [
      {
        desc: ServerErrorDetailSchema,
        value: create(ServerErrorDetailSchema, {
          code: ServerErrorCode.REFRESH_TOKEN_INVALID,
          message: 'refresh token is invalid',
        }),
      },
    ]),
  );
  let lines = '';
  headers.forEach((value, key) => {
    lines += `${key}: ${value}\r\n`;
  });
  return new Response(
    envelope(0x80, new TextEncoder().encode(lines)) as unknown as BodyInit,
    { status: 200, headers: { 'content-type': 'application/grpc-web+proto' } },
  );
}

function stateWithTokens(accessExpiresAt: number): MobileState {
  const state = newState('http://server');
  state.accessToken = 'access-1';
  state.refreshToken = 'refresh-1';
  state.accessExpiresAt = accessExpiresAt;
  state.refreshExpiresAt = Date.now() + 30 * 24 * 60 * 60_000;
  return state;
}

function refreshReply(access: string, refresh: string): Response {
  return unary(
    RefreshReplySchema,
    create(RefreshReplySchema, {
      tokens: create(SessionTokensSchema, {
        accessToken: access,
        refreshToken: refresh,
        accessExpiresAt: BigInt(Date.now() + 15 * 60_000),
        refreshExpiresAt: BigInt(Date.now() + 30 * 24 * 60 * 60_000),
      }),
    }),
  );
}

function refreshTokenOf(init: RequestInit | undefined): string {
  const body = init?.body;
  if (!(body instanceof Uint8Array)) throw new Error('expected request body');
  return fromBinary(RefreshRequestSchema, body.subarray(5)).refreshToken;
}

describe('[mobile-remote-access/token-refresh] 移动端凭据源', () => {
  it('access 过期时刷新并持久化轮换后的四项令牌', async () => {
    let state = stateWithTokens(Date.now() - 1);
    const writes: Array<ServerAuthTokens | null> = [];
    const fetchImpl = jest.fn(async () => refreshReply('access-2', 'refresh-2'));
    const auth = createMobileAuth({
      serverUrl: 'http://server',
      fetch: fetchImpl as unknown as typeof globalThis.fetch,
      read: () => state,
      write: async (tokens) => {
        writes.push(tokens);
        if (tokens === null) {
          state = { ...state, accessToken: null, refreshToken: null };
        } else {
          state = { ...state, ...tokens };
        }
      },
    });

    await expect(auth.getAccessToken()).resolves.toBe('access-2');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(writes).toHaveLength(1);
    expect(state).toMatchObject({ accessToken: 'access-2', refreshToken: 'refresh-2' });
  });

  it('refresh 被拒绝时清空令牌并通知登录失效', async () => {
    let state = stateWithTokens(Date.now() - 1);
    const onAuthLost = jest.fn();
    const auth = createMobileAuth({
      serverUrl: 'http://server',
      fetch: (async () => failure()) as unknown as typeof globalThis.fetch,
      read: () => state,
      write: async (tokens) => {
        if (tokens === null) {
          state = { ...state, accessToken: null, refreshToken: null };
        } else {
          state = { ...state, ...tokens };
        }
      },
      onAuthLost,
    });

    await expect(auth.getAccessToken()).resolves.toBeNull();
    expect(onAuthLost).toHaveBeenCalledTimes(1);
    expect(state.accessToken).toBeNull();
    expect(state.refreshToken).toBeNull();
  });
});

describe('[mobile-remote-access/refresh-failure-log] 刷新失败诊断日志', () => {
  it('刷新网络失败记录 refresh_failed 且不含令牌，保留登录态', async () => {
    const warn = jest.spyOn(appLog, 'warn').mockImplementation(() => undefined);
    try {
      const state = stateWithTokens(Date.now() - 1);
      const onAuthLost = jest.fn();
      const fetchImpl = jest.fn(async () => {
        throw new TypeError('The network connection was lost.');
      });
      const auth = createMobileAuth({
        serverUrl: 'http://server',
        fetch: fetchImpl as unknown as typeof globalThis.fetch,
        read: () => state,
        write: async () => undefined,
        refreshRetryDelayMs: 0,
        onAuthLost,
      });

      await expect(auth.getAccessToken()).rejects.toThrow('The network connection was lost.');
      expect(fetchImpl).toHaveBeenCalledTimes(2);
      expect(onAuthLost).not.toHaveBeenCalled();
      expect(state.refreshToken).toBe('refresh-1');
      expect(warn).toHaveBeenCalledWith('refresh_failed', {
        error: expect.any(Error),
      });
      expect(JSON.stringify(warn.mock.calls)).not.toMatch(/access-1|refresh-1/);
    } finally {
      warn.mockRestore();
    }
  });

  it('服务端拒绝刷新时 auth_lost 日志带拒绝错误', async () => {
    const warn = jest.spyOn(appLog, 'warn').mockImplementation(() => undefined);
    try {
      let state = stateWithTokens(Date.now() - 1);
      const onAuthLost = jest.fn();
      const auth = createMobileAuth({
        serverUrl: 'http://server',
        fetch: (async () => failure()) as unknown as typeof globalThis.fetch,
        read: () => state,
        write: async (tokens) => {
          if (tokens === null) {
            state = { ...state, accessToken: null, refreshToken: null };
          } else {
            state = { ...state, ...tokens };
          }
        },
        onAuthLost,
      });

      await expect(auth.getAccessToken()).resolves.toBeNull();
      expect(onAuthLost).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith('auth_lost', {
        error: expect.anything(),
      });
      expect(JSON.stringify(warn.mock.calls)).not.toMatch(/access-1|refresh-1/);
    } finally {
      warn.mockRestore();
    }
  });
});

describe('[mobile-remote-access/token-persist-failure] 移动端令牌持久化失败', () => {
  it('持久化失败记录 token_persist_failed 并保留新 refresh token', async () => {
    const warn = jest.spyOn(appLog, 'warn').mockImplementation(() => undefined);
    const info = jest.spyOn(appLog, 'info').mockImplementation(() => undefined);
    try {
      let state = stateWithTokens(Date.now() - 1);
      const seenRefreshTokens: string[] = [];
      let failPersist = true;
      const fetchImpl = jest.fn(async (_input: unknown, init?: RequestInit) => {
        seenRefreshTokens.push(refreshTokenOf(init));
        const second = seenRefreshTokens.length > 1;
        return refreshReply(second ? 'access-3' : 'access-2', second ? 'refresh-3' : 'refresh-2');
      });
      const auth = createMobileAuth({
        serverUrl: 'http://server',
        fetch: fetchImpl as unknown as typeof globalThis.fetch,
        read: () => state,
        write: async (tokens) => {
          if (failPersist) {
            failPersist = false;
            throw new Error('keychain locked');
          }
          if (tokens === null) {
            state = { ...state, accessToken: null, refreshToken: null };
          } else {
            state = { ...state, ...tokens };
          }
        },
        refreshRetryDelayMs: 0,
      });

      await expect(auth.getAccessToken()).resolves.toBe('access-2');
      expect(warn).toHaveBeenCalledWith('token_persist_failed', {
        error: expect.any(Error),
      });
      expect(state.refreshToken).toBe('refresh-1');

      await expect(auth.refresh()).resolves.toBe('access-3');
      expect(seenRefreshTokens).toEqual(['refresh-1', 'refresh-2']);
      expect(state).toMatchObject({ accessToken: 'access-3', refreshToken: 'refresh-3' });
      expect(JSON.stringify([...warn.mock.calls, ...info.mock.calls])).not.toMatch(
        /access-[123]|refresh-[123]/,
      );
    } finally {
      warn.mockRestore();
      info.mockRestore();
    }
  });
});
