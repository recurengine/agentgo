import { afterEach, describe, expect, it } from 'vitest';
import {
  normalizeCustomProvider,
  type CatalogProvider,
  type ProtocolBinding,
  type ProviderEndpoint,
} from '../model/index.js';
import { createModelGateway, type GatewayLogEntry, type ModelGateway } from './index.js';

const fixturePath = new URL(
  '../../../../tests/fixtures/fake-upstream-provider/index.mjs',
  import.meta.url,
).href;

interface FakeUpstream {
  url: string;
  port: number;
  requests: Array<{
    path: string;
    url: string;
    method: string;
    headers: Record<string, string | string[] | undefined>;
    body: unknown;
  }>;
  readonly closed: number;
  close(): Promise<void>;
}

const gateways: ModelGateway[] = [];
const upstreams: FakeUpstream[] = [];

afterEach(async () => {
  await Promise.all(gateways.splice(0).map((gateway) => gateway.close()));
  await Promise.all(upstreams.splice(0).map((upstream) => upstream.close()));
});

async function fakeUpstream(
  mode: 'text' | 'tool' | 'rate_limit' | 'auth_error' | 'hang' = 'text',
) {
  const module = (await import(fixturePath)) as {
    startFakeUpstream: (options?: { mode?: string }) => Promise<FakeUpstream>;
  };
  const upstream = await module.startFakeUpstream({ mode });
  upstreams.push(upstream);
  return upstream;
}

function provider(
  baseUrl: string,
  endpoints: Array<Omit<ProviderEndpoint, 'baseUrl'>>,
  bindings: ProtocolBinding[],
  keyRef: string | null = 'key-1',
): CatalogProvider {
  const custom = normalizeCustomProvider({
    providerId: 'custom-1',
    name: 'Custom',
    ...(keyRef === null ? {} : { keyRef }),
    endpoints: endpoints.map((endpoint) => ({ ...endpoint, baseUrl })),
    models: [
      {
        modelId: 'model-1',
        upstreamModelId: 'model-default',
        capabilities: {
          toolCalling: true,
          vision: false,
          reasoning: false,
          contextWindow: 128_000,
          effortLevels: ['low', 'medium', 'high'],
        },
        bindings,
      },
    ],
  });
  return { ...custom, kind: 'custom' };
}

async function gatewayFor(
  catalogProvider: CatalogProvider,
  options: { allowLoopback?: boolean; logger?: (entry: GatewayLogEntry) => void } = {},
): Promise<ModelGateway> {
  const gateway = await createModelGateway({
    resolveProvider: () => catalogProvider,
    getCredential: async (ref) => (ref === 'key-1' ? 'upstream-secret' : null),
    allowLoopback: options.allowLoopback ?? true,
    ...(options.logger === undefined ? {} : { logger: options.logger }),
  });
  gateways.push(gateway);
  return gateway;
}

function register(
  gateway: ModelGateway,
  token: string,
  resolvedProtocol: 'anthropic_messages' | 'openai_chat' | 'openai_responses' | 'gemini_generate_content',
  upstreamModelId: string,
  turnId = 'turn-1',
  endpointConsent?: { baseUrl?: string },
): void {
  gateway.registerTurn({
    token,
    ...(endpointConsent === undefined ? {} : { endpointConsent }),
    sessionId: 'session-1',
    turnId,
    agentId: 'fake-gateway-agent',
    allowedModelRefs: [{ providerId: 'custom-1', modelId: 'model-1' }],
    credentialRef: 'key-1',
    snapshot: {
      turnId,
      modelRef: { providerId: 'custom-1', modelId: 'model-1' },
      effort: 'medium',
      route: 'gateway',
      resolvedProtocol,
      resolvedUpstreamModelId: upstreamModelId,
    },
  });
}

function anthropicRequest(stream = true) {
  return {
    model: 'agentgo/custom-1/model-1',
    max_tokens: 16,
    stream,
    messages: [{ role: 'user', content: 'hello prompt' }],
  };
}

