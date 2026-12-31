import { GatewayError } from '../types.js';
import { dataLine, parseSse, sseLine, type SseMessage } from '../sse.js';
import {
  stringContent,
  textOf,
  type CanonicalBlock,
  type CanonicalEvent,
  type CanonicalMessage,
  type CanonicalRequest,
  type CanonicalTool,
} from './canonical.js';

function recordOf(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)
    : {};
}

function arrayOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function numberOrUndefined(value: unknown): number | undefined {
  return typeof value === 'number' ? value : undefined;
}

function toolsFrom(
  value: unknown,
  shape: 'anthropic' | 'openai' | 'responses',
): CanonicalTool[] {
  return arrayOf(value).flatMap((tool) => {
    const record = recordOf(tool);
    if (shape === 'anthropic') {
      if (typeof record.name !== 'string') return [];
      return [
        {
          name: record.name,
          ...(typeof record.description === 'string'
            ? { description: record.description }
            : {}),
          inputSchema: record.input_schema ?? {},
        },
      ];
    }
    if (shape === 'responses') {
      const fn = typeof record.name === 'string' ? record : recordOf(record.function);
      if (typeof fn.name !== 'string') return [];
      return [
        {
          name: fn.name,
          ...(typeof fn.description === 'string' ? { description: fn.description } : {}),
          inputSchema: fn.parameters ?? {},
        },
      ];
    }
    const fn = recordOf(record.function);
    if (typeof fn.name !== 'string') return [];
    return [
      {
        name: fn.name,
        ...(typeof fn.description === 'string' ? { description: fn.description } : {}),
        inputSchema: fn.parameters ?? {},
      },
    ];
  });
}

/** Responses API 消息内容块使用 input_text/output_text，兼容纯 text。 */
function responsesContent(content: unknown): CanonicalBlock[] {
  if (typeof content === 'string') return [{ type: 'text', text: content }];
  if (!Array.isArray(content)) return [];
  const blocks: CanonicalBlock[] = [];
  for (const item of content) {
    const record = recordOf(item);
    if (
      (record.type === 'text' ||
        record.type === 'input_text' ||
        record.type === 'output_text') &&
      typeof record.text === 'string'
    ) {
      blocks.push({ type: 'text', text: record.text });
    }
  }
  return blocks;
}

function decodeChatMessages(messages: unknown[]): {
  system?: string;
  converted: CanonicalMessage[];
} {
  let system: string | undefined;
  const converted: CanonicalMessage[] = [];
  for (const item of messages) {
    const message = recordOf(item);
    const role = message.role;
    if (role === 'system') {
      system = [system, stringContent(message.content).map((block) => block.type === 'text' ? block.text : '').join('')]
        .filter((part) => part !== undefined && part.length > 0)
        .join('\n');
      continue;
    }
    if (role === 'tool') {
      converted.push({
        role: 'user',
        content: [
          {
            type: 'tool_result',
            toolUseId: typeof message.tool_call_id === 'string' ? message.tool_call_id : '',
            content:
              typeof message.content === 'string' ? message.content : JSON.stringify(message.content),
          },
        ],
      });
      continue;
    }
    const blocks = stringContent(message.content).filter(
      (block) => block.type !== 'text' || block.text.length > 0,
    );
    for (const call of arrayOf(message.tool_calls)) {
      const record = recordOf(call);
      const fn = recordOf(record.function);
      if (typeof record.id === 'string' && typeof fn.name === 'string') {
        let input: unknown = {};
        try {
          input = typeof fn.arguments === 'string' ? JSON.parse(fn.arguments) : (fn.arguments ?? {});
        } catch {
          input = {};
        }
        blocks.push({ type: 'tool_use', id: record.id, name: fn.name, input });
      }
    }
    converted.push({
      role: role === 'assistant' ? 'assistant' : 'user',
      content: blocks,
    });
  }
  return { ...(system === undefined ? {} : { system }), converted };
}

function decodeResponsesInput(input: unknown): {
  system?: string;
  converted: CanonicalMessage[];
} {
  if (typeof input === 'string') {
    return { converted: [{ role: 'user', content: [{ type: 'text', text: input }] }] };
  }
  const converted: CanonicalMessage[] = [];
  for (const item of arrayOf(input)) {
    const record = recordOf(item);
    if (record.type === 'function_call_output') {
      converted.push({
        role: 'user',
        content: [
          {
            type: 'tool_result',
            toolUseId: typeof record.call_id === 'string' ? record.call_id : '',
            content: typeof record.output === 'string' ? record.output : JSON.stringify(record.output),
          },
        ],
      });
      continue;
    }
    if (record.type === 'function_call') {
      let parsed: unknown = {};
      try {
        parsed = typeof record.arguments === 'string' ? JSON.parse(record.arguments) : {};
      } catch {
        parsed = {};
      }
      converted.push({
        role: 'assistant',
        content: [
          {
            type: 'tool_use',
            id: typeof record.call_id === 'string' ? record.call_id : '',
            name: typeof record.name === 'string' ? record.name : '',
            input: parsed,
          },
        ],
      });
      continue;
    }
    const role = record.role === 'assistant' ? 'assistant' : 'user';
    converted.push({ role, content: responsesContent(record.content) });
  }
  return { converted };
}

