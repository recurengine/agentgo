import { describe, expect, it } from 'vitest';
import {
  mapAcpThoughtChunk,
  mapAcpUpdate,
  mapPermissionRequest,
  parseAcpAvailableCommands,
  type AcpThoughtSegment,
} from './mapper.js';

describe('ACP update mapper', () => {
  it('maps agent message chunks to deltas', () => {
    expect(
      mapAcpUpdate(
        {
          sessionId: 's1',
          update: {
            sessionUpdate: 'agent_message_chunk',
            messageId: 'm1',
            content: { type: 'text', text: 'hi' },
          },
        },
        'google',
      ),
    ).toEqual([{ type: 'delta', text: 'hi', provider: 'google', itemId: 'm1' }]);
  });

  it('does not map thought chunks without segment state', () => {
    expect(
      mapAcpUpdate(
        {
          sessionId: 's1',
          update: {
            sessionUpdate: 'agent_thought_chunk',
            messageId: 't1',
            content: { type: 'text', text: 'thinking' },
          },
        },
        'google',
      ),
    ).toEqual([]);
  });

  it('maps tool call lifecycle', () => {
    const started = mapAcpUpdate(
      {
        sessionId: 's1',
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 'tool-1',
          title: 'Bash',
          kind: 'execute',
          rawInput: { command: 'ls' },
        },
      },
      'google',
    );
    expect(started[0]).toMatchObject({
      type: 'item_started',
      item: { type: 'toolCall', id: 'tool-1', kind: 'command', input: { command: 'ls' } },
    });
    const completed = mapAcpUpdate(
      {
        sessionId: 's1',
        update: {
          sessionUpdate: 'tool_call_update',
          toolCallId: 'tool-1',
          status: 'completed',
          rawOutput: 'ok',
        },
      },
      'google',
    );
    expect(completed[0]).toMatchObject({
      type: 'item_completed',
      item: { type: 'toolCall', id: 'tool-1', status: 'completed', result: 'ok' },
    });
  });

  it('maps permission requests', () => {
    const mapped = mapPermissionRequest({
      sessionId: 's1',
      toolCall: { toolCallId: 'tool-1', title: 'Bash', kind: 'execute' },
      options: [{ optionId: 'allow-once', kind: 'allow_once' }],
    });
    expect(mapped.event).toMatchObject({
      type: 'permission_request',
      kind: 'execute',
      detail: 'Bash',
    });
    expect(mapped.options).toHaveLength(1);
  });
});

describe('[provider-adapters/acp-thought-accumulate] ACP thought chunk 累积', () => {
  function thought(text: string, messageId?: string) {
    return {
      sessionUpdate: 'agent_thought_chunk',
      ...(messageId === undefined ? {} : { messageId }),
      content: { type: 'text', text },
    };
  }

  it('同一段使用稳定 id 并累积全文', () => {
    let allocated = 0;
    const allocateId = () => {
      allocated += 1;
      return `thinking-${allocated}`;
    };
    const first = mapAcpThoughtChunk(thought('Let me '), 'moonshot', null, allocateId);
    expect(first?.segment).toEqual({ id: 'thinking-1', text: 'Let me ' });
    expect(first?.event).toEqual({
      type: 'item_completed',
      item: {
        type: 'reasoning',
        id: 'thinking-1',
        status: 'completed',
        provider: 'moonshot',
        summary: [],
        content: ['Let me '],
      },
    });

    const second = mapAcpThoughtChunk(
      thought('think.'),
      'moonshot',
      first?.segment ?? null,
      allocateId,
    );
    expect(second?.segment).toEqual({ id: 'thinking-1', text: 'Let me think.' });
    expect(second?.event.item).toMatchObject({
      type: 'reasoning',
      id: 'thinking-1',
      content: ['Let me think.'],
    });
    expect(allocated).toBe(1);
  });

  it('相同 messageId 累积，不同 messageId 切段，缺失不切段', () => {
    let allocated = 0;
    const allocateId = () => {
      allocated += 1;
      return `thinking-${allocated}`;
    };
    const first = mapAcpThoughtChunk(thought('A', 'm1'), 'moonshot', null, allocateId);
    const same = mapAcpThoughtChunk(
      thought('B', 'm1'),
      'moonshot',
      first?.segment ?? null,
      allocateId,
    );
    expect(same?.segment).toMatchObject({ id: 'thinking-1', text: 'AB', messageId: 'm1' });

    const missing = mapAcpThoughtChunk(
      thought('C'),
      'moonshot',
      same?.segment ?? null,
      allocateId,
    );
    expect(missing?.segment).toMatchObject({ id: 'thinking-1', text: 'ABC', messageId: 'm1' });

    const adopted = mapAcpThoughtChunk(
      thought('D', 'm2'),
      'moonshot',
      missing?.segment ?? null,
      allocateId,
    );
    expect(adopted?.segment).toMatchObject({ id: 'thinking-2', text: 'D', messageId: 'm2' });
    expect(allocated).toBe(2);
  });

  it('[provider-adapters/acp-thought-ignore-empty] 空文本与非文本不产生 item、不改状态', () => {
    let allocated = 0;
    const allocateId = () => {
      allocated += 1;
      return `thinking-${allocated}`;
    };
    const previous: AcpThoughtSegment = { id: 'thinking-existing', text: 'kept' };
    expect(mapAcpThoughtChunk(thought(''), 'moonshot', previous, allocateId)).toBeNull();
    expect(
      mapAcpThoughtChunk(
        { sessionUpdate: 'agent_thought_chunk', content: { type: 'image', data: 'x' } },
        'moonshot',
        previous,
        allocateId,
      ),
    ).toBeNull();
    expect(allocated).toBe(0);

    const whitespace = mapAcpThoughtChunk(
      thought(' '),
      'moonshot',
      previous,
      allocateId,
    );
    expect(whitespace?.segment).toEqual({ id: 'thinking-existing', text: 'kept ' });
  });
});