async function post(
  gateway: ModelGateway,
  path: string,
  token: string,
  body: unknown,
): Promise<Response> {
  return fetch(`${gateway.url}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': token },
    body: JSON.stringify(body),
  });
}

it('[mobile-privacy/route] rejects a changed gateway endpoint before sending any prompt', async () => {
  const upstream = await fakeUpstream('text');
  const gateway = await gatewayFor(provider(
    upstream.url, [{ protocol: 'anthropic_messages' }], [{ protocol: 'anthropic_messages' }],
  ));
  register(gateway, 'example', 'anthropic_messages', 'model-a', 't1', { baseUrl: upstream.url + '/previous' });
  const response = await post(gateway, '/v1/messages', 'example', anthropicRequest());
  expect(response.status).toBe(403);
  expect(upstream.requests).toHaveLength(0);
});

it('[mobile-privacy/route] applies consent only after a phone joins a desktop turn', async () => {
  const upstream = await fakeUpstream('text');
  const gateway = await gatewayFor(provider(
    upstream.url, [{ protocol: 'anthropic_messages' }], [{ protocol: 'anthropic_messages' }],
  ));
  const consent: { baseUrl?: string } = {};
  register(gateway, 'example', 'anthropic_messages', 'model-a', 't1', consent);
  const send = () => post(gateway, '/v1/messages', 'example', anthropicRequest());
  const desktop = await send();
  expect(desktop.status).toBe(200);
  await desktop.text();
  consent.baseUrl = upstream.url;
  const shared = await send();
  expect(shared.status).toBe(200);
  await shared.text();
  consent.baseUrl = upstream.url + '/different';
  expect((await send()).status).toBe(403);
  expect(upstream.requests).toHaveLength(2);
});

describe('[model-gateway/same-protocol-passthrough] 同协议直通', () => {
  it('Anthropic 端点直通并改写认证/模型', async () => {
    const upstream = await fakeUpstream('text');
    const catalogProvider = provider(
      upstream.url,
      [{ protocol: 'anthropic_messages', authStyle: 'x-api-key' }],
      [{ protocol: 'anthropic_messages' }],
    );
    const gateway = await gatewayFor(catalogProvider);
    register(gateway, 'gateway-token', 'anthropic_messages', 'upstream-frozen-model');
    const response = await post(gateway, '/v1/messages', 'gateway-token', anthropicRequest());
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).toContain('fake ');
    expect(text).toContain('upstream');
    expect(upstream.requests[0]?.path).toBe('/v1/messages');
    expect(upstream.requests[0]?.headers['x-api-key']).toBe('upstream-secret');
    expect(upstream.requests[0]?.body).toMatchObject({ model: 'upstream-frozen-model' });
  });
});

describe('[model-gateway/opencode-session-header] OpenCode Go 会话头', () => {
  it('注入稳定会话头与 agentgo User-Agent', async () => {
    const upstream = await fakeUpstream('text');
    const catalogProvider: CatalogProvider = {
      ...provider(
        upstream.url,
        [{ protocol: 'anthropic_messages', authStyle: 'x-api-key' }],
        [{ protocol: 'anthropic_messages' }],
      ),
      presetId: 'opencode-go',
    };
    const gateway = await gatewayFor(catalogProvider);
    register(gateway, 'gateway-token', 'anthropic_messages', 'upstream-model');
    const first = await post(gateway, '/v1/messages', 'gateway-token', anthropicRequest());
    await first.text();
    register(gateway, 'gateway-token-2', 'anthropic_messages', 'upstream-model', 'turn-2');
    const second = await post(gateway, '/v1/messages', 'gateway-token-2', anthropicRequest());
    await second.text();

    expect(upstream.requests[0]?.headers['x-opencode-session']).toBe('ses_session-1');
    expect(upstream.requests[0]?.headers['user-agent']).toBe('agentgo/0.1');
    expect(upstream.requests[1]?.headers['x-opencode-session']).toBe('ses_session-1');
  });

  it('入站会话头优先', async () => {
    const upstream = await fakeUpstream('text');
    const catalogProvider: CatalogProvider = {
      ...provider(
        upstream.url,
        [{ protocol: 'anthropic_messages', authStyle: 'x-api-key' }],
        [{ protocol: 'anthropic_messages' }],
      ),
      presetId: 'opencode-go',
    };
    const gateway = await gatewayFor(catalogProvider);
    register(gateway, 'gateway-token', 'anthropic_messages', 'upstream-model');
    const response = await fetch(`${gateway.url}/v1/messages`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': 'gateway-token',
        'x-opencode-session': 'ses_client_supplied',
      },
      body: JSON.stringify(anthropicRequest()),
    });
    await response.text();
    expect(upstream.requests[0]?.headers['x-opencode-session']).toBe(
      'ses_client_supplied',
    );
  });

  it('非 OpenCode Go 不注入会话头', async () => {
    const upstream = await fakeUpstream('text');
    const catalogProvider = provider(
      upstream.url,
      [{ protocol: 'anthropic_messages', authStyle: 'x-api-key' }],
      [{ protocol: 'anthropic_messages' }],
    );
    const gateway = await gatewayFor(catalogProvider);
    register(gateway, 'gateway-token', 'anthropic_messages', 'upstream-model');
    const response = await post(gateway, '/v1/messages', 'gateway-token', anthropicRequest());
    await response.text();
    expect(upstream.requests[0]?.headers['x-opencode-session']).toBeUndefined();
  });
});

describe('[model-gateway/anthropic-to-chat] Anthropic→Chat 转换', () => {
  it('返回 Anthropic 形状的流式文本', async () => {
    const upstream = await fakeUpstream('text');
    const catalogProvider = provider(
      `${upstream.url}/v1`,
      [{ protocol: 'openai_chat', authStyle: 'bearer' }],
      [{ protocol: 'openai_chat' }],
    );
    const gateway = await gatewayFor(catalogProvider);
    register(gateway, 'gateway-token', 'openai_chat', 'upstream-chat');
    const response = await post(gateway, '/v1/messages', 'gateway-token', anthropicRequest());
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).toContain('content_block_delta');
    expect(text).toContain('fake ');
    expect(upstream.requests[0]?.path).toBe('/v1/chat/completions');
    expect(upstream.requests[0]?.headers.authorization).toBe('Bearer upstream-secret');
    expect(upstream.requests[0]?.body).toMatchObject({ model: 'upstream-chat', stream: true });
  });
});

describe('[model-gateway/responses-to-*] Responses 转换', () => {
  it('Responses→Chat 返回 Responses 形状', async () => {
    const upstream = await fakeUpstream('text');
    const catalogProvider = provider(
      `${upstream.url}/v1`,
      [{ protocol: 'openai_chat' }],
      [{ protocol: 'openai_chat' }],
    );
    const gateway = await gatewayFor(catalogProvider);
    register(gateway, 'gateway-token', 'openai_chat', 'upstream-chat');
    const response = await post(gateway, '/v1/responses', 'gateway-token', {
      model: 'agentgo/custom-1/model-1',
      input: 'hello prompt',
      stream: true,
    });
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).toContain('response.output_text.delta');
    expect(text).toContain('fake ');
    expect(upstream.requests[0]?.path).toBe('/v1/chat/completions');
  });

  it('Responses→Anthropic 返回 Responses 形状', async () => {
    const upstream = await fakeUpstream('text');
    const catalogProvider = provider(
      upstream.url,
      [{ protocol: 'anthropic_messages' }],
      [{ protocol: 'anthropic_messages' }],
    );
    const gateway = await gatewayFor(catalogProvider);
    register(gateway, 'gateway-token', 'anthropic_messages', 'upstream-anthropic');
    const response = await post(gateway, '/v1/responses', 'gateway-token', {
      model: 'agentgo/custom-1/model-1',
      input: 'hello prompt',
      stream: true,
    });
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).toContain('response.output_text.delta');
    expect(upstream.requests[0]?.path).toBe('/v1/messages');
  });
});


describe('[model-gateway/inbound-protocols] Chat 入站直通', () => {
  it('Chat 端点直通返回 Chat SSE', async () => {
    const upstream = await fakeUpstream('text');
    const catalogProvider = provider(
      `${upstream.url}/v1`,
      [{ protocol: 'openai_chat', authStyle: 'bearer' }],
      [{ protocol: 'openai_chat' }],
    );
    const gateway = await gatewayFor(catalogProvider);
    register(gateway, 'gateway-token', 'openai_chat', 'upstream-chat');
    const response = await fetch(`${gateway.url}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer gateway-token' },
      body: JSON.stringify({
        model: 'agentgo/custom-1/model-1',
        stream: true,
        messages: [{ role: 'user', content: 'hello prompt' }],
      }),
    });
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).toContain('"content":"fake "');
    expect(text).toContain('data: [DONE]');
    expect(upstream.requests[0]?.path).toBe('/v1/chat/completions');
  });
});

