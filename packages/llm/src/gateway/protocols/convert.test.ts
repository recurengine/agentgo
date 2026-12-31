import { describe, expect, it } from 'vitest';
import type { CanonicalEvent } from './canonical.js';
import {
  collectCanonicalResponse,
  encodeAnthropicEvents,
  encodeAnthropicRequest,
  encodeChatEvents,
  encodeChatRequest,
  encodeNonStreamResponse,
  encodeResponsesEvents,
  parseChatRequest,
  parseChatEvents,
  parseAnthropicEvents,
  parseAnthropicRequest,
  parseResponsesEvents,
  parseResponsesRequest,
} from './codecs.js';

function streamOf(text: string): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(text));
      controller.close();
    },
  });
}

async function collect<T>(iterable: AsyncIterable<T>): Promise<T[]> {
  const values: T[] = [];
  for await (const value of iterable) values.push(value);
  return values;
}

async function* eventsOf(...events: CanonicalEvent[]): AsyncIterable<CanonicalEvent> {
  for (const event of events) yield event;
}

describe('[model-gateway/anthropic-to-chat] 请求转换', () => {
  it('Anthropic 请求可转换为 Chat 请求', () => {
    const canonical = parseAnthropicRequest({
      model: 'claude-x',
      max_tokens: 128,
      system: 'be concise',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }],
      tools: [{ name: 'read', description: 'read a file', input_schema: { type: 'object' } }],
      stream: true,
    });
    expect(canonical.system).toBe('be concise');
    expect(canonical.tools[0]?.name).toBe('read');
    const chat = encodeAnthropicRequest(canonical, 'upstream-x') as {
      model: string;
      system: string;
      max_tokens: number;
      stream: boolean;
      tools: unknown[];
    };
    expect(chat).toMatchObject({
      model: 'upstream-x',
      system: 'be concise',
      max_tokens: 128,
      stream: true,
    });
    expect(chat.tools).toHaveLength(1);
  });

  it('Chat 请求可解析为 canonical', () => {
    const canonical = parseChatRequest({
      model: 'gpt-x',
      messages: [
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'hello' },
      ],
      tools: [{ type: 'function', function: { name: 'read', parameters: { type: 'object' } } }],
      max_tokens: 64,
      stream: true,
    });
    expect(canonical.system).toBe('sys');
    expect(canonical.messages[0]?.content[0]).toEqual({ type: 'text', text: 'hello' });
    expect(canonical.tools[0]?.name).toBe('read');
  });
});

describe('[model-gateway/responses-to-*] 流式解析', () => {
  it('解析 Anthropic SSE 的文本、usage 与 stop', async () => {
    const body = streamOf(
      [
        'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"hello"}}\n\n',
        'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"input_tokens":3,"output_tokens":2}}\n\n',
        'event: message_stop\ndata: {"type":"message_stop"}\n\n',
      ].join(''),
    );
    const events = await collect(parseAnthropicEvents(body));
    expect(events).toEqual([
      { type: 'text', text: 'hello' },
      { type: 'usage', inputTokens: 3, outputTokens: 2 },
      { type: 'stop', reason: 'end_turn' },
      { type: 'stop' },
    ]);
  });

  it('解析 Chat SSE 的文本、usage 与 [DONE]', async () => {
    const body = streamOf(
      [
        'data: {"choices":[{"index":0,"delta":{"content":"hi"},"finish_reason":null}]}\n\n',
        'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":2,"completion_tokens":1}}\n\n',
        'data: [DONE]\n\n',
      ].join(''),
    );
    const events = await collect(parseChatEvents(body));
    expect(events).toEqual([
      { type: 'text', text: 'hi' },
      { type: 'stop', reason: 'stop' },
      { type: 'usage', inputTokens: 2, outputTokens: 1 },
      { type: 'stop' },
    ]);
  });

  it('解析 Responses SSE 的文本与 completed', async () => {
    const body = streamOf(
      [
        'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"hi"}\n\n',
        'event: response.completed\ndata: {"type":"response.completed","response":{"usage":{"input_tokens":2,"output_tokens":1}}}\n\n',
      ].join(''),
    );
    const events = await collect(parseResponsesEvents(body));
    expect(events).toEqual([
      { type: 'text', text: 'hi' },
      { type: 'usage', inputTokens: 2, outputTokens: 1 },
      { type: 'stop' },
    ]);
  });
});

