import { describe, expect, it } from 'vitest';
import type { ReasoningItem, ToolCallItem, TranscriptRow } from './index.js';
import {
  TranscriptBuilder,
  buildCompactedTranscript,
  buildDurableTranscript,
  renderTranscriptText,
} from './index.js';

function durable(type: string, payload: unknown, seq: number, turnId?: string): TranscriptRow {
  return {
    type,
    payload,
    seq,
    rowKind: 'daemon',
    createdAt: 1_000 + seq,
    ...(turnId === undefined ? {} : { turnId }),
  };
}

function userLine(uuid: string, text: string): TranscriptRow {
  return {
    type: 'user',
    payload: { type: 'user', uuid, message: { role: 'user', content: text } },
    seq: 0,
    rowKind: 'line',
    provider: 'anthropic',
  };
}

const reason: ReasoningItem = {
  type: 'reasoning',
  id: 'r-1',
  provider: 'anthropic',
  status: 'completed',
  summary: ['summary text'],
  content: ['reasoning text'],
  signature: 'sig-raw',
  encrypted: 'enc-raw',
};

const tool: ToolCallItem = {
  type: 'toolCall',
  id: 't-1',
  name: 'Read',
  kind: 'other',
  provider: 'anthropic',
  status: 'completed',
  input: { path: '/tmp/a' },
  result: 'file body',
  raw: { type: 'tool_use', id: 't-1' },
};

describe('TranscriptBuilder daemon rows', () => {
  it('adds agent switch and turn status items from daemon rows', () => {
    const builder = new TranscriptBuilder({ idPrefix: 'test' });
    builder.applyDurable(
      durable('session.agent.changed', { agentId: 'codex', previousAgentId: 'claude' }, 1),
    );
    builder.applyDurable(durable('turn.started', { turnId: 'turn-1', clientTurnId: 'c-1' }, 2, 'turn-1'));
    builder.applyDurable(
      durable('turn.failed', { turnId: 'turn-1', code: 'x', message: 'boom' }, 3, 'turn-1'),
    );
    const items = builder.durable();
    expect(items[0]).toMatchObject({ type: 'agentSwitch', agentId: 'codex' });
    expect(items.at(-1)).toMatchObject({ type: 'turnStatus', status: 'failed', message: 'boom' });
  });

  it('is idempotent by durable seq and tolerates malformed payloads', () => {
    const builder = new TranscriptBuilder({ idPrefix: 'test' });
    builder.applyDurable(durable('turn.started', { turnId: 'turn-1', clientTurnId: 'c-1' }, 1, 'turn-1'));
    builder.applyDurable(durable('turn.started', { turnId: 'turn-1', clientTurnId: 'c-1' }, 1, 'turn-1'));
    builder.applyDurable({ ...userLine('u-1', 'hi'), seq: 2, turnId: 'turn-1' });
    builder.applyDurable(durable('turn.completed', 'not-an-object', 3, 'turn-1'));
    expect(builder.durable().filter((item) => item.type === 'user')).toHaveLength(1);
    expect(builder.lastSeq).toBe(3);
  });

  it('builds durable transcript from daemon and line rows', () => {
    const items = buildDurableTranscript([
      durable('turn.started', { turnId: 'turn-1', clientTurnId: 'c-1' }, 1, 'turn-1'),
      { ...userLine('u-1', 'hi'), seq: 2, turnId: 'turn-1' },
      {
        type: 'assistant',
        rowKind: 'line',
        seq: 3,
        turnId: 'turn-1',
        provider: 'anthropic',
        payload: {
          type: 'assistant',
          uuid: 'a-1',
          message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }] },
        },
      },
      durable('turn.completed', { turnId: 'turn-1' }, 4, 'turn-1'),
    ]);
    expect(items.map((item) => item.type)).toEqual(['user', 'agentMessage']);
  });
});