export function parseAnthropicRequest(body: unknown): CanonicalRequest {
  const record = recordOf(body);
  const system =
    typeof record.system === 'string'
      ? record.system
      : stringContent(record.system).map((block) => (block.type === 'text' ? block.text : '')).join('');
  const maxTokens = numberOrUndefined(record.max_tokens);
  return {
    model: typeof record.model === 'string' ? record.model : '',
    ...(system.length > 0 ? { system } : {}),
    messages: arrayOf(record.messages).map((item) => {
      const message = recordOf(item);
      return {
        role: message.role === 'assistant' ? 'assistant' : 'user',
        content: stringContent(message.content),
      };
    }),
    tools: toolsFrom(record.tools, 'anthropic'),
    ...(maxTokens === undefined ? {} : { maxTokens }),
    stream: record.stream === true,
  };
}

export function parseChatRequest(body: unknown): CanonicalRequest {
  const record = recordOf(body);
  const decoded = decodeChatMessages(arrayOf(record.messages));
  const maxTokens = numberOrUndefined(record.max_tokens);
  return {
    model: typeof record.model === 'string' ? record.model : '',
    ...(decoded.system === undefined ? {} : { system: decoded.system }),
    messages: decoded.converted,
    tools: toolsFrom(record.tools, 'openai'),
    ...(maxTokens === undefined ? {} : { maxTokens }),
    stream: record.stream === true,
  };
}

export function parseResponsesRequest(body: unknown): CanonicalRequest {
  const record = recordOf(body);
  const decoded = decodeResponsesInput(record.input);
  const instructions = typeof record.instructions === 'string' ? record.instructions : undefined;
  const maxTokens = numberOrUndefined(record.max_output_tokens);
  return {
    model: typeof record.model === 'string' ? record.model : '',
    ...(instructions === undefined ? {} : { system: instructions }),
    messages: decoded.converted,
    tools: toolsFrom(record.tools, 'responses'),
    ...(maxTokens === undefined ? {} : { maxTokens }),
    stream: record.stream === true,
  };
}

function encodeMessageBlocks(blocks: readonly CanonicalBlock[]): unknown[] {
  return blocks.map((block) => {
    if (block.type === 'text') return { type: 'text', text: block.text };
    if (block.type === 'tool_use') {
      return { type: 'tool_use', id: block.id, name: block.name, input: block.input };
    }
    return { type: 'tool_result', tool_use_id: block.toolUseId, content: block.content };
  });
}

export function encodeAnthropicRequest(request: CanonicalRequest, model: string): unknown {
  return {
    model,
    max_tokens: request.maxTokens ?? 1024,
    ...(request.system === undefined ? {} : { system: request.system }),
    messages: request.messages.map((message) => ({
      role: message.role,
      content: encodeMessageBlocks(message.content),
    })),
    ...(request.tools.length === 0
      ? {}
      : {
          tools: request.tools.map((tool) => ({
            name: tool.name,
            ...(tool.description === undefined ? {} : { description: tool.description }),
            input_schema: tool.inputSchema,
          })),
        }),
    stream: request.stream,
  };
}

export function encodeChatRequest(request: CanonicalRequest, model: string): unknown {
  const messages: unknown[] = [];
  if (request.system !== undefined) messages.push({ role: 'system', content: request.system });
  for (const message of request.messages) {
    const toolResults = message.content.filter((block) => block.type === 'tool_result');
    for (const block of toolResults) {
      if (block.type === 'tool_result') {
        messages.push({ role: 'tool', tool_call_id: block.toolUseId, content: block.content });
      }
    }
    const text = textOf(message.content);
    const toolUses = message.content.filter((block) => block.type === 'tool_use');
    if (text.length > 0 || toolUses.length > 0) {
      messages.push({
        role: message.role,
        content: text,
        ...(toolUses.length === 0
          ? {}
          : {
              tool_calls: toolUses.map((block) =>
                block.type === 'tool_use'
                  ? {
                      id: block.id,
                      type: 'function',
                      function: { name: block.name, arguments: JSON.stringify(block.input) },
                    }
                  : {},
              ),
            }),
      });
    }
  }
  return {
    model,
    messages,
    ...(request.maxTokens === undefined ? {} : { max_tokens: request.maxTokens }),
    ...(request.tools.length === 0
      ? {}
      : {
          tools: request.tools.map((tool) => ({
            type: 'function',
            function: {
              name: tool.name,
              ...(tool.description === undefined ? {} : { description: tool.description }),
              parameters: tool.inputSchema,
            },
          })),
        }),
    stream: request.stream,
  };
}