describe('ACP available commands', () => {
  it('parses availableCommands with input hint, aliases and builtin', () => {
    expect(
      parseAcpAvailableCommands({
        sessionUpdate: 'available_commands_update',
        availableCommands: [
          {
            name: '/review',
            description: 'Review changes',
            input: { hint: '<path>' },
            aliases: ['rv', 3],
          },
          { name: 'test', inputHint: 'args' },
          { name: 42 },
          { description: 'missing name' },
        ],
      }),
    ).toEqual([
      {
        name: 'review',
        description: 'Review changes',
        argumentHint: '<path>',
        aliases: ['rv'],
        source: 'acp',
      },
      { name: 'test', description: '', argumentHint: 'args', source: 'acp' },
    ]);
  });

  it('accepts the legacy commands field and explicit empty lists', () => {
    expect(
      parseAcpAvailableCommands({
        sessionUpdate: 'available_commands_update',
        commands: [{ name: 'compact', argumentHint: '[focus]' }],
      }),
    ).toEqual([
      { name: 'compact', description: '', argumentHint: '[focus]', source: 'acp' },
    ]);
    expect(
      parseAcpAvailableCommands({
        sessionUpdate: 'available_commands_update',
        availableCommands: [],
      }),
    ).toEqual([]);
  });

  it('returns null when the update carries no command information', () => {
    expect(parseAcpAvailableCommands({ sessionUpdate: 'agent_message_chunk' })).toBeNull();
    expect(parseAcpAvailableCommands({ sessionUpdate: 'available_commands_update' })).toBeNull();
  });
});

describe('[multi-agent-adapters/acp-usage] ACP usage_update 解析', () => {
  it('maps camelCase token fields', () => {
    expect(
      mapAcpUpdate(
        {
          sessionId: 's1',
          update: {
            sessionUpdate: 'usage_update',
            inputTokens: 10,
            outputTokens: 3,
            cachedReadTokens: 4,
          },
        },
        'google',
      ),
    ).toEqual([
      { type: 'usage', inputTokens: 10, cachedInputTokens: 4, outputTokens: 3, requestCount: 1 },
    ]);
  });

  it('maps snake_case token fields', () => {
    expect(
      mapAcpUpdate(
        {
          sessionId: 's1',
          update: {
            sessionUpdate: 'usage_update',
            input_tokens: 8,
            output_tokens: 1,
            cached_read_tokens: 2,
          },
        },
        'kimi',
      ),
    ).toEqual([
      { type: 'usage', inputTokens: 8, cachedInputTokens: 2, outputTokens: 1, requestCount: 1 },
    ]);
  });

  it('ignores context-occupancy-only updates', () => {
    expect(
      mapAcpUpdate(
        {
          sessionId: 's1',
          update: { sessionUpdate: 'usage_update', used: 120, size: 200_000 },
        },
        'kimi',
      ),
    ).toEqual([]);
  });

  it('does not lose cached tokens when input is absent', () => {
    expect(
      mapAcpUpdate(
        {
          sessionId: 's1',
          update: { sessionUpdate: 'usage_update', cached_read_tokens: 5 },
        },
        'kimi',
      ),
    ).toEqual([
      { type: 'usage', inputTokens: 5, cachedInputTokens: 5, requestCount: 1 },
    ]);
  });
});
