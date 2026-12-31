import { describe, expect, it } from 'vitest';
import type { AgentEvent } from '@agentgo/provider';
import type { AppendLineInput, EventRepository } from '../store/index.js';
import { DaemonLineSynthesizer } from './line-synthesis.js';

function event(value: Record<string, unknown>): AgentEvent {
  return value as unknown as AgentEvent;
}

function synthesizer(inputs: AppendLineInput[]): DaemonLineSynthesizer {
  return new DaemonLineSynthesizer({
    sessionId: 's1',
    events: {
      lastLineUuid: () => null,
      appendLines: (batch: readonly AppendLineInput[]) =>
        batch.map((input) => {
          inputs.push(input);
          return {
            seq: inputs.length,
            sessionId: input.sessionId,
            type: input.entry.type,
            payload: input.entry,
            createdAt: input.createdAt,
            rowKind: 'line' as const,
          };
        }),
    } as unknown as EventRepository,
    publishDurable: () => undefined,
    now: () => 1_000,
  });
}

function blocks(entry: Record<string, unknown>): Array<Record<string, unknown>> {
  const message = entry.message as { content?: unknown } | undefined;
  return Array.isArray(message?.content) ? (message.content as Array<Record<string, unknown>>) : [];
}

describe('DaemonLineSynthesizer', () => {
  it('synthesizes user, text, tool, thinking and raw lines from AgentEvents', () => {
    const inputs: AppendLineInput[] = [];
    const synth = synthesizer(inputs);
    synth.beginTurn({ turnId: 't1', agentId: 'fake', provider: 'fake', input: 'hi' });
    synth.agentEvent(event({ type: 'delta', text: 'hello ', itemId: 'm1' }));
    synth.agentEvent(event({ type: 'delta', text: 'world' }));
    synth.agentEvent(
      event({
        type: 'item_completed',
        item: {
          type: 'agentMessage',
          id: 'm1',
          text: 'hello world',
          status: 'completed',
        },
      }),
    );
    synth.agentEvent(
      event({
        type: 'item_started',
        item: { type: 'toolCall', id: 'tool-1', name: 'Read', kind: 'other', status: 'inProgress' },
      }),
    );
    synth.agentEvent(
      event({
        type: 'item_completed',
        item: {
          type: 'toolCall',
          id: 'tool-1',
          name: 'Read',
          kind: 'other',
          status: 'completed',
          result: 'file body',
        },
      }),
    );
    synth.agentEvent(
      event({
        type: 'item_completed',
        item: {
          type: 'reasoning',
          id: 'r1',
          summary: [],
          content: [],
          status: 'completed',
          redacted: true,
          encrypted: 'enc-1',
        },
      }),
    );
    synth.agentEvent(
      event({
        type: 'item_completed',
        item: { type: 'raw', id: 'raw-1', itemType: 'custom', item: { v: 1 }, status: 'completed' },
      }),
    );
    synth.agentEvent(event({ type: 'tool_use', id: 'tool-2', name: 'Bash', input: { cmd: 'ls' } }));
    synth.agentEvent(
      event({
        type: 'item_completed',
        item: {
          type: 'toolCall',
          id: 'tool-2',
          name: 'Bash',
          kind: 'command',
          status: 'completed',
          result: { content: 'out', structured: { code: 0 } },
        },
      }),
    );
    synth.agentEvent(event({ type: 'completed', text: 'hello world' }));
    synth.endTurn();

    expect(inputs[0]?.entry).toMatchObject({
      type: 'user',
      message: { role: 'user', content: 'hi' },
    });
    const textLine = inputs.find(
      (input) => (input.entry as Record<string, unknown>).agentgoItemId === 'm1',
    );
    expect(textLine?.entry).toMatchObject({
      type: 'assistant',
      message: { content: [{ type: 'text', text: 'hello world' }] },
    });
    const toolUseLine = inputs.find((input) =>
      blocks(input.entry).some((block) => block.type === 'tool_use' && block.id === 'tool-1'),
    );
    expect(toolUseLine).toBeDefined();
    const toolResultLine = inputs.find((input) =>
      blocks(input.entry).some((block) => block.type === 'tool_result'),
    );
    expect(toolResultLine?.entry).toMatchObject({
      type: 'user',
      message: { content: [{ type: 'tool_result', tool_use_id: 'tool-1', content: 'file body' }] },
    });
    expect(
      inputs.some((input) =>
        blocks(input.entry).some((block) => block.type === 'redacted_thinking'),
      ),
    ).toBe(true);
    expect(
      inputs.some((input) => blocks(input.entry).some((block) => block.type === 'agentgo_raw')),
    ).toBe(true);
    const structuredResult = inputs.find(
      (input) => (input.entry as Record<string, unknown>).toolUseResult !== undefined,
    );
    expect(structuredResult?.entry).toMatchObject({ toolUseResult: { code: 0 } });
    for (const input of inputs) {
      expect(input.entry).toMatchObject({ agentgoSynthetic: true, agentgoProvider: 'fake' });
    }
  });

  it('[codex-adapter/tool-item-normalization] 归一化工具 item 合成 durable 行不重复参数', () => {
    const inputs: AppendLineInput[] = [];
    const synth = synthesizer(inputs);
    const largeCode = `atob(${'A'.repeat(5_000)})`;
    synth.beginTurn({ turnId: 't1', agentId: 'codex', provider: 'openai', input: 'hi' });
    synth.agentEvent(
      event({
        type: 'item_started',
        item: {
          type: 'toolCall',
          id: 'tool-1',
          name: 'cloudflare.execute',
          kind: 'mcp',
          status: 'inProgress',
          input: { server: 'cloudflare', tool: 'execute', arguments: { code: largeCode } },
        },
      }),
    );
    synth.agentEvent(
      event({
        type: 'item_completed',
        item: {
          type: 'toolCall',
          id: 'tool-1',
          name: 'cloudflare.execute',
          kind: 'mcp',
          status: 'completed',
          input: { server: 'cloudflare', tool: 'execute', arguments: { code: largeCode } },
          result: { content: 'ok', structured: { exitCode: 0 } },
        },
      }),
    );
    synth.endTurn();

    const toolUseLine = inputs.find((input) =>
      blocks(input.entry).some((block) => block.type === 'tool_use' && block.id === 'tool-1'),
    );
    const toolResultLine = inputs.find((input) =>
      blocks(input.entry).some((block) => block.type === 'tool_result' && block.tool_use_id === 'tool-1'),
    );
    expect(toolUseLine?.entry).toMatchObject({
      message: {
        content: [
          {
            type: 'tool_use',
            id: 'tool-1',
            input: { server: 'cloudflare', tool: 'execute', arguments: { code: largeCode } },
          },
        ],
      },
    });
    expect(toolResultLine?.entry).toMatchObject({
      message: { content: [{ type: 'tool_result', tool_use_id: 'tool-1', content: 'ok' }] },
      toolUseResult: { exitCode: 0 },
    });
    expect(JSON.stringify(inputs).split('A'.repeat(5_000)).length - 1).toBe(1);
  });

  it('[provider-adapters/acp-thought-history] 同一 reasoning id 的连续快照合并为一条 thinking 行', () => {
    const inputs: AppendLineInput[] = [];
    const synth = synthesizer(inputs);
    synth.beginTurn({ turnId: 't1', agentId: 'kimi', provider: 'moonshot', input: 'hi' });
    synth.agentEvent(
      event({
        type: 'item_completed',
        item: { type: 'reasoning', id: 'think-1', summary: [], content: ['first '] },
      }),
    );
    synth.agentEvent(
      event({
        type: 'item_completed',
        item: { type: 'reasoning', id: 'think-1', summary: [], content: ['first second'] },
      }),
    );
    synth.agentEvent(event({ type: 'delta', text: 'answer', itemId: 'm1' }));
    synth.agentEvent(event({ type: 'completed', text: 'answer' }));
    synth.endTurn();

    const thinkingLines = inputs.filter((input) =>
      blocks(input.entry).some((block) => block.type === 'thinking'),
    );
    expect(thinkingLines).toHaveLength(1);
    expect(thinkingLines[0]?.entry).toMatchObject({
      type: 'assistant',
      agentgoItemId: 'think-1',
      message: { content: [{ type: 'thinking', thinking: 'first second' }] },
    });
    const thinkingIndex = inputs.indexOf(thinkingLines[0] as AppendLineInput);
    const textIndex = inputs.findIndex((input) =>
      blocks(input.entry).some((block) => block.type === 'text' && block.text === 'answer'),
    );
    expect(thinkingIndex).toBeLessThan(textIndex);
  });

  it('[provider-adapters/acp-thought-history] 不同 reasoning id 分段写入并保持顺序', () => {
    const inputs: AppendLineInput[] = [];
    const synth = synthesizer(inputs);
    synth.beginTurn({ turnId: 't1', agentId: 'kimi', provider: 'moonshot', input: 'hi' });
    synth.agentEvent(
      event({
        type: 'item_completed',
        item: { type: 'reasoning', id: 'think-1', summary: [], content: ['first'] },
      }),
    );
    synth.agentEvent(
      event({
        type: 'item_completed',
        item: { type: 'reasoning', id: 'think-2', summary: [], content: ['second'] },
      }),
    );
    synth.agentEvent(event({ type: 'completed', text: '' }));
    synth.endTurn();

    const thinking = inputs
      .filter((input) => blocks(input.entry).some((block) => block.type === 'thinking'))
      .map((input) => ({
        id: (input.entry as Record<string, unknown>).agentgoItemId,
        text: blocks(input.entry)[0]?.thinking,
      }));
    expect(thinking).toEqual([
      { id: 'think-1', text: 'first' },
      { id: 'think-2', text: 'second' },
    ]);
  });

  it('[session-chat/synth-local-command] writes a command envelope and raw output', () => {
    const inputs: AppendLineInput[] = [];
    const synth = synthesizer(inputs);
    synth.beginTurn({
      turnId: 't1',
      agentId: 'codex',
      provider: 'openai',
      input: '/pwd',
      command: { name: 'pwd', args: '' },
    });
    synth.agentEvent(event({ type: 'local_command', name: 'pwd', output: '/tmp/ws' }));
    synth.agentEvent(event({ type: 'completed', text: '' }));
    synth.endTurn();

    expect(inputs[0]?.entry).toMatchObject({
      type: 'user',
      message: { role: 'user', content: '<command-name>/pwd</command-name>' },
    });
    const output = inputs.find(
      (input) => (input.entry as Record<string, unknown>).subtype === 'local_command',
    );
    expect(output?.entry).toMatchObject({
      type: 'system',
      subtype: 'local_command',
      content: '/tmp/ws',
      agentgoLocalCommandRaw: true,
    });
  });

  it('[session-chat/synth-local-command-error] carries error metadata', () => {
    const inputs: AppendLineInput[] = [];
    const synth = synthesizer(inputs);
    synth.beginTurn({
      turnId: 't1',
      agentId: 'codex',
      provider: 'openai',
      input: '/compact extra',
      command: { name: 'compact', args: 'extra' },
    });
    synth.agentEvent(
      event({
        type: 'local_command',
        name: 'compact',
        args: 'extra',
        output: 'Usage: /compact (no arguments).',
        isError: true,
        code: 'command_invalid_argument',
      }),
    );
    synth.agentEvent(event({ type: 'completed', text: '' }));
    synth.endTurn();

    const output = inputs.find(
      (input) => (input.entry as Record<string, unknown>).subtype === 'local_command',
    );
    expect(output?.entry).toMatchObject({
      agentgoLocalCommandError: true,
      agentgoLocalCommandCode: 'command_invalid_argument',
    });
  });

  it('[session-chat/synth-local-command-no-output] skips empty output and non-command turns', () => {
    const inputs: AppendLineInput[] = [];
    const synth = synthesizer(inputs);
    synth.beginTurn({
      turnId: 't1',
      agentId: 'codex',
      provider: 'openai',
      input: '/pwd',
      command: { name: 'pwd', args: '' },
    });
    synth.agentEvent(event({ type: 'local_command', name: 'pwd', output: '   ' }));
    synth.agentEvent(event({ type: 'completed', text: '' }));
    synth.endTurn();

    synth.beginTurn({ turnId: 't2', agentId: 'codex', provider: 'openai', input: 'hi' });
    synth.agentEvent(event({ type: 'local_command', name: 'pwd', output: '/tmp/ws' }));
    synth.agentEvent(event({ type: 'completed', text: '' }));
    synth.endTurn();

    expect(
      inputs.some((input) => (input.entry as Record<string, unknown>).subtype === 'local_command'),
    ).toBe(false);
  });

  it('routes sidechain deltas to a subpath and tolerates no-op events', () => {
    const inputs: AppendLineInput[] = [];
    const synth = synthesizer(inputs);
    synth.agentEvent(event({ type: 'completed', text: 'ignored' }));
    synth.endTurn();

    synth.beginTurn({ turnId: 't1', agentId: 'fake', provider: 'fake', input: 'go' });
    synth.agentEvent(event({ type: 'delta', text: 'sub', parentToolUseId: 'task-1' }));
    synth.agentEvent(event({ type: 'usage', inputTokens: 1 }));
    synth.agentEvent(event({ type: 'permission_request', requestId: 'p', kind: 'tool', detail: 'x' }));
    synth.agentEvent(event({ type: 'item_completed', item: { type: 'agentMessage', id: 'm', text: '' } }));
    synth.agentEvent(
      event({
        type: 'item_completed',
        item: { type: 'reasoning', id: 'r', summary: [], content: [], status: 'completed' },
      }),
    );
    synth.agentEvent(event({ type: 'error', message: 'boom', code: 'x' }));
    synth.endTurn();

    const sidechain = inputs.find((input) => input.subpath === 'subagents/agent-task-1');
    expect(sidechain?.entry).toMatchObject({ type: 'assistant', isSidechain: true });
    expect(sidechain?.entry).toMatchObject({ agentgoParentToolUseId: 'task-1' });
    const thinking = inputs.find((input) =>
      blocks(input.entry).some((block) => block.type === 'thinking'),
    );
    expect(thinking?.entry).toMatchObject({
      message: { content: [{ type: 'thinking', thinking: '' }] },
    });
  });

  it('continuation turns skip the user line but keep provider output', () => {
    const inputs: AppendLineInput[] = [];
    const synth = synthesizer(inputs);
    synth.beginTurn({ turnId: 't1', agentId: 'fake', provider: 'fake', input: 'plan it' });
    synth.agentEvent(event({ type: 'delta', text: 'drafting', itemId: 'm1' }));
    synth.agentEvent(event({ type: 'completed', text: 'drafting' }));
    synth.endTurn('t1');

    synth.beginTurn({
      turnId: 't2',
      agentId: 'fake',
      provider: 'fake',
      input: 'Implement the plan.',
      emitUserLine: false,
    });
    synth.agentEvent(event({ type: 'delta', text: 'implemented', itemId: 'm2' }));
    synth.agentEvent(event({ type: 'completed', text: 'implemented' }));
    synth.endTurn('t2');

    const userLines = inputs.filter((input) => input.entry.type === 'user');
    expect(userLines).toHaveLength(1);
    const assistant = inputs.filter((input) => input.entry.type === 'assistant');
    expect(assistant.some((input) => JSON.stringify(input.entry).includes('implemented'))).toBe(
      true,
    );
  });

  it('late endTurn from a superseded turn keeps the newer turn active', () => {
    const inputs: AppendLineInput[] = [];
    const synth = synthesizer(inputs);
    synth.beginTurn({ turnId: 't1', agentId: 'fake', provider: 'fake', input: 'one' });
    synth.beginTurn({
      turnId: 't2',
      agentId: 'fake',
      provider: 'fake',
      input: 'Continue the current task with the new settings.',
      emitUserLine: false,
    });
    synth.endTurn('t1');
    synth.agentEvent(event({ type: 'completed', text: 'done' }));

    expect(inputs.filter((input) => input.entry.type === 'assistant')).toHaveLength(1);
  });
});