export function encodeResponsesRequest(request: CanonicalRequest, model: string): unknown {
  const input: unknown[] = [];
  for (const message of request.messages) {
    for (const block of message.content) {
      if (block.type === 'text') {
        input.push({ role: message.role, content: [{ type: 'input_text', text: block.text }] });
      } else if (block.type === 'tool_use') {
        input.push({
          type: 'function_call',
          call_id: block.id,
          name: block.name,
          arguments: JSON.stringify(block.input),
        });
      } else {
        input.push({
          type: 'function_call_output',
          call_id: block.toolUseId,
          output: block.content,
        });
      }
    }
  }
  return {
    model,
    ...(request.system === undefined ? {} : { instructions: request.system }),
    input,
    ...(request.maxTokens === undefined ? {} : { max_output_tokens: request.maxTokens }),
    ...(request.tools.length === 0
      ? {}
      : {
          tools: request.tools.map((tool) => ({
            type: 'function',
            name: tool.name,
            ...(tool.description === undefined ? {} : { description: tool.description }),
            parameters: tool.inputSchema,
          })),
        }),
    stream: request.stream,
  };
}

export async function* parseAnthropicEvents(
  body: ReadableStream<Uint8Array> | null,
): AsyncIterable<CanonicalEvent> {
  let tool: { id: string; name: string; json: string } | null = null;
  for await (const message of parseSse(body)) {
    if (message.data === '[DONE]') continue;
    const data = recordOf(JSON.parse(message.data));
    if (data.type === 'content_block_start') {
      const block = recordOf(data.content_block);
      if (block.type === 'tool_use' && typeof block.id === 'string' && typeof block.name === 'string') {
        tool = { id: block.id, name: block.name, json: '' };
      }
    } else if (data.type === 'content_block_delta') {
      const delta = recordOf(data.delta);
      if (delta.type === 'text_delta' && typeof delta.text === 'string') {
        yield { type: 'text', text: delta.text };
      }
      if (delta.type === 'input_json_delta' && tool !== null) {
        tool.json += typeof delta.partial_json === 'string' ? delta.partial_json : '';
      }
    } else if (data.type === 'content_block_stop' && tool !== null) {
      let input: unknown = {};
      try {
        input = tool.json.length > 0 ? JSON.parse(tool.json) : {};
      } catch {
        input = {};
      }
      yield { type: 'tool_use', id: tool.id, name: tool.name, input };
      tool = null;
    } else if (data.type === 'message_delta') {
      const usage = recordOf(data.usage);
      if (usage.output_tokens !== undefined) {
        yield {
          type: 'usage',
          ...(usage.input_tokens === undefined ? {} : { inputTokens: Number(usage.input_tokens) }),
          outputTokens: Number(usage.output_tokens),
        };
      }
      const stopReason = data.stop_reason ?? recordOf(data.delta).stop_reason;
      if (stopReason !== undefined) {
        yield { type: 'stop', reason: String(stopReason) };
      }
    } else if (data.type === 'message_stop') {
      yield { type: 'stop' };
    } else if (data.type === 'error') {
      const error = recordOf(data.error);
      yield {
        type: 'error',
        code: typeof error.type === 'string' ? error.type : 'upstream_error',
        message: typeof error.message === 'string' ? error.message : 'upstream error',
      };
    }
  }
}

export async function* parseChatEvents(
  body: ReadableStream<Uint8Array> | null,
): AsyncIterable<CanonicalEvent> {
  const tools = new Map<number, { id: string; name: string; args: string }>();
  for await (const message of parseSse(body)) {
    if (message.data === '[DONE]') {
      yield { type: 'stop' };
      continue;
    }
    const data = recordOf(JSON.parse(message.data));
    const choice = recordOf(arrayOf(data.choices)[0]);
    const delta = recordOf(choice.delta);
    if (typeof delta.content === 'string' && delta.content.length > 0) {
      yield { type: 'text', text: delta.content };
    }
    for (const [position, call] of arrayOf(delta.tool_calls).entries()) {
      const record = recordOf(call);
      const fn = recordOf(record.function);
      const index = typeof record.index === 'number' ? record.index : position;
      const existing = tools.get(index);
      const id = typeof record.id === 'string' ? record.id : (existing?.id ?? `tool-${index}`);
      const name = typeof fn.name === 'string' ? fn.name : (existing?.name ?? '');
      tools.set(index, {
        id,
        name,
        args: `${existing?.args ?? ''}${typeof fn.arguments === 'string' ? fn.arguments : ''}`,
      });
    }
    if (choice.finish_reason !== undefined && choice.finish_reason !== null) {
      for (const tool of tools.values()) {
        let input: unknown = {};
        try {
          input = tool.args.length > 0 ? JSON.parse(tool.args) : {};
        } catch {
          input = {};
        }
        yield { type: 'tool_use', id: tool.id, name: tool.name, input };
      }
      yield { type: 'stop', reason: String(choice.finish_reason) };
    }
    if (data.usage !== undefined) {
      const usage = recordOf(data.usage);
      yield {
        type: 'usage',
        ...(usage.prompt_tokens === undefined ? {} : { inputTokens: Number(usage.prompt_tokens) }),
        ...(usage.completion_tokens === undefined
          ? {}
          : { outputTokens: Number(usage.completion_tokens) }),
      };
    }
  }
}