describe('[model-gateway/loopback-only] 只监听 loopback', () => {
  it('非 loopback 地址不可达', async () => {
    const upstream = await fakeUpstream('text');
    const catalogProvider = provider(
      upstream.url,
      [{ protocol: 'anthropic_messages' }],
      [{ protocol: 'anthropic_messages' }],
    );
    const gateway = await gatewayFor(catalogProvider);
    let address: string | null = null;
    for (const entries of Object.values(
      (await import('node:os')).networkInterfaces(),
    )) {
      for (const entry of entries ?? []) {
        if (entry.family === 'IPv4' && !entry.internal) address = entry.address;
      }
    }
    if (address === null) return;
    let reachable = false;
    try {
      await fetch(`http://${address}:${gateway.port}/v1/models`, {
        signal: AbortSignal.timeout(300),
      });
      reachable = true;
    } catch {
      reachable = false;
    }
    expect(reachable).toBe(false);
  });
});

describe('[model-gateway/session-token] 令牌与模型列表', () => {
  it('错误 token 被拒绝，GET /v1/models 返回允许模型', async () => {
    const upstream = await fakeUpstream('text');
    const catalogProvider = provider(
      upstream.url,
      [{ protocol: 'anthropic_messages' }],
      [{ protocol: 'anthropic_messages' }],
    );
    const gateway = await gatewayFor(catalogProvider);
    register(gateway, 'gateway-token', 'anthropic_messages', 'upstream-model');
    const rejected = await post(gateway, '/v1/messages', 'wrong-token', anthropicRequest());
    expect(rejected.status).toBe(401);
    const models = await fetch(`${gateway.url}/v1/models`, {
      headers: { authorization: 'Bearer gateway-token' },
    });
    expect(models.status).toBe(200);
    const body = (await models.json()) as { data: Array<{ id: string }> };
    expect(body.data[0]?.id).toBe('agentgo/custom-1/model-1');
    gateway.revokeTurn('turn-1');
    const revoked = await post(gateway, '/v1/messages', 'gateway-token', anthropicRequest());
    expect(revoked.status).toBe(401);
  });
});

