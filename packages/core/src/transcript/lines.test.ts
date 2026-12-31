import { describe, expect, it } from 'vitest';
import type { ToolCallItem, TranscriptRow } from './index.js';
import {
  contentBlocks,
  isSyntheticNoResponseLine,
  textFromContent,
  toolKind,
  TranscriptBuilder,
} from './index.js';

function daemon(type: string, payload: unknown, seq: number, turnId?: string): TranscriptRow {
  return {
    type,
    payload,
    seq,
    rowKind: 'daemon',
    createdAt: 1_000 + seq,
    ...(turnId === undefined ? {} : { turnId }),
  };
}

function line(
  value: Record<string, unknown> & { type: string },
  seq: number,
  options: { turnId?: string; subpath?: string; isSidechain?: boolean; provider?: string } = {},
): TranscriptRow {
  return {
    type: value.type,
    payload: value,
    seq,
    rowKind: 'line',
    provider: options.provider ?? 'anthropic',
    createdAt: 1_000 + seq,
    ...(value.uuid === undefined ? {} : { uuid: value.uuid as string }),
    ...(typeof value.parentUuid === 'string' ? { parentUuid: value.parentUuid } : {}),
    ...(options.turnId === undefined ? {} : { turnId: options.turnId }),
    ...(options.subpath === undefined ? {} : { subpath: options.subpath }),
    ...(options.isSidechain === true ? { isSidechain: true } : {}),
  };
}

function startedTurn(turnId: string, clientTurnId: string, seq: number, handoff = false): TranscriptRow {
  return daemon(
    'turn.started',
    { turnId, clientTurnId, agentId: 'claude', provider: 'anthropic', ...(handoff ? { handoff: true } : {}) },
    seq,
    turnId,
  );
}

const userLine = (uuid: string, text: string) => ({
  type: 'user',
  uuid,
  timestamp: '2026-11-19T00:00:00.000Z',
  message: { role: 'user', content: text },
});

const assistantLine = (uuid: string, content: unknown[]) => ({
  type: 'assistant',
  uuid,
  timestamp: '2026-11-19T00:00:01.000Z',
  message: { role: 'assistant', content },
});

const toolResultLine = (uuid: string, toolUseId: string, content: unknown, extra: Record<string, unknown> = {}) => ({
  type: 'user',
  uuid,
  message: {
    role: 'user',
    content: [{ type: 'tool_result', tool_use_id: toolUseId, content }],
  },
  ...extra,
});