describe('DaemonLineSynthesizer compaction marker', () => {
  function markers(inputs: AppendLineInput[]): Array<Record<string, unknown>> {
    return inputs
      .map((input) => input.entry as Record<string, unknown>)
      .filter((entry) => entry.subtype === 'context_compaction');
  }

  it('writes a context_compaction marker carrying the reported summary', () => {
    const inputs: AppendLineInput[] = [];
    const synth = synthesizer(inputs);
    synth.beginTurn({ turnId: 't1', agentId: 'codex', provider: 'openai', input: 'hi' });
    synth.agentEvent(event({ type: 'context_compaction', summary: 'Summary from CLI.' }));
    synth.agentEvent(event({ type: 'completed', text: '' }));
    synth.endTurn();

    expect(markers(inputs)).toHaveLength(1);
    expect(markers(inputs)[0]).toMatchObject({
      type: 'system',
      subtype: 'context_compaction',
      summary: 'Summary from CLI.',
    });
  });

  it('writes the marker without a summary when none was reported', () => {
    const inputs: AppendLineInput[] = [];
    const synth = synthesizer(inputs);
    synth.beginTurn({ turnId: 't1', agentId: 'qwen', provider: 'qwen', input: 'hi' });
    synth.agentEvent(event({ type: 'context_compaction' }));
    synth.agentEvent(event({ type: 'completed', text: '' }));
    synth.endTurn();

    const written = markers(inputs);
    expect(written).toHaveLength(1);
    expect(written[0]).not.toHaveProperty('summary');
  });

  it('keeps stream order: earlier text is flushed before the marker, later text follows it', () => {
    const inputs: AppendLineInput[] = [];
    const synth = synthesizer(inputs);
    synth.beginTurn({ turnId: 't1', agentId: 'opencode', provider: 'openai', input: 'hi' });
    synth.agentEvent(event({ type: 'delta', text: 'before compaction' }));
    synth.agentEvent(event({ type: 'context_compaction', summary: 'Auto summary.' }));
    synth.agentEvent(event({ type: 'delta', text: 'after compaction' }));
    synth.agentEvent(event({ type: 'completed', text: '' }));
    synth.endTurn();

    const entries = inputs.map((input) => input.entry as Record<string, unknown>);
    const markerIndex = entries.findIndex((entry) => entry.subtype === 'context_compaction');
    const beforeIndex = entries.findIndex((entry) =>
      JSON.stringify(entry).includes('before compaction'),
    );
    const afterIndex = entries.findIndex((entry) =>
      JSON.stringify(entry).includes('after compaction'),
    );
    expect(markerIndex).toBeGreaterThan(beforeIndex);
    expect(afterIndex).toBeGreaterThan(markerIndex);
    expect(entries[markerIndex]).toMatchObject({ summary: 'Auto summary.' });
  });

  it('does not write a marker for local_command events or failed turns', () => {
    const inputs: AppendLineInput[] = [];
    const synth = synthesizer(inputs);
    synth.beginTurn({
      turnId: 't1',
      agentId: 'codex',
      provider: 'openai',
      input: '/pwd',
      command: { name: 'pwd', args: '' },
    });
    synth.agentEvent(
      event({
        type: 'local_command',
        name: 'pwd',
        output: '/tmp/ws',
      }),
    );
    synth.agentEvent(
      event({
        type: 'local_command',
        name: 'compact',
        output: 'Usage: /compact (no arguments).',
        isError: true,
        code: 'command_invalid_argument',
      }),
    );
    synth.endTurn();
    expect(markers(inputs)).toHaveLength(0);
  });

  it('writes the marker for non-compact command names when the adapter reports compaction', () => {
    const inputs: AppendLineInput[] = [];
    const synth = synthesizer(inputs);
    synth.beginTurn({
      turnId: 't1',
      agentId: 'qwen',
      provider: 'qwen',
      input: '/compress',
      command: { name: 'compress', args: '' },
    });
    synth.agentEvent(
      event({
        type: 'local_command',
        name: 'compress',
        output: 'Context compressed.',
      }),
    );
    synth.agentEvent(event({ type: 'context_compaction', summary: 'Qwen summary.' }));
    synth.agentEvent(event({ type: 'completed', text: '' }));
    synth.endTurn();

    expect(markers(inputs)).toHaveLength(1);
    expect(markers(inputs)[0]).toMatchObject({ summary: 'Qwen summary.' });
  });
});