describe('[events/user-item-attachments-merged] 附件元数据合并', () => {
  const attachment = {
    id: 'attachment-1',
    name: 'screenshot.png',
    mimeType: 'image/png',
    size: 123,
    sha256: 'a'.repeat(64),
  };

  it('把 turn.started 的附件元数据合并到用户消息', () => {
    const builder = new TranscriptBuilder({ idPrefix: 'test' });
    builder.applyDurable(
      durable(
        'turn.started',
        { turnId: 'turn-1', clientTurnId: 'c-1', attachments: [attachment] },
        1,
        'turn-1',
      ),
    );
    builder.applyDurable({ ...userLine('u-1', ''), seq: 2, turnId: 'turn-1' });

    const item = builder.durable().find((entry) => entry.type === 'user');
    expect(item).toMatchObject({
      type: 'user',
      text: '',
      attachments: [attachment],
    });
  });

  it('乐观用户消息被 durable 附件元数据替换', () => {
    const builder = new TranscriptBuilder({ idPrefix: 'test' });
    builder.addOptimisticUser('c-1', '', 'optimistic-user', [
      { ...attachment, id: 'local-attachment' },
    ]);
    builder.applyDurable(
      durable(
        'turn.started',
        { turnId: 'turn-1', clientTurnId: 'c-1', attachments: [attachment] },
        1,
        'turn-1',
      ),
    );
    builder.applyDurable({ ...userLine('u-1', ''), seq: 2, turnId: 'turn-1' });

    const item = builder.durable().find((entry) => entry.type === 'user');
    expect(item?.id).toBe('u-1');
    expect(item?.attachments).toEqual([attachment]);
    expect(item?.text).toBe('');
  });

  it('[events/attachment-metadata-not-body] 文本仍来自用户原始输入', () => {
    const builder = new TranscriptBuilder({ idPrefix: 'test' });
    builder.applyDurable(
      durable(
        'turn.started',
        { turnId: 'turn-1', clientTurnId: 'c-1', attachments: [attachment] },
        1,
        'turn-1',
      ),
    );
    builder.applyDurable({ ...userLine('u-1', 'look at this'), seq: 2, turnId: 'turn-1' });

    const item = builder.durable().find((entry) => entry.type === 'user');
    expect(item).toMatchObject({
      text: 'look at this',
      attachments: [attachment],
    });
  });
});

describe('renderTranscriptText', () => {
  const items = [
    { type: 'user', id: 'u', text: 'hello' },
    { type: 'agentMessage', id: 'a', text: 'answer', provider: 'anthropic' },
    reason,
    tool,
  ] as const;

  it('keeps opaque reasoning for the same provider', () => {
    const text = renderTranscriptText([...items], 'anthropic');
    expect(text).toContain('User: hello');
    expect(text).toContain('Assistant: answer');
    expect(text).toContain('sig-raw');
    expect(text).toContain('enc-raw');
    expect(text).toContain('file body');
    expect(text).toContain('[End of prior transcript. The new user message follows.]');
  });

  it('strips opaque reasoning and raw items across providers', () => {
    const text = renderTranscriptText(
      [
        ...items,
        { type: 'raw', id: 'raw-1', provider: 'anthropic', item: { secret: 'opaque' } },
      ],
      'openai',
    );
    expect(text).toContain('summary text');
    expect(text).toContain('reasoning text');
    expect(text).not.toContain('sig-raw');
    expect(text).not.toContain('enc-raw');
    expect(text).not.toContain('opaque');
    expect(text).toContain('file body');
    expect(text).toContain('[raw anthropic item omitted across providers]');
  });

  it('fails closed when the provider is unknown', () => {
    const text = renderTranscriptText([reason], undefined);
    expect(text).toContain('summary text');
    expect(text).not.toContain('sig-raw');
  });

  it('does not truncate large tool output', () => {
    const large = 'x'.repeat(200_000);
    const text = renderTranscriptText(
      [{ type: 'toolCall', id: 't', name: 'Bash', kind: 'command', result: large }],
      'anthropic',
    );
    expect(text).toContain(large);
  });
});

function lineRow(
  type: string,
  payload: unknown,
  seq: number,
  turnId: string,
): TranscriptRow {
  return { type, payload, seq, rowKind: 'line', turnId, provider: 'anthropic' };
}