export async function* parseResponsesEvents(
  body: ReadableStream<Uint8Array> | null,
): AsyncIterable<CanonicalEvent> {
  for await (const message of parseSse(body)) {
    if (message.data === '[DONE]') continue;
    const data = recordOf(JSON.parse(message.data));
    if (data.type === 'response.output_text.delta' && typeof data.delta === 'string') {
      yield { type: 'text', text: data.delta };
    } else if (data.type === 'response.output_item.added') {
      const item = recordOf(data.item);
      if (item.type === 'function_call') {
        let input: unknown = {};
        if (typeof item.arguments === 'string' && item.arguments.trim().length > 0) {
          try {
            input = JSON.parse(item.arguments);
          } catch {
            input = {};
          }
        } else if (typeof item.arguments === 'object' && item.arguments !== null) {
          input = item.arguments;
        }
        yield {
          type: 'tool_use',
          id: typeof item.call_id === 'string' ? item.call_id : '',
          name: typeof item.name === 'string' ? item.name : '',
          input,
        };
      }
    } else if (data.type === 'response.completed') {
      const response = recordOf(data.response);
      const usage = recordOf(response.usage);
      yield {
        type: 'usage',
        ...(usage.input_tokens === undefined ? {} : { inputTokens: Number(usage.input_tokens) }),
        ...(usage.output_tokens === undefined ? {} : { outputTokens: Number(usage.output_tokens) }),
      };
      yield { type: 'stop' };
    } else if (data.type === 'error') {
      yield {
        type: 'error',
        code: 'upstream_error',
        message: typeof data.message === 'string' ? data.message : 'upstream error',
      };
    }
  }
}

export async function* encodeAnthropicEvents(
  events: AsyncIterable<CanonicalEvent>,
  model: string,
): AsyncIterable<string> {
  yield sseLine('message_start', {
    type: 'message_start',
    message: { id: 'msg_gateway', type: 'message', role: 'assistant', model, content: [] },
  });
  let openTextIndex: number | null = null;
  let nextBlockIndex = 0;
  let usage: { inputTokens?: number; outputTokens?: number } | null = null;
  let stopReason = 'end_turn';
  for await (const event of events) {
    if (event.type === 'text') {
      if (openTextIndex === null) {
        openTextIndex = nextBlockIndex;
        nextBlockIndex += 1;
        yield sseLine('content_block_start', {
          type: 'content_block_start',
          index: openTextIndex,
          content_block: { type: 'text', text: '' },
        });
      }
      yield sseLine('content_block_delta', {
        type: 'content_block_delta',
        index: openTextIndex,
        delta: { type: 'text_delta', text: event.text },
      });
    } else if (event.type === 'tool_use') {
      if (openTextIndex !== null) {
        yield sseLine('content_block_stop', { type: 'content_block_stop', index: openTextIndex });
        openTextIndex = null;
      }
      const index = nextBlockIndex;
      nextBlockIndex += 1;
      yield sseLine('content_block_start', {
        type: 'content_block_start',
        index,
        content_block: { type: 'tool_use', id: event.id, name: event.name, input: {} },
      });
      yield sseLine('content_block_delta', {
        type: 'content_block_delta',
        index,
        delta: { type: 'input_json_delta', partial_json: JSON.stringify(event.input) },
      });
      yield sseLine('content_block_stop', { type: 'content_block_stop', index });
    } else if (event.type === 'usage') {
      usage = {
        ...(event.inputTokens === undefined ? {} : { inputTokens: event.inputTokens }),
        ...(event.outputTokens === undefined ? {} : { outputTokens: event.outputTokens }),
      };
    } else if (event.type === 'stop') {
      stopReason = event.reason ?? 'end_turn';
    } else if (event.type === 'error') {
      yield sseLine('error', { type: 'error', error: { type: event.code, message: event.message } });
      return;
    }
  }
  if (openTextIndex !== null) {
    yield sseLine('content_block_stop', { type: 'content_block_stop', index: openTextIndex });
  }
  yield sseLine('message_delta', {
    type: 'message_delta',
    delta: { stop_reason: stopReason },
    usage: {
      ...(usage?.inputTokens === undefined ? {} : { input_tokens: usage.inputTokens }),
      ...(usage?.outputTokens === undefined ? {} : { output_tokens: usage.outputTokens }),
    },
  });
  yield sseLine('message_stop', { type: 'message_stop' });
}