describe('[events/line-transcript-parse] 行解析与合并', () => {
  it('builds user, reasoning and tool items from line rows in order', () => {
    const builder = new TranscriptBuilder({ idPrefix: 'test' });
    builder.applyDurable(startedTurn('turn-1', 'c-1', 1));
    builder.applyDurable(line(userLine('u-1', 'hello'), 2, { turnId: 'turn-1' }));
    builder.applyDurable(
      line(
        assistantLine('a-1', [
          { type: 'thinking', thinking: 'think', signature: 'sig' },
          { type: 'tool_use', id: 'tool-1', name: 'Read', input: { path: '/tmp/a' } },
        ]),
        3,
        { turnId: 'turn-1' },
      ),
    );
    builder.applyDurable(
      line(toolResultLine('r-1', 'tool-1', 'file body', { toolUseResult: { type: 'file' } }), 4, {
        turnId: 'turn-1',
      }),
    );
    builder.applyDurable(daemon('turn.completed', { turnId: 'turn-1' }, 5, 'turn-1'));

    const items = builder.durable();
    expect(items.map((item) => item.type)).toEqual(['user', 'reasoning', 'toolCall']);
    expect(items[0]).toMatchObject({ type: 'user', text: 'hello', turnId: 'turn-1' });
    expect(items[1]).toMatchObject({
      type: 'reasoning',
      text: 'think',
      signature: 'sig',
      turnId: 'turn-1',
      provider: 'anthropic',
    });
    expect(items[2]).toMatchObject({ type: 'toolCall', id: 'tool-1', status: 'completed' });
    expect((items[2] as ToolCallItem).result).toEqual({
      content: 'file body',
      structured: { type: 'file' },
    });
    expect(builder.lastSeq).toBe(5);
  });

  it('[provider-adapters/acp-thought-history] 同一 agentgoItemId 的 thinking 行回放为单一 reasoning item', () => {
    const builder = new TranscriptBuilder({ idPrefix: 'test' });
    builder.applyDurable(startedTurn('turn-1', 'c-1', 1));
    builder.applyDurable(
      line(
        {
          ...assistantLine('a-1', [{ type: 'thinking', thinking: 'first ' }]),
          agentgoItemId: 'think-1',
          agentgoSynthetic: true,
        },
        2,
        { turnId: 'turn-1' },
      ),
    );
    builder.applyDurable(
      line(
        {
          ...assistantLine('a-2', [{ type: 'thinking', thinking: 'first second' }]),
          agentgoItemId: 'think-1',
          agentgoSynthetic: true,
        },
        3,
        { turnId: 'turn-1' },
      ),
    );

    const reasoning = builder.durable().filter((item) => item.type === 'reasoning');
    expect(reasoning).toHaveLength(1);
    expect(reasoning[0]).toMatchObject({
      type: 'reasoning',
      id: 'think-1',
      text: 'first second',
    });
  });

  it('dedupes an optimistic user message against the first user line', () => {
    const builder = new TranscriptBuilder({ idPrefix: 'test' });
    builder.addOptimisticUser('c-1', 'hello');
    builder.applyDurable(startedTurn('turn-1', 'c-1', 1));
    builder.applyDurable(line(userLine('u-1', 'hello'), 2, { turnId: 'turn-1' }));
    const users = builder.durable().filter((item) => item.type === 'user');
    expect(users).toHaveLength(1);
    expect(users[0]).toMatchObject({
      id: 'u-1',
      text: 'hello',
      turnId: 'turn-1',
      optimistic: false,
    });
  });

  it('strips the handoff wrapper from a user line', () => {
    const builder = new TranscriptBuilder({ idPrefix: 'test' });
    builder.applyDurable(startedTurn('turn-1', 'c-1', 1, true));
    builder.applyDurable(
      line(
        userLine(
          'u-1',
          '[Conversation transcript]\n...\n[End of prior transcript. The new user message follows.]\n\nreal input',
        ),
        2,
        { turnId: 'turn-1' },
      ),
    );
    expect(builder.durable()[0]).toMatchObject({ type: 'user', text: 'real input' });
  });

  it('prefers a real user line over the fallback line', () => {
    const builder = new TranscriptBuilder({ idPrefix: 'test' });
    builder.applyDurable(startedTurn('turn-1', 'c-1', 1));
    builder.applyDurable(
      line({ ...userLine('fallback-1', 'hello'), agentgoFallback: true }, 2, { turnId: 'turn-1' }),
    );
    builder.applyDurable(line(userLine('u-1', 'hello'), 3, { turnId: 'turn-1' }));
    const users = builder.durable().filter((item) => item.type === 'user');
    expect(users).toHaveLength(1);
    expect(users[0]).toMatchObject({ text: 'hello' });
  });

  it('creates a standalone tool item when the result has no tool_use line', () => {
    const builder = new TranscriptBuilder({ idPrefix: 'test' });
    builder.applyDurable(line(toolResultLine('r-1', 'tool-9', 'orphan'), 1, { turnId: 'turn-1' }));
    expect(builder.durable()[0]).toMatchObject({
      type: 'toolCall',
      id: 'tool-9',
      status: 'completed',
    });
  });

  it('ignores compact summaries and non-boundary system lines', () => {
    const builder = new TranscriptBuilder({ idPrefix: 'test' });
    builder.applyDurable(
      line(
        {
          type: 'user',
          uuid: 'summary-1',
          isCompactSummary: true,
          message: { role: 'user', content: 'summary' },
        },
        1,
        { turnId: 'turn-1' },
      ),
    );
    builder.applyDurable(
      line({ type: 'system', uuid: 's-1', subtype: 'turn_duration', duration: 1 }, 2),
    );
    builder.applyDurable(
      line({ type: 'system', uuid: 's-2', subtype: 'context_compaction' }, 4),
    );
    builder.applyDurable(
      line({ type: 'attachment', uuid: 'att-1', attachment: { type: 'hook_success' } }, 3),
    );
    expect(builder.durable()).toHaveLength(0);
  });

  it('keeps compact boundaries as raw items', () => {
    const builder = new TranscriptBuilder({ idPrefix: 'test' });
    builder.applyDurable(
      line({ type: 'system', uuid: 's-1', subtype: 'compact_boundary' }, 1),
    );
    expect(builder.durable()[0]).toMatchObject({
      type: 'raw',
      itemType: 'compact_boundary',
    });
  });
});