describe('canonical 事件编码', () => {
  it('编码 Anthropic SSE', async () => {
    const chunks = await collect(
      encodeAnthropicEvents(eventsOf({ type: 'text', text: 'hi' }, { type: 'stop' }), 'model-x'),
    );
    const text = chunks.join('');
    expect(text).toContain('message_start');
    expect(text).toContain('content_block_delta');
    expect(text).toContain('message_stop');
  });

  it('编码 Chat SSE 并以 [DONE] 结束', async () => {
    const chunks = await collect(
      encodeChatEvents(eventsOf({ type: 'text', text: 'hi' }, { type: 'stop' })),
    );
    const text = chunks.join('');
    expect(text).toContain('"content":"hi"');
    expect(text).toContain('data: [DONE]');
  });

  it('编码 Responses SSE', async () => {
    const chunks = await collect(
      encodeResponsesEvents(eventsOf({ type: 'text', text: 'hi' }, { type: 'stop' })),
    );
    const text = chunks.join('');
    expect(text).toContain('response.output_text.delta');
    expect(text).toContain('response.completed');
  });
});

describe('工具与错误分支', () => {
  it('Anthropic 工具请求转换为 Chat tool_calls，并保留 tool_result', () => {
    const canonical = parseAnthropicRequest({
      model: 'claude-x',
      system: [{ type: 'text', text: 'sys' }],
      messages: [
        { role: 'assistant', content: [{ type: 'tool_use', id: 'tool-1', name: 'read', input: { path: 'x' } }] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tool-1', content: 'ok' }] },
      ],
      stream: true,
    });
    expect(canonical.system).toBe('sys');
    expect(canonical.messages[0]?.content[0]).toEqual({
      type: 'tool_use',
      id: 'tool-1',
      name: 'read',
      input: { path: 'x' },
    });
    const chat = encodeChatRequest(canonical, 'upstream') as {
      messages: Array<{ role: string; tool_calls?: unknown[] }>;
    };
    expect(chat.messages.some((message) => message.tool_calls !== undefined)).toBe(true);
    expect(chat.messages.some((message) => message.role === 'tool')).toBe(true);
  });

  it('Chat 工具请求解析 assistant tool_calls 与 tool 结果', () => {
    const canonical = parseChatRequest({
      model: 'gpt-x',
      messages: [
        {
          role: 'assistant',
          content: '',
          tool_calls: [
            { id: 'tool-1', type: 'function', function: { name: 'read', arguments: '{"path":"x"}' } },
          ],
        },
        { role: 'tool', tool_call_id: 'tool-1', content: 'ok' },
      ],
    });
    expect(canonical.messages[0]?.content[0]).toMatchObject({ type: 'tool_use', id: 'tool-1' });
    expect(canonical.messages[1]?.content[0]).toMatchObject({ type: 'tool_result', toolUseId: 'tool-1' });
  });

  it('Responses 输入解析 function_call 与 function_call_output', () => {
    const canonical = parseResponsesRequest({
      model: 'gpt-x',
      input: [
        { type: 'function_call', call_id: 'tool-1', name: 'read', arguments: '{"path":"x"}' },
        { type: 'function_call_output', call_id: 'tool-1', output: 'ok' },
      ],
      instructions: 'sys',
    });
    expect(canonical.system).toBe('sys');
    expect(canonical.messages[0]?.content[0]).toMatchObject({ type: 'tool_use', id: 'tool-1' });
    expect(canonical.messages[1]?.content[0]).toMatchObject({ type: 'tool_result', toolUseId: 'tool-1' });
  });

  it('解析 Anthropic/Chat/Responses 工具与错误事件', async () => {
    const anthropic = await collect(
      parseAnthropicEvents(
        streamOf(
          'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"tool-1","name":"read"}}\n\nevent: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\\"path\\":\\"x\\"}"}}\n\nevent: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\nevent: error\ndata: {"type":"error","error":{"type":"overloaded","message":"busy"}}\n\n',
        ),
      ),
    );
    expect(anthropic[0]).toMatchObject({ type: 'tool_use', id: 'tool-1', name: 'read' });
    expect(anthropic[1]).toMatchObject({ type: 'error', code: 'overloaded' });

    const chat = await collect(
      parseChatEvents(
        streamOf(
          'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"tool-1","function":{"name":"read","arguments":"{\\"path\\":\\"x\\"}"}}]},"finish_reason":"tool_calls"}]}\n\ndata: [DONE]\n\n',
        ),
      ),
    );
    expect(chat[0]).toMatchObject({ type: 'tool_use', id: 'tool-1', name: 'read' });
    expect(chat[1]).toEqual({ type: 'stop', reason: 'tool_calls' });

    const responses = await collect(
      parseResponsesEvents(
        streamOf(
          'event: response.output_item.added\ndata: {"type":"response.output_item.added","item":{"type":"function_call","call_id":"tool-1","name":"read"}}\n\nevent: error\ndata: {"type":"error","message":"busy"}\n\n',
        ),
      ),
    );
    expect(responses[0]).toMatchObject({ type: 'tool_use', id: 'tool-1', name: 'read' });
    expect(responses[1]).toMatchObject({ type: 'error', code: 'upstream_error' });
  });

  it('编码工具与错误事件', async () => {
    const anthropic = (
      await collect(
        encodeAnthropicEvents(
          eventsOf(
            { type: 'tool_use', id: 'tool-1', name: 'read', input: { path: 'x' } },
            { type: 'usage', inputTokens: 1, outputTokens: 2 },
            { type: 'stop' },
          ),
          'model',
        ),
      )
    ).join('');
    expect(anthropic).toContain('tool_use');
    expect(anthropic).toContain('message_stop');

    const chat = (await collect(encodeChatEvents(eventsOf({ type: 'tool_use', id: 'tool-1', name: 'read', input: {} }, { type: 'stop' })))).join('');
    expect(chat).toContain('tool_calls');

    const responses = (await collect(encodeResponsesEvents(eventsOf({ type: 'tool_use', id: 'tool-1', name: 'read', input: {} }, { type: 'stop' })))).join('');
    expect(responses).toContain('function_call');

    const error = (await collect(encodeAnthropicEvents(eventsOf({ type: 'error', code: 'overloaded', message: 'busy' }), 'model'))).join('');
    expect(error).toContain('error');
  });
});

describe('Responses 请求与并行工具调用', () => {
  it('Responses 请求解析扁平 function 工具与 input_text/output_text', () => {
    const canonical = parseResponsesRequest({
      model: 'gpt-x',
      input: [
        { role: 'user', content: [{ type: 'input_text', text: 'hello' }] },
        { role: 'assistant', content: [{ type: 'output_text', text: 'hi' }] },
      ],
      tools: [
        {
          type: 'function',
          name: 'read',
          description: 'read a file',
          parameters: { type: 'object' },
        },
        { type: 'function', function: { name: 'write', parameters: { type: 'object' } } },
      ],
      stream: true,
    });
    expect(canonical.messages).toEqual([
      { role: 'user', content: [{ type: 'text', text: 'hello' }] },
      { role: 'assistant', content: [{ type: 'text', text: 'hi' }] },
    ]);
    expect(canonical.tools).toEqual([
      { name: 'read', description: 'read a file', inputSchema: { type: 'object' } },
      { name: 'write', inputSchema: { type: 'object' } },
    ]);
  });

  it('Chat 并行工具调用按 index 归并参数', async () => {
    const chunks = [
      {
        choices: [
          {
            index: 0,
            delta: {
              tool_calls: [
                { index: 0, id: 'call-a', function: { name: 'read', arguments: '{"path":' } },
                { index: 1, id: 'call-b', function: { name: 'write', arguments: '{"path":' } },
              ],
            },
            finish_reason: null,
          },
        ],
      },
      {
        choices: [
          {
            index: 0,
            delta: {
              tool_calls: [
                { index: 0, function: { arguments: '"a.ts"}' } },
                { index: 1, function: { arguments: '"b.ts"}' } },
              ],
            },
            finish_reason: 'tool_calls',
          },
        ],
      },
    ];
    const events = await collect(
      parseChatEvents(
        streamOf(chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join('')),
      ),
    );
    expect(events.filter((event) => event.type === 'tool_use')).toEqual([
      { type: 'tool_use', id: 'call-a', name: 'read', input: { path: 'a.ts' } },
      { type: 'tool_use', id: 'call-b', name: 'write', input: { path: 'b.ts' } },
    ]);
  });

  it('Anthropic 编码为每个并行工具调用分配独立 content block index', async () => {
    const chunks = await collect(
      encodeAnthropicEvents(
        eventsOf(
          { type: 'text', text: 'hi' },
          { type: 'tool_use', id: 'call-a', name: 'read', input: { path: 'a.ts' } },
          { type: 'tool_use', id: 'call-b', name: 'write', input: { path: 'b.ts' } },
          { type: 'stop' },
        ),
        'model-x',
      ),
    );
    const dataEvents = chunks
      .flatMap((chunk) => chunk.split('\n\n'))
      .flatMap((block) => {
        const line = block.split('\n').find((part) => part.startsWith('data: '));
        return line === undefined
          ? []
          : [JSON.parse(line.slice('data: '.length)) as Record<string, unknown>];
      });
    const starts = dataEvents.filter((event) => event.type === 'content_block_start');
    expect(starts.map((event) => event.index)).toEqual([0, 1, 2]);
    expect(
      starts.map((event) => (event.content_block as { type: string }).type),
    ).toEqual(['text', 'tool_use', 'tool_use']);
    const stops = dataEvents.filter((event) => event.type === 'content_block_stop');
    expect(stops.map((event) => event.index)).toEqual([0, 1, 2]);
  });

  it('Chat 编码为并行工具调用分配递增 index', async () => {
    const chunks = await collect(
      encodeChatEvents(
        eventsOf(
          { type: 'tool_use', id: 'call-a', name: 'read', input: { path: 'a.ts' } },
          { type: 'tool_use', id: 'call-b', name: 'write', input: { path: 'b.ts' } },
          { type: 'stop' },
        ),
      ),
    );
    const indices = chunks.flatMap((chunk) => {
      const data = chunk.replace(/^data: /, '').trim();
      if (data.length === 0 || data === '[DONE]') return [];
      const payload = JSON.parse(data) as {
        choices?: Array<{ delta?: { tool_calls?: Array<{ index: number }> } }>;
      };
      return (
        payload.choices?.[0]?.delta?.tool_calls?.map((call) => call.index) ?? []
      );
    });
    expect(indices).toEqual([0, 1]);
  });
});


describe('[model-gateway/cross-protocol-nonstream] 非流式响应聚合', () => {
  it('聚合文本、工具调用、usage 与结束原因并按四种协议编码', async () => {
    const response = await collectCanonicalResponse(
      eventsOf(
        { type: 'text', text: 'hello ' },
        { type: 'text', text: 'world' },
        { type: 'tool_use', id: 'call-1', name: 'read', input: { path: 'a.ts' } },
        { type: 'usage', inputTokens: 3, outputTokens: 2 },
        { type: 'stop', reason: 'end_turn' },
      ),
    );
    expect(response).toEqual({
      content: [
        { type: 'text', text: 'hello world' },
        { type: 'tool_use', id: 'call-1', name: 'read', input: { path: 'a.ts' } },
      ],
      usage: { inputTokens: 3, outputTokens: 2 },
      stopReason: 'end_turn',
    });

    expect(encodeNonStreamResponse('anthropic_messages', response, 'model-x')).toMatchObject({
      type: 'message',
      role: 'assistant',
      content: [
        { type: 'text', text: 'hello world' },
        { type: 'tool_use', id: 'call-1', name: 'read', input: { path: 'a.ts' } },
      ],
      stop_reason: 'tool_use',
      usage: { input_tokens: 3, output_tokens: 2 },
    });
    expect(encodeNonStreamResponse('openai_chat', response, 'model-x')).toMatchObject({
      object: 'chat.completion',
      choices: [
        {
          message: {
            role: 'assistant',
            content: 'hello world',
            tool_calls: [
              {
                id: 'call-1',
                type: 'function',
                function: { name: 'read', arguments: '{"path":"a.ts"}' },
              },
            ],
          },
          finish_reason: 'tool_calls',
        },
      ],
      usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
    });
    expect(encodeNonStreamResponse('openai_responses', response, 'model-x')).toMatchObject({
      object: 'response',
      status: 'completed',
      output: [
        { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'hello world' }] },
        {
          type: 'function_call',
          call_id: 'call-1',
          name: 'read',
          arguments: '{"path":"a.ts"}',
        },
      ],
      usage: { input_tokens: 3, output_tokens: 2, total_tokens: 5 },
    });
    expect(encodeNonStreamResponse('gemini_generate_content', response, 'model-x')).toMatchObject({
      candidates: [
        {
          content: {
            role: 'model',
            parts: [
              { text: 'hello world' },
              { functionCall: { name: 'read', args: { path: 'a.ts' } } },
            ],
          },
          finishReason: 'STOP',
        },
      ],
      usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 2, totalTokenCount: 5 },
    });
  });

  it('上游流错误保留为聚合错误而不是响应内容', async () => {
    const response = await collectCanonicalResponse(
      eventsOf(
        { type: 'text', text: 'partial' },
        { type: 'error', code: 'upstream_error', message: 'secret upstream detail' },
      ),
    );
    expect(response.error).toEqual({
      code: 'upstream_error',
      message: 'secret upstream detail',
    });
  });
});
