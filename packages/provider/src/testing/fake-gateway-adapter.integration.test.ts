import { createServer } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentEvent } from '../types.js';
import { FakeGatewayProviderAdapter } from './fake-gateway-adapter.js';

const servers: Array<() => Promise<void>> = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((close) => close()));
});

async function startGatewayStub(): Promise<{
  url: string;
  requests: Array<{ headers: Record<string, string | string[] | undefined>; body: unknown }>;
}> {
  const requests: Array<{ headers: Record<string, string | string[] | undefined>; body: unknown }> = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      requests.push({ headers: request.headers, body: JSON.parse(text) as unknown });
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.write(
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"gateway reply"}}\n\n',
      );
      response.write(
        'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"input_tokens":2,"output_tokens":1}}\n\n',
      );
      response.write('event: message_stop\ndata: {"type":"message_stop"}\n\n');
      response.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  servers.push(async () => {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  return { url: `http://127.0.0.1:${port}`, requests };
}

describe('[provider-adapters/turn-input-snapshot] 网关 fake adapter', () => {
  it('把 turn 快照的 modelRef/effort 发到网关并解析 SSE', async () => {
    const stub = await startGatewayStub();
    const adapter = new FakeGatewayProviderAdapter();
    await adapter.openSession({ sessionId: 'session', workspacePath: process.cwd() });
    const events: AgentEvent[] = [];
    for await (const event of adapter.startTurn({
      sessionId: 'session',
      turnId: 'turn',
      agentId: 'fake-gateway-agent',
      input: 'hi',
      modelRef: { providerId: 'custom', modelId: 'model-1' },
      effort: 'high',
      route: 'gateway',
      gateway: { url: stub.url, token: 'gateway-token', inboundProtocol: 'anthropic_messages' },
    })) {
      events.push(event);
    }
    await adapter.close();
    expect(events).toEqual([
      { type: 'delta', text: 'gateway reply' },
      { type: 'usage', inputTokens: 2, outputTokens: 1 },
      { type: 'completed', text: 'gateway reply' },
    ]);
    expect(stub.requests[0]?.headers['x-api-key']).toBe('gateway-token');
    expect(stub.requests[0]?.body).toMatchObject({
      model: 'agentgo/custom/model-1',
      messages: [{ role: 'user', content: 'hi' }],
    });
  });
});