export async function* encodeChatEvents(
  events: AsyncIterable<CanonicalEvent>,
): AsyncIterable<string> {
  let usage: { inputTokens?: number; outputTokens?: number } | null = null;
  let stopReason: string | null = null;
  let nextToolCallIndex = 0;
  for await (const event of events) {
    if (event.type === 'text') {
      yield dataLine({
        id: 'chatcmpl-gateway',
        object: 'chat.completion.chunk',
        choices: [{ index: 0, delta: { content: event.text }, finish_reason: null }],
      });
    } else if (event.type === 'tool_use') {
      const index = nextToolCallIndex;
      nextToolCallIndex += 1;
      yield dataLine({
        id: 'chatcmpl-gateway',
        object: 'chat.completion.chunk',
        choices: [
          {
            index: 0,
            delta: {
              tool_calls: [
                {
                  index,
                  id: event.id,
                  type: 'function',
                  function: { name: event.name, arguments: JSON.stringify(event.input) },
                },
              ],
            },
            finish_reason: null,
          },
        ],
      });
    } else if (event.type === 'usage') {
      usage = {
        ...(event.inputTokens === undefined ? {} : { inputTokens: event.inputTokens }),
        ...(event.outputTokens === undefined ? {} : { outputTokens: event.outputTokens }),
      };
    } else if (event.type === 'stop') {
      stopReason = event.reason ?? 'stop';
    } else if (event.type === 'error') {
      yield dataLine({ error: { type: event.code, message: event.message } });
      yield 'data: [DONE]\n\n';
      return;
    }
  }
  yield dataLine({
    id: 'chatcmpl-gateway',
    object: 'chat.completion.chunk',
    choices: [{ index: 0, delta: {}, finish_reason: stopReason ?? 'stop' }],
    ...(usage === null
      ? {}
      : {
          usage: {
            ...(usage.inputTokens === undefined ? {} : { prompt_tokens: usage.inputTokens }),
            ...(usage.outputTokens === undefined ? {} : { completion_tokens: usage.outputTokens }),
          },
        }),
  });
  yield 'data: [DONE]\n\n';
}

export async function* encodeResponsesEvents(
  events: AsyncIterable<CanonicalEvent>,
): AsyncIterable<string> {
  let usage: { inputTokens?: number; outputTokens?: number } | null = null;
  for await (const event of events) {
    if (event.type === 'text') {
      yield sseLine('response.output_text.delta', {
        type: 'response.output_text.delta',
        delta: event.text,
      });
    } else if (event.type === 'tool_use') {
      yield sseLine('response.output_item.added', {
        type: 'response.output_item.added',
        item: {
          type: 'function_call',
          call_id: event.id,
          name: event.name,
          arguments: JSON.stringify(event.input),
        },
      });
    } else if (event.type === 'usage') {
      usage = {
        ...(event.inputTokens === undefined ? {} : { inputTokens: event.inputTokens }),
        ...(event.outputTokens === undefined ? {} : { outputTokens: event.outputTokens }),
      };
    } else if (event.type === 'error') {
      yield sseLine('error', { type: 'error', message: event.message });
      return;
    }
  }
  yield sseLine('response.completed', {
    type: 'response.completed',
    response: {
      status: 'completed',
      usage: {
        ...(usage?.inputTokens === undefined ? {} : { input_tokens: usage.inputTokens }),
        ...(usage?.outputTokens === undefined ? {} : { output_tokens: usage.outputTokens }),
      },
    },
  });
}


function geminiParts(parts: unknown[]): CanonicalBlock[] {
  const blocks: CanonicalBlock[] = [];
  for (const item of parts) {
    const part = recordOf(item);
    if (typeof part.text === 'string') {
      blocks.push({ type: 'text', text: part.text });
      continue;
    }
    const call = recordOf(part.functionCall);
    if (typeof call.name === 'string') {
      blocks.push({ type: 'tool_use', id: `${call.name}-${blocks.length}`, name: call.name, input: call.args ?? {} });
      continue;
    }
    const response = recordOf(part.functionResponse);
    if (typeof response.name === 'string') {
      blocks.push({
        type: 'tool_result',
        toolUseId: response.name,
        content:
          typeof response.response === 'string' ? response.response : JSON.stringify(response.response ?? {}),
      });
    }
  }
  return blocks;
}

function geminiTools(value: unknown): CanonicalTool[] {
  return arrayOf(value).flatMap((group) => {
    const declarations = arrayOf(recordOf(group).functionDeclarations);
    return declarations.flatMap((declaration) => {
      const tool = recordOf(declaration);
      if (typeof tool.name !== 'string') return [];
      return [{
        name: tool.name,
        ...(typeof tool.description === 'string' ? { description: tool.description } : {}),
        inputSchema: tool.parameters ?? {},
      }];
    });
  });
}