describe('[events/subagent-transcript] subagent 行按 subpath 存储', () => {
  it('keeps sidechain items out of the main chain and links them to the Task tool call', () => {
    const builder = new TranscriptBuilder({ idPrefix: 'test' });
    builder.applyDurable(startedTurn('turn-1', 'c-1', 1));
    builder.applyDurable(
      line(
        assistantLine('a-1', [{ type: 'tool_use', id: 'tool-task', name: 'Task', input: {} }]),
        2,
        { turnId: 'turn-1' },
      ),
    );
    builder.applyDurable(
      line(
        toolResultLine('r-1', 'tool-task', 'done', {
          toolUseResult: { agentId: 'agent-sub' },
        }),
        3,
        { turnId: 'turn-1' },
      ),
    );
    builder.applyDurable(
      line(
        {
          type: 'assistant',
          uuid: 'sub-a-1',
          agentId: 'agent-sub',
          isSidechain: true,
          message: { role: 'assistant', content: [{ type: 'text', text: 'sub output' }] },
        },
        4,
        { turnId: 'turn-1', subpath: 'subagents/agent-sub', isSidechain: true },
      ),
    );
    const items = builder.durable();
    expect(items.map((item) => item.type)).toEqual(['toolCall']);
    const task = items[0] as ToolCallItem;
    expect(task.subagentItems?.map((item) => item.type)).toEqual(['agentMessage']);
    expect(task.subagentItems?.[0]).toMatchObject({ text: 'sub output' });
  });
});

describe('line helpers', () => {
  it('categorizes tools and extracts content', () => {
    expect(toolKind('mcp__demo', 'tool_use')).toBe('mcp');
    expect(toolKind(undefined, 'web_search_tool_result')).toBe('webSearch');
    expect(toolKind('Bash')).toBe('command');
    expect(toolKind('Edit')).toBe('fileChange');
    expect(toolKind('Read')).toBe('other');
    expect(contentBlocks({ type: 'user' })).toEqual([]);
    expect(contentBlocks({ type: 'user', message: { content: 'hi' } })).toEqual([
      { type: 'text', text: 'hi' },
    ]);
    expect(textFromContent('hi')).toBe('hi');
    expect(
      textFromContent([
        { type: 'text', text: 'a' },
        { type: 'tool_use', id: 't' },
        { type: 'text', text: 'b' },
      ]),
    ).toBe('ab');
    expect(textFromContent(42)).toBe('');
  });
});

