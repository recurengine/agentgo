import { describe, expect, it } from 'vitest';
import { create, fromBinary, toBinary } from '@bufbuild/protobuf';
import { Code, ConnectError } from '@connectrpc/connect';
import { setTrailerStatus } from '@connectrpc/connect/protocol-grpc';
import type { GenMessage } from '@bufbuild/protobuf/codegenv2';
import {
  GetUserReplySchema,
  ServerErrorCode,
  ServerErrorDetailSchema,
  LogoutReplySchema,
  LogoutRequestSchema,
  RefreshReplySchema,
  RefreshRequestSchema,
  SessionTokensSchema,
  UserSchema,
} from '@agentgo/proto/server';
import { createServerClients } from './index.js';
import {
  createServerAuth,
  type ServerAuthStore,
  type ServerAuthTokens,
} from './auth.js';

const encoder = new TextEncoder();

function envelope(flags: number, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(5 + data.length);
  out[0] = flags;
  new DataView(out.buffer).setUint32(1, data.length);
  out.set(data, 5);
  return out;
}

function trailer(values: string): Uint8Array {
  return envelope(0x80, encoder.encode(values));
}

function unary<T extends { $typeName: string }>(schema: GenMessage<T>, message: T): Response {
  const messageFrame = envelope(0, toBinary(schema, message));
  const end = trailer('grpc-status: 0\r\n');
  const body = new Uint8Array(messageFrame.length + end.length);
  body.set(messageFrame);
  body.set(end, messageFrame.length);
  return new Response(body as unknown as BodyInit, {
    status: 200,
    headers: { 'content-type': 'application/grpc-web+proto' },
  });
}

function failure(code: number, message: string): Response {
  return new Response(
    trailer(`grpc-status: ${code}\r\ngrpc-message: ${encodeURIComponent(message)}\r\n`) as unknown as BodyInit,
    { status: 200, headers: { 'content-type': 'application/grpc-web+proto' } },
  );
}

function businessFailure(code: ServerErrorCode, message: string): Response {
  const headers = new Headers();
  setTrailerStatus(
    headers,
    new ConnectError(message, Code.Unknown, undefined, [
      {
        desc: ServerErrorDetailSchema,
        value: create(ServerErrorDetailSchema, { code, message }),
      },
    ]),
  );
  let lines = '';
  headers.forEach((value, key) => {
    lines += `${key}: ${value}\r\n`;
  });
  return new Response(trailer(lines) as unknown as BodyInit, {
    status: 200,
    headers: { 'content-type': 'application/grpc-web+proto' },
  });
}

function requestBody(init: RequestInit | undefined): Uint8Array {
  const body = init?.body;
  if (body instanceof Uint8Array) return body;
  throw new Error('expected Uint8Array request body');
}

function requestMessage<T extends { $typeName: string }>(
  schema: GenMessage<T>,
  data: Uint8Array | undefined,
): T {
  if (data === undefined) throw new Error('expected request body');
  return fromBinary(schema, data.subarray(5));
}

interface RpcCall {
  method: string;
  authorization: string;
  headers: Headers;
  body: Uint8Array;
}

type RpcHandler = (call: RpcCall) => Response | Promise<Response>;

function fakeFetch(handler: RpcHandler): {
  fetch: typeof globalThis.fetch;
  calls: RpcCall[];
} {
  const calls: RpcCall[] = [];
  const fetchImpl = async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    const url = String(input);
    const method = url.slice(url.lastIndexOf('/') + 1);
    const headers = new Headers(init?.headers);
    const call: RpcCall = {
      method,
      authorization: headers.get('authorization') ?? '',
      headers,
      body: requestBody(init),
    };
    calls.push(call);
    return handler(call);
  };
  return { fetch: fetchImpl as typeof globalThis.fetch, calls };
}

function tokens(overrides: Partial<ServerAuthTokens> = {}): ServerAuthTokens {
  return {
    accessToken: 'access-1',
    refreshToken: 'refresh-1',
    accessExpiresAt: Date.now() + 10 * 60_000,
    refreshExpiresAt: Date.now() + 30 * 24 * 60 * 60_000,
    ...overrides,
  };
}