describe('[model-gateway/ssrf-rejected] SSRF 与错误映射', () => {
  it('默认拒绝 loopback 上游且不发请求', async () => {
    const upstream = await fakeUpstream('text');
    const catalogProvider = provider(
      upstream.url,
      [{ protocol: 'anthropic_messages' }],
      [{ protocol: 'anthropic_messages' }],
    );
    const gateway = await gatewayFor(catalogProvider, { allowLoopback: false });
    register(gateway, 'gateway-token', 'anthropic_messages', 'upstream-model');
    const response = await post(gateway, '/v1/messages', 'gateway-token', anthropicRequest());
    expect(response.status).toBe(400);
    expect(upstream.requests).toHaveLength(0);
  });

  it('429 保留 retry-after 且不泄漏上游错误体', async () => {
    const upstream = await fakeUpstream('rate_limit');
    const catalogProvider = provider(
      upstream.url,
      [{ protocol: 'anthropic_messages' }],
      [{ protocol: 'anthropic_messages' }],
    );
    const gateway = await gatewayFor(catalogProvider);
    register(gateway, 'gateway-token', 'anthropic_messages', 'upstream-model');
    const response = await post(gateway, '/v1/messages', 'gateway-token', anthropicRequest());
    expect(response.status).toBe(429);
    expect(response.headers.get('retry-after')).toBe('1');
    const text = await response.text();
    expect(text).not.toContain('rate limited');
  });
});