export function parseGeminiRequest(body: unknown, stream: boolean): CanonicalRequest {
  const record = recordOf(body);
  const systemParts = arrayOf(recordOf(record.systemInstruction).parts);
  const system = systemParts
    .map((part) => recordOf(part).text)
    .filter((text): text is string => typeof text === 'string')
    .join('\n');
  const messages: CanonicalMessage[] = [];
  for (const item of arrayOf(record.contents)) {
    const content = recordOf(item);
    const blocks = geminiParts(arrayOf(content.parts));
    messages.push({ role: content.role === 'model' ? 'assistant' : 'user', content: blocks });
  }
  const maxTokens = numberOrUndefined(recordOf(record.generationConfig).maxOutputTokens);
  return {
    model: typeof record.model === 'string' ? record.model : '',
    ...(system.length === 0 ? {} : { system }),
    messages,
    tools: geminiTools(record.tools),
    ...(maxTokens === undefined ? {} : { maxTokens }),
    stream,
  };
}

export function encodeGeminiRequest(request: CanonicalRequest, _model: string): unknown {
  const contents = request.messages.map((message) => {
    const parts: unknown[] = [];
    for (const block of message.content) {
      if (block.type === 'text') {
        parts.push({ text: block.text });
      } else if (block.type === 'tool_use') {
        parts.push({ functionCall: { name: block.name, args: block.input } });
      } else {
        parts.push({ functionResponse: { name: block.toolUseId, response: { content: block.content } } });
      }
    }
    return { role: message.role === 'assistant' ? 'model' : 'user', parts };
  });
  return {
    contents,
    ...(request.system === undefined
      ? {}
      : { systemInstruction: { parts: [{ text: request.system }] } }),
    ...(request.tools.length === 0
      ? {}
      : {
          tools: [{
            functionDeclarations: request.tools.map((tool) => ({
              name: tool.name,
              ...(tool.description === undefined ? {} : { description: tool.description }),
              parameters: tool.inputSchema,
            })),
          }],
        }),
    ...(request.maxTokens === undefined
      ? {}
      : { generationConfig: { maxOutputTokens: request.maxTokens } }),
  };
}

export async function* parseGeminiEvents(
  body: ReadableStream<Uint8Array> | null,
): AsyncIterable<CanonicalEvent> {
  for await (const message of parseSse(body)) {
    let data: Record<string, unknown>;
    try {
      data = recordOf(JSON.parse(message.data));
    } catch {
      continue;
    }
    if (data.error !== undefined) {
      const error = recordOf(data.error);
      yield {
        type: 'error',
        code: typeof error.status === 'string' ? error.status : 'upstream_error',
        message: typeof error.message === 'string' ? error.message : 'upstream error',
      };
      continue;
    }
    const usage = recordOf(data.usageMetadata);
    if (usage.promptTokenCount !== undefined || usage.candidatesTokenCount !== undefined) {
      yield {
        type: 'usage',
        ...(usage.promptTokenCount === undefined ? {} : { inputTokens: Number(usage.promptTokenCount) }),
        ...(usage.candidatesTokenCount === undefined
          ? {}
          : { outputTokens: Number(usage.candidatesTokenCount) }),
      };
    }
    for (const candidate of arrayOf(data.candidates)) {
      const candidateRecord = recordOf(candidate);
      const parts = arrayOf(recordOf(candidateRecord.content).parts);
      for (const block of geminiParts(parts)) {
        if (block.type === 'text') yield { type: 'text', text: block.text };
        else if (block.type === 'tool_use') yield { type: 'tool_use', id: block.id, name: block.name, input: block.input };
      }
      if (candidateRecord.finishReason !== undefined) {
        yield { type: 'stop', reason: String(candidateRecord.finishReason) };
      }
    }
  }
}

export async function* encodeGeminiEvents(
  events: AsyncIterable<CanonicalEvent>,
  _model?: string,
): AsyncIterable<string> {
  let usage: { inputTokens?: number; outputTokens?: number } | null = null;
  let finishReason: string | undefined;
  for await (const event of events) {
    if (event.type === 'text') {
      yield dataLine({
        candidates: [{ content: { role: 'model', parts: [{ text: event.text }] } }],
      });
    } else if (event.type === 'tool_use') {
      yield dataLine({
        candidates: [{
          content: {
            role: 'model',
            parts: [{ functionCall: { name: event.name, args: event.input } }],
          },
        }],
      });
    } else if (event.type === 'usage') {
      usage = {
        ...(event.inputTokens === undefined ? {} : { inputTokens: event.inputTokens }),
        ...(event.outputTokens === undefined ? {} : { outputTokens: event.outputTokens }),
      };
    } else if (event.type === 'stop') {
      finishReason = event.reason ?? 'STOP';
    } else if (event.type === 'error') {
      yield dataLine({ error: { code: event.code, message: event.message } });
      return;
    }
  }
  yield dataLine({
    candidates: [{ content: { role: 'model', parts: [] }, finishReason: finishReason ?? 'STOP' }],
    ...(usage === null
      ? {}
      : {
          usageMetadata: {
            ...(usage.inputTokens === undefined ? {} : { promptTokenCount: usage.inputTokens }),
            ...(usage.outputTokens === undefined ? {} : { candidatesTokenCount: usage.outputTokens }),
          },
        }),
  });
}