describe('[session-chat/local-command-projection] 本地命令投影', () => {
  const caveat = (): TranscriptRow =>
    lineRow(
      'user',
      {
        type: 'user',
        uuid: 'u-caveat',
        message: {
          role: 'user',
          content:
            '<local-command-caveat>The command below was run directly in Claude Code.</local-command-caveat>',
        },
      },
      1,
      'turn-local',
    );
  const command = (name: string, args = ''): TranscriptRow =>
    lineRow(
      'user',
      {
        type: 'user',
        uuid: `u-${name}`,
        message: {
          role: 'user',
          content: `<command-name>/${name}</command-name>\n            <command-message>${name}</command-message>\n            <command-args>${args}</command-args>`,
        },
      },
      2,
      'turn-local',
    );
  const stdout = (text: string): TranscriptRow =>
    lineRow(
      'system',
      { type: 'system', subtype: 'local_command', content: `<local-command-stdout>${text}</local-command-stdout>` },
      3,
      'turn-local',
    );
  const rawStdout = (
    content: string,
    options: { isError?: boolean; code?: string } = {},
  ): TranscriptRow =>
    lineRow(
      'system',
      {
        type: 'system',
        subtype: 'local_command',
        content,
        agentgoLocalCommandRaw: true,
        ...(options.isError === true ? { agentgoLocalCommandError: true } : {}),
        ...(options.code === undefined ? {} : { agentgoLocalCommandCode: options.code }),
      },
      3,
      'turn-local',
    );

  it('merges caveat, command and stdout into one clean user item', () => {
    const items = buildDurableTranscript([
      caveat(),
      command('compact', 'focus on tests'),
      stdout('\u001b[2mCompacted\u001b[22m (ctrl+o)'),
    ]);
    const users = items.filter((item) => item.type === 'user');
    expect(users).toHaveLength(1);
    expect(users[0]).toMatchObject({
      text: '/compact focus on tests',
      localCommand: {
        name: 'compact',
        args: 'focus on tests',
        output: 'Compacted (ctrl+o)',
      },
    });
    const serialized = JSON.stringify(items);
    expect(serialized).not.toContain('<command-name>');
    expect(serialized).not.toContain('<local-command');
  });

  it('hides empty stdout and keeps ordinary user text intact', () => {
    const items = buildDurableTranscript([
      caveat(),
      command('clear'),
      stdout(''),
      lineRow(
        'user',
        { type: 'user', uuid: 'u-plain', message: { role: 'user', content: 'hello' } },
        4,
        'turn-local',
      ),
    ]);
    const users = items.filter((item) => item.type === 'user');
    expect(users).toHaveLength(2);
    expect(users[0]).toMatchObject({ text: '/clear', localCommand: { name: 'clear' } });
    expect((users[0] as { localCommand?: { output?: string } }).localCommand?.output).toBeUndefined();
    expect(users[1]).toMatchObject({ text: 'hello' });
  });

  it('renders handoff text without raw envelopes', () => {
    const items = buildDurableTranscript([caveat(), command('compact'), stdout('Compacted')]);
    const text = renderTranscriptText(items, 'openai');
    expect(text).toContain('User: /compact');
    expect(text).toContain('Local command output:');
    expect(text).toContain('Compacted');
    expect(text).not.toContain('<command-name>');
    expect(text).not.toContain('<local-command');
  });

  it('keeps raw local command output containing envelope-like text', () => {
    const items = buildDurableTranscript([
      command('review', '--base main'),
      rawStdout('<local-command-stdout>keep</local-command-stdout>'),
    ]);
    expect(items.filter((item) => item.type === 'user')[0]).toMatchObject({
      localCommand: {
        name: 'review',
        args: '--base main',
        output: '<local-command-stdout>keep</local-command-stdout>',
      },
    });
  });

  it('projects local command error metadata', () => {
    const items = buildDurableTranscript([
      command('compact', 'extra'),
      rawStdout('Usage: /compact (no arguments).', {
        isError: true,
        code: 'command_invalid_argument',
      }),
    ]);
    expect(items.filter((item) => item.type === 'user')[0]).toMatchObject({
      localCommand: {
        name: 'compact',
        args: 'extra',
        output: 'Usage: /compact (no arguments).',
        isError: true,
        code: 'command_invalid_argument',
      },
    });
  });

  it('ignores empty raw local command output', () => {
    const items = buildDurableTranscript([command('pwd'), rawStdout('')]);
    const commandItem = items.filter((item) => item.type === 'user')[0] as {
      localCommand?: { output?: string };
    };
    expect(commandItem.localCommand?.output).toBeUndefined();
  });
});