function sessionTokens(
  access: string,
  refresh: string,
  accessExpiresIn = 15 * 60_000,
) {
  return create(SessionTokensSchema, {
    accessToken: access,
    refreshToken: refresh,
    accessExpiresAt: BigInt(Date.now() + accessExpiresIn),
    refreshExpiresAt: BigInt(Date.now() + 30 * 24 * 60 * 60_000),
  });
}

function memoryStore(initial: ServerAuthTokens | null): ServerAuthStore & {
  value: ServerAuthTokens | null;
} {
  const store = {
    value: initial,
    async get() {
      return store.value;
    },
    async set(next: ServerAuthTokens) {
      store.value = next;
    },
    async clear() {
      store.value = null;
    },
  };
  return store;
}

function refreshReply(access: string, refresh: string) {
  return unary(
    RefreshReplySchema,
    create(RefreshReplySchema, { tokens: sessionTokens(access, refresh) }),
  );
}

describe('[mobile-remote-access/token-refresh] 可刷新凭据源', () => {
  it('access 临近过期时单飞刷新并轮换 refresh token', async () => {
    const transport = fakeFetch(() => refreshReply('access-2', 'refresh-2'));
    const store = memoryStore(tokens({ accessExpiresAt: Date.now() - 1 }));
    const auth = createServerAuth({ baseUrl: 'http://server', store, fetch: transport.fetch });

    const results = await Promise.all([
      auth.getAccessToken(),
      auth.getAccessToken(),
      auth.getAccessToken(),
    ]);
    expect(results).toEqual(['access-2', 'access-2', 'access-2']);
    expect(transport.calls.filter((call) => call.method === 'Refresh')).toHaveLength(1);
    expect(store.value).toMatchObject({
      accessToken: 'access-2',
      refreshToken: 'refresh-2',
    });
  });

  it('access 新鲜时不发起刷新', async () => {
    const transport = fakeFetch(() => {
      throw new Error('unexpected refresh');
    });
    const store = memoryStore(tokens());
    const auth = createServerAuth({ baseUrl: 'http://server', store, fetch: transport.fetch });
    await expect(auth.getAccessToken()).resolves.toBe('access-1');
    expect(transport.calls).toHaveLength(0);
  });

  it('网络错误保留登录态，后续请求可重试', async () => {
    let online = false;
    const transport = fakeFetch(() => {
      if (!online) throw new TypeError('network down');
      return refreshReply('access-2', 'refresh-2');
    });
    const store = memoryStore(tokens({ accessExpiresAt: Date.now() - 1 }));
    let authLost = 0;
    const auth = createServerAuth({
      baseUrl: 'http://server',
      store,
      fetch: transport.fetch,
      refreshRetryDelayMs: 0,
      onAuthLost: () => (authLost += 1),
    });

    await expect(auth.getAccessToken()).rejects.toThrow('network down');
    expect(authLost).toBe(0);
    expect(store.value?.refreshToken).toBe('refresh-1');

    online = true;
    await expect(auth.getAccessToken()).resolves.toBe('access-2');
    expect(store.value?.refreshToken).toBe('refresh-2');
  });

  it('刷新网络失败在宽限内自动重试一次并恢复', async () => {
    let attempts = 0;
    const transport = fakeFetch(() => {
      attempts += 1;
      if (attempts === 1) throw new TypeError('The network connection was lost.');
      return refreshReply('access-2', 'refresh-2');
    });
    const store = memoryStore(tokens({ accessExpiresAt: Date.now() - 1 }));
    const errors: unknown[] = [];
    const refreshed: Array<{ accessExpiresAt: number; refreshExpiresAt: number }> = [];
    const auth = createServerAuth({
      baseUrl: 'http://server',
      store,
      fetch: transport.fetch,
      refreshRetryDelayMs: 0,
      onRefreshError: (error) => errors.push(error),
      onRefreshed: (expires) => refreshed.push(expires),
    });

    await expect(auth.getAccessToken()).resolves.toBe('access-2');
    expect(attempts).toBe(2);
    expect(errors).toHaveLength(1);
    expect(refreshed).toHaveLength(1);
    expect(store.value).toMatchObject({
      accessToken: 'access-2',
      refreshToken: 'refresh-2',
    });
  });

  it('重试仍失败时保留登录态并上报两次错误', async () => {
    let attempts = 0;
    const transport = fakeFetch(() => {
      attempts += 1;
      throw new TypeError('network down');
    });
    const store = memoryStore(tokens({ accessExpiresAt: Date.now() - 1 }));
    const errors: unknown[] = [];
    let authLost = 0;
    const auth = createServerAuth({
      baseUrl: 'http://server',
      store,
      fetch: transport.fetch,
      refreshRetryDelayMs: 0,
      onRefreshError: (error) => errors.push(error),
      onAuthLost: () => (authLost += 1),
    });

    await expect(auth.getAccessToken()).rejects.toThrow('network down');
    expect(attempts).toBe(2);
    expect(errors).toHaveLength(2);
    expect(authLost).toBe(0);
    expect(store.value?.refreshToken).toBe('refresh-1');
  });

  it('持久化失败时保留新令牌并上报，不触发登录失效', async () => {
    const transport = fakeFetch(() => refreshReply('access-2', 'refresh-2'));
    const base = memoryStore(tokens({ accessExpiresAt: Date.now() - 1 }));
    const store: ServerAuthStore = {
      get: () => base.get(),
      set: async () => {
        throw new Error('keychain locked');
      },
      clear: () => base.clear(),
    };
    const persistErrors: unknown[] = [];
    let authLost = 0;
    const auth = createServerAuth({
      baseUrl: 'http://server',
      store,
      fetch: transport.fetch,
      onTokenPersistError: (error) => persistErrors.push(error),
      onAuthLost: () => (authLost += 1),
    });

    await expect(auth.getAccessToken()).resolves.toBe('access-2');
    expect(auth.peekAccessToken()).toBe('access-2');
    expect(persistErrors).toHaveLength(1);
    expect(authLost).toBe(0);

    // 内存中的新 refresh token 继续生效，后续刷新不会复用已消费的旧令牌。
    await expect(auth.refresh()).resolves.toBe('access-2');
    const refreshes = transport.calls.filter((call) => call.method === 'Refresh');
    expect(refreshes).toHaveLength(2);
    expect(requestMessage(RefreshRequestSchema, refreshes[1]?.body).refreshToken).toBe('refresh-2');
  });

  it('refresh 被拒绝时清空凭据并只通知一次', async () => {
    const transport = fakeFetch(() => businessFailure(ServerErrorCode.REFRESH_TOKEN_INVALID, 'refresh rejected'));
    const store = memoryStore(tokens({ accessExpiresAt: Date.now() - 1 }));
    let authLost = 0;
    const auth = createServerAuth({
      baseUrl: 'http://server',
      store,
      fetch: transport.fetch,
      onAuthLost: () => (authLost += 1),
    });

    await expect(auth.getAccessToken()).resolves.toBeNull();
    expect(store.value).toBeNull();
    expect(authLost).toBe(1);
    expect(auth.peekAccessToken()).toBeNull();
    await expect(auth.getAccessToken()).resolves.toBeNull();
    expect(authLost).toBe(1);
    expect(transport.calls).toHaveLength(1);
  });

  it('401 只刷新并重试一次', async () => {
    let getUserCalls = 0;
    const transport = fakeFetch((call) => {
      if (call.method === 'Refresh') return refreshReply('access-2', 'refresh-2');
      if (call.method === 'GetUser') {
        getUserCalls += 1;
        if (call.authorization === 'Bearer access-1') {
          return businessFailure(ServerErrorCode.UNAUTHENTICATED, 'expired');
        }
        return unary(
          GetUserReplySchema,
          create(GetUserReplySchema, {
            user: create(UserSchema, { id: 1n, email: 'me@example.com', name: 'Me' }),
          }),
        );
      }
      throw new Error(`unexpected method ${call.method}`);
    });
    const store = memoryStore(tokens());
    const auth = createServerAuth({ baseUrl: 'http://server', store, fetch: transport.fetch });
    const clients = createServerClients({
      baseUrl: 'http://server',
      auth,
      fetch: transport.fetch,
    });

    const reply = await clients.auth.getUser({});
    expect(reply.user?.id).toBe(1n);
    expect(getUserCalls).toBe(2);
    expect(transport.calls.filter((call) => call.method === 'Refresh')).toHaveLength(1);
    expect(
      transport.calls
        .filter((call) => call.method === 'GetUser')
        .map((call) => call.authorization),
    ).toEqual(['Bearer access-1', 'Bearer access-2']);
  });

  it('refresh 仍被拒绝时 401 不无限重试', async () => {
    let getUserCalls = 0;
    const transport = fakeFetch((call) => {
      if (call.method === 'Refresh') return businessFailure(ServerErrorCode.REFRESH_TOKEN_INVALID, 'session revoked');
      getUserCalls += 1;
      return businessFailure(ServerErrorCode.UNAUTHENTICATED, 'expired');
    });
    const store = memoryStore(tokens());
    let authLost = 0;
    const auth = createServerAuth({
      baseUrl: 'http://server',
      store,
      fetch: transport.fetch,
      onAuthLost: () => (authLost += 1),
    });
    const clients = createServerClients({
      baseUrl: 'http://server',
      auth,
      fetch: transport.fetch,
    });

    await expect(clients.auth.getUser({})).rejects.toThrow();
    expect(getUserCalls).toBe(1);
    expect(authLost).toBe(1);
    expect(store.value).toBeNull();
  });

  it('为业务 RPC 与 auth RPC 注入客户端元数据请求头', async () => {
    const transport = fakeFetch((call) => {
      if (call.method === 'GetUser') {
        return unary(
          GetUserReplySchema,
          create(GetUserReplySchema, {
            user: create(UserSchema, { id: 1n, email: 'me@example.com', name: 'Me' }),
          }),
        );
      }
      if (call.method === 'Logout') {
        return unary(LogoutReplySchema, create(LogoutReplySchema, {}));
      }
      throw new Error(`unexpected method ${call.method}`);
    });
    const store = memoryStore(tokens());
    const client = {
      name: 'mobile',
      version: '1.2.3',
      os: 'ios',
      osVersion: '26.2',
    };
    const auth = createServerAuth({
      baseUrl: 'http://server',
      store,
      fetch: transport.fetch,
      client,
    });
    const clients = createServerClients({
      baseUrl: 'http://server',
      auth,
      fetch: transport.fetch,
      client,
    });

    await clients.auth.getUser({});
    await auth.logout();

    expect(transport.calls.map((call) => call.method)).toEqual(
      expect.arrayContaining(['GetUser', 'Logout']),
    );
    for (const call of transport.calls) {
      expect(call.headers.get('x-client')).toBe('mobile');
      expect(call.headers.get('x-version')).toBe('1.2.3');
      expect(call.headers.get('x-os')).toBe('ios');
      expect(call.headers.get('x-os-version')).toBe('26.2');
    }
  });

  it('登出携带 refresh token 并尽力撤销，即使网络失败也清空本机', async () => {
    const transport = fakeFetch((call) => {
      expect(call.method).toBe('Logout');
      return failure(14, 'server down');
    });
    const store = memoryStore(tokens());
    const auth = createServerAuth({ baseUrl: 'http://server', store, fetch: transport.fetch });

    await auth.logout();
    expect(store.value).toBeNull();
    const logout = transport.calls.find((call) => call.method === 'Logout');
    expect(logout).toBeDefined();
    const request = requestMessage(LogoutRequestSchema, logout?.body);
    expect(request.refreshToken).toBe('refresh-1');
  });
});