export interface CanonicalResponse {
  content: CanonicalBlock[];
  usage?: { inputTokens?: number; outputTokens?: number };
  stopReason?: string;
  error?: { code: string; message: string };
}

/**
 * Consume a canonical event stream into one complete response. Used for
 * cross-protocol non-streaming requests, where the gateway asks the upstream
 * for a stream but must return a single JSON body to the client.
 */
export async function collectCanonicalResponse(
  events: AsyncIterable<CanonicalEvent>,
): Promise<CanonicalResponse> {
  const content: CanonicalBlock[] = [];
  let openText: CanonicalBlock | null = null;
  let usage: { inputTokens?: number; outputTokens?: number } | undefined;
  let stopReason: string | undefined;
  for await (const event of events) {
    if (event.type === 'text') {
      if (event.text.length === 0) continue;
      if (openText !== null && openText.type === 'text') {
        openText.text += event.text;
      } else {
        openText = { type: 'text', text: event.text };
        content.push(openText);
      }
    } else if (event.type === 'tool_use') {
      content.push({ type: 'tool_use', id: event.id, name: event.name, input: event.input });
      openText = null;
    } else if (event.type === 'usage') {
      usage = {
        ...(usage ?? {}),
        ...(event.inputTokens === undefined ? {} : { inputTokens: event.inputTokens }),
        ...(event.outputTokens === undefined ? {} : { outputTokens: event.outputTokens }),
      };
    } else if (event.type === 'stop') {
      if (event.reason !== undefined) stopReason = event.reason;
    } else if (event.type === 'error') {
      return {
        content,
        ...(usage === undefined ? {} : { usage }),
        ...(stopReason === undefined ? {} : { stopReason }),
        error: { code: event.code, message: event.message },
      };
    }
  }
  return {
    content,
    ...(usage === undefined ? {} : { usage }),
    ...(stopReason === undefined ? {} : { stopReason }),
  };
}

function responseHasTools(response: CanonicalResponse): boolean {
  return response.content.some((block) => block.type === 'tool_use');
}

function anthropicStopReason(response: CanonicalResponse): string {
  const reason = response.stopReason;
  if (reason === 'length' || reason === 'max_tokens' || reason === 'MAX_TOKENS') return 'max_tokens';
  if (reason === 'content_filter') return 'refusal';
  if (responseHasTools(response)) return 'tool_use';
  if (reason === 'stop' || reason === 'STOP' || reason === undefined) return 'end_turn';
  return reason;
}

function chatStopReason(response: CanonicalResponse): string {
  const reason = response.stopReason;
  if (reason === 'max_tokens' || reason === 'MAX_TOKENS') return 'length';
  if (reason === 'content_filter') return 'content_filter';
  if (responseHasTools(response)) return 'tool_calls';
  if (reason === 'end_turn' || reason === 'STOP' || reason === undefined) return 'stop';
  return reason;
}

function geminiStopReason(response: CanonicalResponse): string {
  const reason = response.stopReason;
  if (reason === 'length' || reason === 'max_tokens' || reason === 'MAX_TOKENS') return 'MAX_TOKENS';
  if (reason === 'content_filter' || reason === 'refusal') return 'SAFETY';
  if (reason === 'STOP' || reason === 'stop' || reason === 'end_turn' || reason === 'tool_use' || reason === 'tool_calls' || reason === 'function_call') return 'STOP';
  if (reason !== undefined) return reason.toUpperCase();
  return 'STOP';
}

function responseText(content: readonly CanonicalBlock[]): string {
  return content
    .filter((block): block is CanonicalBlock & { type: 'text' } => block.type === 'text')
    .map((block) => block.text)
    .join('');
}