describe('[events/steered-user-row] 运行中追加用户行投影', () => {
  const assistantLine = (
    uuid: string,
    itemId: string,
    text: string,
    seq: number,
  ): TranscriptRow =>
    lineRow(
      'assistant',
      {
        type: 'assistant',
        uuid,
        agentgoItemId: itemId,
        message: { role: 'assistant', content: [{ type: 'text', text }] },
      },
      seq,
      'turn-steer',
    );

  it('投影为独立用户消息并保持注入前后顺序', () => {
    const builder = new TranscriptBuilder({ idPrefix: 'test' });
    builder.applyDurable(
      durable('turn.started', { turnId: 'turn-steer', clientTurnId: 'c-1' }, 1, 'turn-steer'),
    );
    builder.applyDurable(
      lineRow(
        'user',
        {
          type: 'user',
          uuid: 'u-initial',
          message: { role: 'user', content: 'start' },
        },
        2,
        'turn-steer',
      ),
    );
    builder.applyDurable(assistantLine('a-line-1', 'a-1', 'first', 3));
    builder.applyDurable(
      lineRow(
        'user',
        {
          type: 'user',
          uuid: 'agentgo-steered-msg-1',
          agentgoSynthetic: true,
          agentgoProvider: 'anthropic',
          agentgoClientMessageId: 'msg-1',
          message: { role: 'user', content: 'stop' },
        },
        4,
        'turn-steer',
      ),
    );
    builder.applyDurable(assistantLine('a-line-2', 'a-2', 'second', 5));

    const items = builder.durable();
    const users = items.filter((item) => item.type === 'user');
    expect(users.map((item) => item.text)).toEqual(['start', 'stop']);
    expect(users[1]).toMatchObject({
      id: 'agentgo-steered-msg-1',
      turnId: 'turn-steer',
      optimistic: false,
      steered: true,
      status: 'completed',
    });
    expect(
      items.map((item) =>
        item.type === 'user'
          ? `user:${item.text}`
          : item.type === 'agentMessage'
            ? `agent:${item.text}`
            : item.type,
      ),
    ).toEqual(['user:start', 'agent:first', 'user:stop', 'agent:second']);
  });

  it('同一 turn 的重复 native 用户行不产生第二条', () => {
    const builder = new TranscriptBuilder({ idPrefix: 'test' });
    builder.applyDurable(
      durable('turn.started', { turnId: 'turn-steer', clientTurnId: 'c-1' }, 1, 'turn-steer'),
    );
    builder.applyDurable(
      lineRow(
        'user',
        {
          type: 'user',
          uuid: 'u-initial',
          message: { role: 'user', content: 'start' },
        },
        2,
        'turn-steer',
      ),
    );
    builder.applyDurable(
      lineRow(
        'user',
        {
          type: 'user',
          uuid: 'u-native-duplicate',
          message: { role: 'user', content: 'start' },
        },
        3,
        'turn-steer',
      ),
    );
    const items = builder.durable();
    expect(items.filter((item) => item.type === 'user')).toHaveLength(1);
  });

  it('[events/synthetic-no-response-legacy] 历史合成 no-response 行不投影', () => {
    const builder = new TranscriptBuilder({ idPrefix: 'test' });
    builder.applyDurable(
      durable('turn.started', { turnId: 'turn-steer', clientTurnId: 'c-1' }, 1, 'turn-steer'),
    );
    builder.applyDurable(assistantLine('a-line-1', 'a-1', 'first', 2));
    builder.applyDurable(
      lineRow(
        'assistant',
        {
          type: 'assistant',
          uuid: 'a-synthetic',
          message: {
            model: '<synthetic>',
            role: 'assistant',
            content: [{ type: 'text', text: 'No response requested.' }],
          },
        },
        3,
        'turn-steer',
      ),
    );
    builder.applyDurable(assistantLine('a-line-2', 'a-2', 'second', 4));

    const items = builder.durable();
    expect(
      items
        .filter((item) => item.type === 'agentMessage')
        .map((item) => (item as { text: string }).text),
    ).toEqual(['first', 'second']);
    expect(JSON.stringify(items)).not.toContain('No response requested.');
  });

  it('[events/synthetic-api-error-kept] API error 合成行保留', () => {
    const builder = new TranscriptBuilder({ idPrefix: 'test' });
    builder.applyDurable(
      durable('turn.started', { turnId: 'turn-steer', clientTurnId: 'c-1' }, 1, 'turn-steer'),
    );
    builder.applyDurable(
      lineRow(
        'assistant',
        {
          type: 'assistant',
          uuid: 'a-error',
          isApiErrorMessage: true,
          message: {
            model: '<synthetic>',
            role: 'assistant',
            content: [{ type: 'text', text: 'rate limited' }],
          },
        },
        2,
        'turn-steer',
      ),
    );

    expect(
      builder
        .durable()
        .filter((item) => item.type === 'agentMessage')
        .map((item) => (item as { text: string }).text),
    ).toEqual(['rate limited']);
  });
});