describe('TranscriptBuilder defensive branches', () => {
  it('ignores malformed daemon rows', () => {
    const builder = new TranscriptBuilder({ idPrefix: 'test' });
    builder.applyDurable({ type: 'turn.started', payload: {}, seq: 1, rowKind: 'daemon' });
    builder.applyDurable({ type: 'turn.completed', payload: {}, seq: 2, rowKind: 'daemon' });
    builder.applyDurable({ type: 'turn.failed', payload: {}, seq: 3, rowKind: 'daemon' });
    builder.applyDurable({ type: 'session.agent.changed', payload: {}, seq: 4, rowKind: 'daemon' });
    builder.applyDurable({ type: 'turn.started', payload: {}, seq: 5 });
    expect(builder.durable()).toEqual([]);
  });

  it('handles assistant block variants, duplicate ids and orphan results', () => {
    const builder = new TranscriptBuilder({ idPrefix: 'test' });
    builder.applyDurable(line(userLine('u-1', 'first'), 1, { turnId: 't' }));
    builder.applyDurable(line(userLine('u-2', 'second'), 2, { turnId: 't' }));
    builder.applyDurable(
      line(
        {
          type: 'assistant',
          uuid: 'a-1',
          message: {
            content: [
              { type: 'text', text: '' },
              { type: 'tool_result', tool_use_id: 'orphan', content: 'r' },
              { type: 'agentgo_raw', itemType: 'custom', item: { v: 1 } },
              { type: 'weird_block', value: 2 },
            ],
          },
        },
        3,
        { turnId: 't' },
      ),
    );
    builder.applyDurable(
      line(
        { type: 'assistant', message: { content: [{ type: 'text', text: 'no-uuid' }] } },
        4,
        { turnId: 't' },
      ),
    );
    builder.applyDurable(
      line(
        { type: 'assistant', uuid: 'a-2', message: { content: [{ type: 'text', text: 'one' }] } },
        5,
        { turnId: 't' },
      ),
    );
    builder.applyDurable(
      line(
        { type: 'assistant', uuid: 'a-2', message: { content: [{ type: 'text', text: 'two' }] } },
        6,
        { turnId: 't' },
      ),
    );
    const items = builder.durable();
    const users = items.filter((item) => item.type === 'user');
    expect(users).toHaveLength(1);
    expect(items.find((item) => item.type === 'toolCall')).toMatchObject({ id: 'orphan' });
    expect(items.filter((item) => item.type === 'raw')).toHaveLength(2);
    const messages = items.filter((item) => item.type === 'agentMessage');
    expect(messages.map((item) => item.text)).toContain('two');
    expect(messages.map((item) => item.text)).not.toContain('one');
  });

  it('attaches sidechain lines by parent tool use id', () => {
    const builder = new TranscriptBuilder({ idPrefix: 'test' });
    builder.applyDurable(
      line(
        assistantLine('a-1', [{ type: 'tool_use', id: 'task-1', name: 'Task', input: {} }]),
        1,
        { turnId: 't' },
      ),
    );
    builder.applyDurable(
      line(
        {
          type: 'assistant',
          uuid: 'sub-1',
          agentgoParentToolUseId: 'task-1',
          message: { content: [{ type: 'text', text: 'nested' }] },
        },
        2,
        { turnId: 't', subpath: 'subagents/agent-task-1', isSidechain: true },
      ),
    );
    builder.applyDurable(
      line(
        {
          type: 'assistant',
          uuid: 'sub-2',
          message: { content: [{ type: 'text', text: 'orphan sidechain' }] },
        },
        3,
        { turnId: 't', subpath: 'subagents/agent-unknown', isSidechain: true },
      ),
    );
    const task = builder.durable().find((item) => item.type === 'toolCall') as ToolCallItem;
    expect(task.subagentItems?.map((item) => item.type)).toEqual(['agentMessage']);
  });
});

describe('[events/synthetic-no-response-hidden] CLI 合成占位行判定', () => {
  const marker = (overrides: Record<string, unknown> = {}) => ({
    type: 'assistant',
    message: {
      model: '<synthetic>',
      role: 'assistant',
      content: [{ type: 'text', text: 'No response requested.' }],
    },
    ...overrides,
  });

  it('识别精确的合成 no-response 行', () => {
    expect(isSyntheticNoResponseLine(marker())).toBe(true);
    expect(
      isSyntheticNoResponseLine({
        type: 'assistant',
        message: { model: '<synthetic>', content: 'No response requested.' },
      }),
    ).toBe(true);
  });

  it('不误伤真实模型文本、API error 与非标记形状', () => {
    expect(
      isSyntheticNoResponseLine({
        type: 'assistant',
        message: {
          model: 'deepseek-flash',
          content: [{ type: 'text', text: 'No response requested.' }],
        },
      }),
    ).toBe(false);
    expect(isSyntheticNoResponseLine(marker({ isApiErrorMessage: true }))).toBe(false);
    expect(
      isSyntheticNoResponseLine({
        type: 'assistant',
        message: {
          model: '<synthetic>',
          content: [
            { type: 'text', text: 'No response requested.' },
            { type: 'text', text: 'more' },
          ],
        },
      }),
    ).toBe(false);
    expect(isSyntheticNoResponseLine({ type: 'user', message: {} })).toBe(false);
  });
});