/** Encode a complete canonical response as the inbound protocol's non-stream JSON body. */
export function encodeNonStreamResponse(
  protocol: 'anthropic_messages' | 'openai_chat' | 'openai_responses' | 'gemini_generate_content',
  response: CanonicalResponse,
  model: string,
): unknown {
  if (protocol === 'anthropic_messages') {
    return {
      id: 'msg_gateway',
      type: 'message',
      role: 'assistant',
      model,
      content: response.content.map((block) =>
        block.type === 'text'
          ? { type: 'text', text: block.text }
          : block.type === 'tool_use'
            ? { type: 'tool_use', id: block.id, name: block.name, input: block.input }
            : { type: 'tool_result', tool_use_id: block.toolUseId, content: block.content },
      ),
      stop_reason: anthropicStopReason(response),
      stop_sequence: null,
      usage: {
        input_tokens: response.usage?.inputTokens ?? 0,
        output_tokens: response.usage?.outputTokens ?? 0,
      },
    };
  }
  if (protocol === 'openai_chat') {
    const tools = response.content.filter(
      (block): block is CanonicalBlock & { type: 'tool_use' } => block.type === 'tool_use',
    );
    const text = responseText(response.content);
    return {
      id: 'chatcmpl-gateway',
      object: 'chat.completion',
      created: 0,
      model,
      choices: [
        {
          index: 0,
          message: {
            role: 'assistant',
            content: text.length > 0 ? text : tools.length > 0 ? null : '',
            ...(tools.length === 0
              ? {}
              : {
                  tool_calls: tools.map((block) => ({
                    id: block.id,
                    type: 'function',
                    function: { name: block.name, arguments: JSON.stringify(block.input) },
                  })),
                }),
          },
          finish_reason: chatStopReason(response),
        },
      ],
      ...(response.usage === undefined
        ? {}
        : {
            usage: {
              prompt_tokens: response.usage.inputTokens ?? 0,
              completion_tokens: response.usage.outputTokens ?? 0,
              total_tokens: (response.usage.inputTokens ?? 0) + (response.usage.outputTokens ?? 0),
            },
          }),
    };
  }
  if (protocol === 'openai_responses') {
    const output: unknown[] = [];
    const text = responseText(response.content);
    if (text.length > 0) {
      output.push({
        type: 'message',
        id: 'msg_gateway',
        status: 'completed',
        role: 'assistant',
        content: [{ type: 'output_text', text, annotations: [] }],
      });
    }
    for (const block of response.content) {
      if (block.type !== 'tool_use') continue;
      output.push({
        type: 'function_call',
        id: `fc_${block.id}`,
        call_id: block.id,
        name: block.name,
        arguments: JSON.stringify(block.input),
        status: 'completed',
      });
    }
    return {
      id: 'resp_gateway',
      object: 'response',
      status: 'completed',
      model,
      output,
      ...(response.usage === undefined
        ? {}
        : {
            usage: {
              input_tokens: response.usage.inputTokens ?? 0,
              output_tokens: response.usage.outputTokens ?? 0,
              total_tokens: (response.usage.inputTokens ?? 0) + (response.usage.outputTokens ?? 0),
            },
          }),
    };
  }
  const parts: unknown[] = [];
  for (const block of response.content) {
    if (block.type === 'text') parts.push({ text: block.text });
    else if (block.type === 'tool_use') parts.push({ functionCall: { name: block.name, args: block.input } });
  }
  return {
    candidates: [
      {
        content: { role: 'model', parts },
        finishReason: geminiStopReason(response),
      },
    ],
    ...(response.usage === undefined
      ? {}
      : {
          usageMetadata: {
            promptTokenCount: response.usage.inputTokens ?? 0,
            candidatesTokenCount: response.usage.outputTokens ?? 0,
            totalTokenCount:
              (response.usage.inputTokens ?? 0) + (response.usage.outputTokens ?? 0),
          },
        }),
  };
}

export function parseUpstreamEvents(
  protocol: 'anthropic_messages' | 'openai_chat' | 'openai_responses' | 'gemini_generate_content',
  body: ReadableStream<Uint8Array> | null,
): AsyncIterable<CanonicalEvent> {
  if (protocol === 'anthropic_messages') return parseAnthropicEvents(body);
  if (protocol === 'openai_chat') return parseChatEvents(body);
  if (protocol === 'gemini_generate_content') return parseGeminiEvents(body);
  return parseResponsesEvents(body);
}

export function encodeInboundEvents(
  protocol: 'anthropic_messages' | 'openai_chat' | 'openai_responses' | 'gemini_generate_content',
  events: AsyncIterable<CanonicalEvent>,
  model: string,
): AsyncIterable<string> {
  if (protocol === 'anthropic_messages') return encodeAnthropicEvents(events, model);
  if (protocol === 'openai_chat') return encodeChatEvents(events);
  if (protocol === 'gemini_generate_content') return encodeGeminiEvents(events);
  return encodeResponsesEvents(events);
}

export function parseInboundRequest(
  protocol: 'anthropic_messages' | 'openai_chat' | 'openai_responses' | 'gemini_generate_content',
  body: unknown,
  stream = false,
): CanonicalRequest {
  if (protocol === 'anthropic_messages') return parseAnthropicRequest(body);
  if (protocol === 'openai_chat') return parseChatRequest(body);
  if (protocol === 'gemini_generate_content') return parseGeminiRequest(body, stream);
  return parseResponsesRequest(body);
}

export function encodeOutboundRequest(
  protocol: 'anthropic_messages' | 'openai_chat' | 'openai_responses' | 'gemini_generate_content',
  request: CanonicalRequest,
  model: string,
): unknown {
  if (protocol === 'anthropic_messages') return encodeAnthropicRequest(request, model);
  if (protocol === 'openai_chat') return encodeChatRequest(request, model);
  if (protocol === 'gemini_generate_content') return encodeGeminiRequest(request, model);
  return encodeResponsesRequest(request, model);
}

export { GatewayError, type SseMessage };