describe('[model-gateway/sse-cancel] 取消传播', () => {
  it('客户端取消后网关停止上游请求', async () => {
    const upstream = await fakeUpstream('hang');
    const catalogProvider = provider(
      upstream.url,
      [{ protocol: 'anthropic_messages' }],
      [{ protocol: 'anthropic_messages' }],
    );
    const gateway = await gatewayFor(catalogProvider);
    register(gateway, 'gateway-token', 'anthropic_messages', 'upstream-model');
    const controller = new AbortController();
    const response = await fetch(`${gateway.url}/v1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': 'gateway-token' },
      body: JSON.stringify(anthropicRequest()),
      signal: controller.signal,
    });
    expect(response.status).toBe(200);
    const reader = response.body?.getReader();
    expect(reader).toBeDefined();
    if (reader === undefined) return;
    const first = await reader.read();
    expect(first.done).toBe(false);
    controller.abort();
    await reader.read().catch(() => undefined);
    const started = Date.now();
    while (Date.now() - started < 5_000 && upstream.closed === 0) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(upstream.closed).toBeGreaterThan(0);
  });
});

describe('[model-gateway/log-redaction] 日志脱敏', () => {
  it('日志只包含白名单元数据', async () => {
    const upstream = await fakeUpstream('text');
    const catalogProvider = provider(
      upstream.url,
      [{ protocol: 'anthropic_messages' }],
      [{ protocol: 'anthropic_messages' }],
    );
    const entries: GatewayLogEntry[] = [];
    const gateway = await gatewayFor(catalogProvider, { logger: (entry) => entries.push(entry) });
    register(gateway, 'gateway-token', 'anthropic_messages', 'upstream-model');
    const response = await post(gateway, '/v1/messages', 'gateway-token', anthropicRequest());
    await response.text();
    expect(entries).toHaveLength(1);
    expect(Object.keys(entries[0] ?? {}).sort()).toEqual([
      'latency',
      'modelRef',
      'protocolPair',
      'sessionIdHash',
      'status',
    ]);
    const serialized = JSON.stringify(entries);
    expect(serialized).not.toContain('hello prompt');
    expect(serialized).not.toContain('gateway-token');
    expect(serialized).not.toContain('upstream-secret');
    expect(entries[0]?.sessionIdHash).toHaveLength(16);
  });
});


describe('[model-gateway/gemini-convert] Anthropic→Gemini 转换', () => {
  it('把 Anthropic 请求转为 Gemini 并回写 Anthropic SSE', async () => {
    const upstream = await fakeUpstream('text');
    const catalogProvider = provider(
      upstream.url,
      [{ protocol: 'gemini_generate_content', authStyle: 'x-goog-api-key' }],
      [{ protocol: 'gemini_generate_content' }],
    );
    const gateway = await gatewayFor(catalogProvider);
    register(gateway, 'gateway-token', 'gemini_generate_content', 'gemini-upstream');
    const response = await post(gateway, '/v1/messages', 'gateway-token', anthropicRequest());
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).toContain('content_block_delta');
    expect(text).toContain('fake ');
    expect(upstream.requests[0]?.path).toBe(
      '/v1beta/models/gemini-upstream:streamGenerateContent',
    );
    expect(upstream.requests[0]?.headers['x-goog-api-key']).toBe('upstream-secret');
    expect(upstream.requests[0]?.body).toMatchObject({
      contents: [{ role: 'user', parts: [{ text: 'hello prompt' }] }],
    });
  });
});

describe('[model-gateway/cross-protocol-nonstream] 跨协议非流式', () => {
  it('Gemini generateContent 转为 Chat 流式请求并返回 Gemini JSON', async () => {
    const upstream = await fakeUpstream('text');
    const catalogProvider = provider(
      `${upstream.url}/v1`,
      [{ protocol: 'openai_chat' }],
      [{ protocol: 'openai_chat' }],
    );
    const gateway = await gatewayFor(catalogProvider);
    register(gateway, 'gateway-token', 'openai_chat', 'chat-upstream');
    const response = await fetch(
      `${gateway.url}/v1beta/models/agentgo-custom-1-model-1:generateContent`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': 'gateway-token' },
        body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: 'hello' }] }] }),
      },
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('application/json');
    const body = (await response.json()) as {
      candidates?: Array<{
        content?: { parts?: Array<{ text?: string }> };
        finishReason?: string;
      }>;
      usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
    };
    expect(body.candidates?.[0]?.content?.parts?.[0]?.text).toBe('fake upstream');
    expect(body.candidates?.[0]?.finishReason).toBe('STOP');
    expect(body.usageMetadata).toMatchObject({ promptTokenCount: 3, candidatesTokenCount: 2 });
    expect(upstream.requests[0]?.path).toBe('/v1/chat/completions');
    expect(upstream.requests[0]?.body).toMatchObject({ stream: true });
  });

  it('Gemini generateContent 保留工具调用参数', async () => {
    const upstream = await fakeUpstream('tool');
    const catalogProvider = provider(
      `${upstream.url}/v1`,
      [{ protocol: 'openai_chat' }],
      [{ protocol: 'openai_chat' }],
    );
    const gateway = await gatewayFor(catalogProvider);
    register(gateway, 'gateway-token', 'openai_chat', 'chat-upstream');
    const response = await fetch(
      `${gateway.url}/v1beta/models/agentgo-custom-1-model-1:generateContent`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': 'gateway-token' },
        body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: 'hello' }] }] }),
      },
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      candidates?: Array<{
        content?: { parts?: Array<{ functionCall?: { name?: string; args?: unknown } }> };
      }>;
    };
    expect(body.candidates?.[0]?.content?.parts).toContainEqual({
      functionCall: { name: 'read', args: { path: 'x' } },
    });
  });

  it('跨协议 count_tokens 仍显式拒绝', async () => {
    const upstream = await fakeUpstream('text');
    const catalogProvider = provider(
      upstream.url,
      [{ protocol: 'openai_chat' }],
      [{ protocol: 'openai_chat' }],
    );
    const gateway = await gatewayFor(catalogProvider);
    register(gateway, 'gateway-token', 'openai_chat', 'chat-upstream');
    const response = await post(gateway, '/v1/messages/count_tokens', 'gateway-token', anthropicRequest(false));
    expect(response.status).toBe(400);
    const body = (await response.json()) as { error?: { type?: string; message?: string } };
    expect(body.error?.type).toBe('unsupported_capability');
    expect(upstream.requests).toHaveLength(0);
  });
});

describe('[model-gateway/gemini-passthrough] Gemini 直通', () => {
  it('接受 Gemini 入站路径并回写 Gemini SSE', async () => {
    const upstream = await fakeUpstream('text');
    const catalogProvider = provider(
      upstream.url,
      [{ protocol: 'gemini_generate_content', authStyle: 'x-goog-api-key' }],
      [{ protocol: 'gemini_generate_content' }],
    );
    const gateway = await gatewayFor(catalogProvider);
    register(gateway, 'gateway-token', 'gemini_generate_content', 'gemini-upstream');
    const response = await fetch(
      `${gateway.url}/v1beta/models/agentgo-custom-1-model-1:streamGenerateContent`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': 'gateway-token' },
        body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: 'hello' }] }] }),
      },
    );
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).toContain('fake ');
    expect(text).toContain('"finishReason":"STOP"');
    expect(upstream.requests[0]?.path).toBe(
      '/v1beta/models/gemini-upstream:streamGenerateContent',
    );
  });
});

describe('[model-gateway/auth-none-upstream] [custom-providers/endpoint-auth-none] 无认证端点', () => {
  it('无认证端点请求不发送认证头且无需 Key', async () => {
    const upstream = await fakeUpstream('text');
    const catalogProvider = provider(
      upstream.url,
      [{ protocol: 'anthropic_messages', authStyle: 'none' }],
      [{ protocol: 'anthropic_messages' }],
      null,
    );
    const gateway = await gatewayFor(catalogProvider);
    register(gateway, 'gateway-token', 'anthropic_messages', 'upstream-model');
    const response = await post(gateway, '/v1/messages', 'gateway-token', anthropicRequest());
    expect(response.status).toBe(200);
    await response.text();
    expect(upstream.requests).toHaveLength(1);
    expect(upstream.requests[0]?.headers.authorization).toBeUndefined();
    expect(upstream.requests[0]?.headers['x-api-key']).toBeUndefined();
    expect(upstream.requests[0]?.headers['x-goog-api-key']).toBeUndefined();
  });
});

describe('[custom-providers/endpoint-auth-header] 自定义 Header 认证', () => {
  it('使用 authHeader 指定的请求头发送 Key', async () => {
    const upstream = await fakeUpstream('text');
    const catalogProvider = provider(
      upstream.url,
      [
        {
          protocol: 'anthropic_messages',
          authStyle: 'header',
          authHeader: 'api-key',
        },
      ],
      [{ protocol: 'anthropic_messages' }],
    );
    const gateway = await gatewayFor(catalogProvider);
    register(gateway, 'gateway-token', 'anthropic_messages', 'upstream-model');
    const response = await post(gateway, '/v1/messages', 'gateway-token', anthropicRequest());
    expect(response.status).toBe(200);
    await response.text();
    expect(upstream.requests[0]?.headers['api-key']).toBe('upstream-secret');
    expect(upstream.requests[0]?.headers.authorization).toBeUndefined();
    expect(upstream.requests[0]?.headers['x-api-key']).toBeUndefined();
  });
});

describe('[model-gateway/auth-custom-header] 自定义 Header 与查询参数', () => {
  it('上游收到 api-key 请求头与 api-version 查询参数', async () => {
    const upstream = await fakeUpstream('text');
    const catalogProvider = provider(
      upstream.url,
      [
        {
          protocol: 'anthropic_messages',
          authStyle: 'header',
          authHeader: 'api-key',
          query: { 'api-version': '2024-10-21' },
        },
      ],
      [{ protocol: 'anthropic_messages' }],
    );
    const gateway = await gatewayFor(catalogProvider);
    register(gateway, 'gateway-token', 'anthropic_messages', 'upstream-model');
    const response = await post(gateway, '/v1/messages', 'gateway-token', anthropicRequest());
    expect(response.status).toBe(200);
    await response.text();
    expect(upstream.requests[0]?.headers['api-key']).toBe('upstream-secret');
    expect(upstream.requests[0]?.url).toBe('/v1/messages?api-version=2024-10-21');
  });

  it('自定义 authHeader 与静态请求头同名时以认证值覆盖', async () => {
    const upstream = await fakeUpstream('text');
    const catalogProvider = provider(
      upstream.url,
      [
        {
          protocol: 'anthropic_messages',
          authStyle: 'header',
          authHeader: 'X-Relay-Key',
          headers: { 'x-relay-key': 'tenant' },
        },
      ],
      [{ protocol: 'anthropic_messages' }],
    );
    const gateway = await gatewayFor(catalogProvider);
    register(gateway, 'gateway-token', 'anthropic_messages', 'upstream-model');
    const response = await post(gateway, '/v1/messages', 'gateway-token', anthropicRequest());
    expect(response.status).toBe(200);
    await response.text();
    expect(upstream.requests[0]?.headers['x-relay-key']).toBe('upstream-secret');
  });
});

describe('[model-gateway/endpoint-request-customization] 自定义 headers 与 extraBody', () => {
  it('透传静态请求头并只补全 extraBody 缺失字段', async () => {
    const upstream = await fakeUpstream('text');
    const catalogProvider = provider(
      upstream.url,
      [
        {
          protocol: 'anthropic_messages',
          authStyle: 'x-api-key',
          headers: { 'X-Tenant': 'demo' },
          extraBody: { temperature: 0.2, metadata: { source: 'endpoint' } },
        },
      ],
      [{ protocol: 'anthropic_messages' }],
    );
    const gateway = await gatewayFor(catalogProvider);
    register(gateway, 'gateway-token', 'anthropic_messages', 'upstream-model');
    const response = await post(gateway, '/v1/messages', 'gateway-token', {
      ...anthropicRequest(),
      temperature: 0.8,
    });
    expect(response.status).toBe(200);
    await response.text();
    expect(upstream.requests[0]?.headers['x-tenant']).toBe('demo');
    expect(upstream.requests[0]?.body).toMatchObject({
      model: 'upstream-model',
      stream: true,
      temperature: 0.8,
      metadata: { source: 'endpoint' },
    });
  });

  it('静态 anthropic-version 不被入站请求头覆盖', async () => {
    const upstream = await fakeUpstream('text');
    const catalogProvider = provider(
      upstream.url,
      [
        {
          protocol: 'anthropic_messages',
          authStyle: 'x-api-key',
          headers: { 'anthropic-version': '2023-06-01' },
        },
      ],
      [{ protocol: 'anthropic_messages' }],
    );
    const gateway = await gatewayFor(catalogProvider);
    register(gateway, 'gateway-token', 'anthropic_messages', 'upstream-model');
    const response = await fetch(`${gateway.url}/v1/messages`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': 'gateway-token',
        'anthropic-version': '2024-01-01',
      },
      body: JSON.stringify(anthropicRequest()),
    });
    expect(response.status).toBe(200);
    await response.text();
    expect(upstream.requests[0]?.headers['anthropic-version']).toBe('2023-06-01');
  });

  it('未配置静态 anthropic-version 时转发入站请求头', async () => {
    const upstream = await fakeUpstream('text');
    const catalogProvider = provider(
      upstream.url,
      [{ protocol: 'anthropic_messages', authStyle: 'x-api-key' }],
      [{ protocol: 'anthropic_messages' }],
    );
    const gateway = await gatewayFor(catalogProvider);
    register(gateway, 'gateway-token', 'anthropic_messages', 'upstream-model');
    const response = await fetch(`${gateway.url}/v1/messages`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': 'gateway-token',
        'anthropic-version': '2024-01-01',
      },
      body: JSON.stringify(anthropicRequest()),
    });
    expect(response.status).toBe(200);
    await response.text();
    expect(upstream.requests[0]?.headers['anthropic-version']).toBe('2024-01-01');
  });

  it('跨协议转换同样补全 extraBody 且不覆盖协议字段', async () => {
    const upstream = await fakeUpstream('text');
    const catalogProvider = provider(
      `${upstream.url}/v1`,
      [
        {
          protocol: 'openai_chat',
          authStyle: 'bearer',
          extraBody: { temperature: 0.2, metadata: { source: 'endpoint' } },
        },
      ],
      [{ protocol: 'openai_chat' }],
    );
    const gateway = await gatewayFor(catalogProvider);
    register(gateway, 'gateway-token', 'openai_chat', 'upstream-chat');
    const response = await post(gateway, '/v1/messages', 'gateway-token', anthropicRequest());
    expect(response.status).toBe(200);
    await response.text();
    expect(upstream.requests[0]?.body).toMatchObject({
      model: 'upstream-chat',
      stream: true,
      temperature: 0.2,
      metadata: { source: 'endpoint' },
    });
  });
});

describe('[model-gateway/endpoint-loopback-opt-in] 显式允许回环地址', () => {
  it('allowLoopback=true 时允许回环，未声明时仍拒绝', async () => {
    const upstream = await fakeUpstream('text');
    const allowed = provider(
      upstream.url,
      [{ protocol: 'anthropic_messages', authStyle: 'none', allowLoopback: true }],
      [{ protocol: 'anthropic_messages' }],
      null,
    );
    const allowedGateway = await gatewayFor(allowed, { allowLoopback: false });
    register(allowedGateway, 'gateway-token', 'anthropic_messages', 'upstream-model');
    const ok = await post(
      allowedGateway,
      '/v1/messages',
      'gateway-token',
      anthropicRequest(),
    );
    expect(ok.status).toBe(200);
    await ok.text();
    expect(upstream.requests).toHaveLength(1);

    const blocked = provider(
      upstream.url,
      [{ protocol: 'anthropic_messages', authStyle: 'none' }],
      [{ protocol: 'anthropic_messages' }],
      null,
    );
    const blockedGateway = await gatewayFor(blocked, { allowLoopback: false });
    register(blockedGateway, 'gateway-token', 'anthropic_messages', 'upstream-model', 'turn-2');
    const denied = await post(
      blockedGateway,
      '/v1/messages',
      'gateway-token',
      anthropicRequest(),
    );
    expect(denied.status).toBe(400);
    const payload = (await denied.json()) as { error?: { type?: string } };
    expect(payload.error?.type).toBe('permission_denied');
    expect(upstream.requests).toHaveLength(1);
  });
});