describe('[events/native-meta-user-row-hidden] 原生 meta 用户行投影', () => {
  it('meta 用户行不产生用户消息，同行的工具结果仍合并', () => {
    const builder = new TranscriptBuilder({ idPrefix: 'test' });
    builder.applyDurable(
      lineRow(
        'assistant',
        {
          type: 'assistant',
          uuid: 'a-tool',
          message: {
            role: 'assistant',
            content: [{ type: 'tool_use', id: 'tool-1', name: 'Skill', input: {} }],
          },
        },
        1,
        'turn-meta',
      ),
    );
    builder.applyDurable(
      lineRow(
        'user',
        {
          type: 'user',
          uuid: 'u-meta',
          isMeta: true,
          message: {
            role: 'user',
            content: [
              { type: 'text', text: 'Base directory for this skill: /skills/example' },
              { type: 'tool_result', tool_use_id: 'tool-1', content: 'skill output' },
            ],
          },
        },
        2,
        'turn-meta',
      ),
    );
    builder.applyDurable(
      lineRow(
        'user',
        {
          type: 'user',
          uuid: 'u-real',
          message: { role: 'user', content: 'real prompt' },
        },
        3,
        'turn-meta',
      ),
    );

    const items = builder.durable();
    expect(
      items.filter((item) => item.type === 'user').map((item) => (item as { text: string }).text),
    ).toEqual(['real prompt']);
    expect(JSON.stringify(items)).not.toContain('Base directory for this skill');
    expect(items.find((item) => item.id === 'tool-1')).toMatchObject({
      type: 'toolCall',
      status: 'completed',
      result: { content: 'skill output' },
    });
  });
});


describe('renderTranscriptText after compaction', () => {
  it('renders the summary before the remaining messages only', () => {
    const rows: TranscriptRow[] = [
      userLine('u-1', 'alpha'),
      {
        type: 'system',
        payload: { type: 'system', uuid: 's-1', subtype: 'compact_boundary' },
        seq: 2,
        rowKind: 'line',
      },
      {
        type: 'user',
        payload: {
          type: 'user',
          uuid: 'sum-1',
          isCompactSummary: true,
          message: { role: 'user', content: 'summary of alpha' },
        },
        seq: 3,
        rowKind: 'line',
      },
      { ...userLine('u-2', 'beta'), seq: 4 },
    ];
    const view = buildCompactedTranscript(rows);
    const text = renderTranscriptText(view.items, 'openai', view);
    expect(text).toContain('[Compacted conversation summary]');
    expect(text).toContain('summary of alpha');
    expect(text).toContain('User: beta');
    expect(text).not.toContain('User: alpha');
    expect(text).toContain('[End of prior transcript. The new user message follows.]');
  });

  it('renders the missing-summary note for summary-less compaction', () => {
    const rows: TranscriptRow[] = [
      userLine('u-1', 'alpha'),
      {
        type: 'system',
        payload: { type: 'system', uuid: 's-1', subtype: 'context_compaction' },
        seq: 2,
        rowKind: 'line',
      },
      { ...userLine('u-2', 'beta'), seq: 3 },
    ];
    const view = buildCompactedTranscript(rows);
    const text = renderTranscriptText(view.items, 'openai', view);
    expect(text).toContain('summary is not available');
    expect(text).toContain('User: beta');
    expect(text).not.toContain('User: alpha');
  });

  it('keeps the original header when no compaction is passed', () => {
    const text = renderTranscriptText([{ type: 'user', id: 'u1', text: 'hello' }], 'openai');
    expect(text).toContain('complete prior transcript');
  });
});
