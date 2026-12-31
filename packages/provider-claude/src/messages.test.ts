import { describe, expect, it } from 'vitest';
import { mapClaudeMessage } from './messages.js';

describe('[claude-adapter/stream-events] SDK 消息归一化', () => {
  it('assistant 文本与工具调用转为 delta/item_started', () => {
    const mapped = mapClaudeMessage({
      type: 'assistant',
      session_id: 'session-1',
      message: {
        content: [
          { type: 'text', text: 'hello' },
          { type: 'tool_use', id: 'tool-1', name: 'Read', input: { path: 'x' } },
        ],
      },
    });
    expect(mapped.sessionId).toBe('session-1');
    expect(mapped.events[0]).toMatchObject({ type: 'delta', text: 'hello', provider: 'anthropic' });
    expect(mapped.events[1]).toMatchObject({
      type: 'item_started',
      item: {
        type: 'toolCall',
        id: 'tool-1',
        name: 'Read',
        provider: 'anthropic',
        status: 'inProgress',
        input: { path: 'x' },
      },
    });
  });

  it('[claude-adapter/context-usage][claude-adapter/usage-progress] assistant usage 计入上下文窗口并产生实时进度', () => {
    const mapped = mapClaudeMessage({
      type: 'assistant',
      message: {
        content: [{ type: 'text', text: 'hello' }],
        usage: {
          input_tokens: 10,
          cache_creation_input_tokens: 2,
          cache_read_input_tokens: 5,
          output_tokens: 3,
        },
      },
    });
    expect(mapped.events).toContainEqual({
      type: 'usage_progress',
      inputTokens: 17,
      cachedInputTokens: 5,
      outputTokens: 3,
    });
    expect(mapped.events).toContainEqual({
      type: 'context_usage',
      usedTokens: 20,
    });
  });

  it('不带 usage 的 assistant 不产生 usage_progress', () => {
    const mapped = mapClaudeMessage({
      type: 'assistant',
      message: { content: [{ type: 'text', text: 'hello' }] },
    });
    expect(mapped.events.some((event) => event.type === 'usage_progress')).toBe(false);
  });

  it('[claude-adapter/usage-progress] thinking_tokens 估算转为输出进度增量', () => {
    const mapped = mapClaudeMessage({
      type: 'system',
      subtype: 'thinking_tokens',
      estimated_tokens: 4,
      estimated_tokens_delta: 1,
    } as never);
    expect(mapped.events).toEqual([{ type: 'usage_progress', outputTokens: 1 }]);
  });

  it('非正数 thinking_tokens 增量不产生进度事件', () => {
    const mapped = mapClaudeMessage({
      type: 'system',
      subtype: 'thinking_tokens',
      estimated_tokens: 4,
      estimated_tokens_delta: 0,
    } as never);
    expect(mapped.events).toEqual([]);
  });

  it('context usage 使用最后一个非 advisor/compaction iteration', () => {
    const mapped = mapClaudeMessage({
      type: 'assistant',
      message: {
        content: [{ type: 'text', text: 'hello' }],
        usage: {
          input_tokens: 1,
          output_tokens: 1,
          iterations: [
            {
              type: 'advisor_message',
              input_tokens: 100,
              cache_creation_input_tokens: 0,
              cache_read_input_tokens: 0,
              output_tokens: 100,
            },
            {
              type: 'message',
              input_tokens: 10,
              cache_creation_input_tokens: 2,
              cache_read_input_tokens: 3,
              output_tokens: 4,
            },
            {
              type: 'compaction',
              input_tokens: 200,
              cache_creation_input_tokens: 0,
              cache_read_input_tokens: 0,
              output_tokens: 200,
            },
          ],
        },
      },
    });
    expect(mapped.events).toContainEqual({
      type: 'context_usage',
      usedTokens: 19,
    });
  });

  it('assistant thinking/redacted_thinking 转为 reasoning item', () => {
    const mapped = mapClaudeMessage({
      type: 'assistant',
      message: {
        content: [
          { type: 'thinking', thinking: 'thinking text', signature: 'sig-1' },
          { type: 'redacted_thinking', data: 'enc-1' },
        ],
      },
    });
    expect(mapped.events[0]).toMatchObject({
      type: 'item_completed',
      item: {
        type: 'reasoning',
        text: 'thinking text',
        signature: 'sig-1',
        provider: 'anthropic',
      },
    });
    expect(mapped.events[1]).toMatchObject({
      type: 'item_completed',
      item: { type: 'reasoning', redacted: true, encrypted: 'enc-1' },
    });
  });

  it('user tool_result 与 tool_use_result 转为 completed toolCall', () => {
    const mapped = mapClaudeMessage({
      type: 'user',
      message: {
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'tool-1',
            content: 'ok',
            is_error: false,
          },
        ],
      },
      tool_use_result: { structured: true },
    });
    expect(mapped.events).toHaveLength(1);
    expect(mapped.events[0]).toMatchObject({
      type: 'item_completed',
      item: {
        type: 'toolCall',
        id: 'tool-1',
        status: 'completed',
        result: { content: 'ok', structured: { structured: true } },
      },
    });
  });

  it('result 成功转 usage 与 completed', () => {
    const mapped = mapClaudeMessage({
      type: 'result',
      subtype: 'success',
      result: 'done',
      usage: { input_tokens: 3, output_tokens: 2 },
    });
    expect(mapped.terminal).toBe(true);
    expect(mapped.events).toEqual([
      { type: 'usage', inputTokens: 3, outputTokens: 2, requestCount: 1 },
      { type: 'completed', text: 'done' },
    ]);
  });

  it('[claude-adapter/usage-aggregate] result 汇总缓存与轮次', () => {
    const mapped = mapClaudeMessage({
      type: 'result',
      subtype: 'success',
      result: 'done',
      num_turns: 3,
      usage: {
        input_tokens: 3,
        cache_read_input_tokens: 4,
        cache_creation_input_tokens: 1,
        output_tokens: 2,
      },
    });
    expect(mapped.events[0]).toEqual({
      type: 'usage',
      inputTokens: 8,
      cachedInputTokens: 4,
      outputTokens: 2,
      requestCount: 3,
    });
  });

  it('result 错误转为稳定错误码', () => {
    const mapped = mapClaudeMessage({
      type: 'result',
      subtype: 'error_during_execution',
      is_error: true,
      errors: ['boom'],
    });
    expect(mapped.events).toEqual([
      { type: 'error', message: 'boom', code: 'error_during_execution' },
    ]);
  });

  it('stream_event 文本增量转为 delta', () => {
    const mapped = mapClaudeMessage({
      type: 'stream_event',
      event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'hi' } },
    });
    expect(mapped.events).toEqual([{ type: 'delta', text: 'hi', provider: 'anthropic' }]);
  });

  it('[claude-agent-adapter/synthetic-no-response-hidden] 合成占位行不产生事件', () => {
    const mapped = mapClaudeMessage({
      type: 'assistant',
      session_id: 'session-1',
      message: {
        model: '<synthetic>',
        content: [{ type: 'text', text: 'No response requested.' }],
      },
    });
    expect(mapped.sessionId).toBe('session-1');
    expect(mapped.events).toEqual([]);
  });

  it('API error 合成行仍产生事件', () => {
    const mapped = mapClaudeMessage({
      type: 'assistant',
      isApiErrorMessage: true,
      message: {
        model: '<synthetic>',
        content: [{ type: 'text', text: 'rate limited' }],
      },
    });
    expect(mapped.events).toEqual([
      { type: 'delta', text: 'rate limited', provider: 'anthropic' },
    ]);
  });

  it('prompt_suggestion 映射为建议字段而不产生 turn 事件', () => {
    const mapped = mapClaudeMessage({ type: 'prompt_suggestion', suggestion: 'Run tests' });
    expect(mapped).toEqual({ events: [], terminal: false, promptSuggestion: 'Run tests' });
  });
});
