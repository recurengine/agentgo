import { describe, expect, it } from 'vitest';
import type { TranscriptRow, UserTranscriptItem } from './index.js';
import {
  appendOptimisticSteer,
  applyDurableEvent,
  applyDurableEvents,
  applyLiveEvent,
  applyLiveEvents,
  hydrateFromEvents,
  hydrateFromEventsAsync,
  prependDurableEvents,
  prependDurableEventsAsync,
  projectState,
  removeLiveItem,
  type SessionProjectionState,
} from './index.js';

type Status = 'completed' | 'running' | 'pending';
type State = SessionProjectionState<Status>;

const options = { statusFromPayload: (): Status => 'completed' };

function stateWith(optimisticUsers: UserTranscriptItem[] = []): State {
  return {
    sessionId: 's1',
    status: 'completed',
    items: [],
    permission: null,
    planApproval: null,
    streamingId: null,
    activeTurnId: null,
    activeTurnStartedAt: null,
    notice: null,
    lastSeq: 0,
    contextUsage: null,
    liveUsage: null,
    durableRows: [],
    optimisticUsers,
    liveByTurn: {},
    terminalTurns: [],
  };
}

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
  turnId?: string,
): TranscriptRow {
  return {
    type: value.type,
    payload: value,
    seq,
    rowKind: 'line',
    provider: 'anthropic',
    createdAt: 1_000 + seq,
    ...(value.uuid === undefined ? {} : { uuid: value.uuid as string }),
    ...(turnId === undefined ? {} : { turnId }),
  };
}

function started(clientTurnId: string, seq: number): TranscriptRow {
  return daemon(
    'turn.started',
    { turnId: 'turn-1', clientTurnId, agentId: 'claude', provider: 'anthropic' },
    seq,
    'turn-1',
  );
}

function userLine(uuid: string, text: string, seq: number): TranscriptRow {
  return line(
    {
      type: 'user',
      uuid,
      message: { role: 'user', content: text },
    },
    seq,
    'turn-1',
  );
}

function completed(seq: number): TranscriptRow {
  return daemon('turn.completed', { turnId: 'turn-1' }, seq, 'turn-1');
}

function assistantLine(uuid: string, text: string, seq: number): TranscriptRow {
  return line(
    {
      type: 'assistant',
      uuid,
      message: { role: 'assistant', content: [{ type: 'text', text }] },
    },
    seq,
    'turn-1',
  );
}

function applyAll(state: State, rows: readonly TranscriptRow[]): State {
  let next = state;
  for (const row of rows) next = applyDurableEvent(next, row, options);
  return next;
}

function optimisticUser(id: string, clientTurnId: string, text: string): UserTranscriptItem {
  return {
    type: 'user',
    id,
    clientTurnId,
    text,
    optimistic: true,
    status: 'completed',
  };
}

describe('transcript projection cache', () => {
  it('[mobile-workspace/transcript-reconnect] 增量与重放投影等价', () => {
    const rows = [started('c-1', 1), userLine('u-1', 'hello', 2), completed(3)];

    const incremental = applyAll(stateWith([optimisticUser('user-c-1', 'c-1', 'hello')]), rows);
    const replay = hydrateFromEvents(
      stateWith([optimisticUser('user-c-1', 'c-1', 'hello')]),
      rows,
      3,
      options,
    );

    const incrementalUsers = incremental.items.filter((item) => item.type === 'user');
    const replayUsers = replay.items.filter((item) => item.type === 'user');
    expect(incrementalUsers).toHaveLength(1);
    expect(replayUsers).toHaveLength(1);
    expect(incrementalUsers[0]).toMatchObject({ id: 'u-1', text: 'hello', optimistic: false });
    expect(replayUsers[0]).toMatchObject({ id: 'u-1', text: 'hello', optimistic: false });
    expect(incremental.items).toEqual(replay.items);
    expect({
      status: replay.status,
      permission: replay.permission,
      activeTurnId: replay.activeTurnId,
      streamingId: replay.streamingId,
    }).toEqual({
      status: incremental.status,
      permission: incremental.permission,
      activeTurnId: incremental.activeTurnId,
      streamingId: incremental.streamingId,
    });
  });

  it('[mobile-remote-access/permission] 水合重放末尾权限请求', () => {
    const rows = [
      started('c-1', 1),
      daemon(
        'permission.requested',
        { permissionId: 'p1', detail: 'Write file' },
        3,
        'turn-1',
      ),
    ];

    const blocked = hydrateFromEvents(stateWith(), rows, 3, options);
    expect(blocked.status).toBe('pending');
    expect(blocked.permission).toEqual({ permissionId: 'p1', detail: 'Write file' });
    expect(blocked.activeTurnId).toBe('turn-1');

    const resolved = hydrateFromEvents(
      stateWith(),
      [...rows, daemon('permission.resolved', { permissionId: 'p1' }, 4, 'turn-1')],
      4,
      options,
    );
    expect(resolved.permission).toBeNull();
  });

  it('permission.resolved 只清除匹配的权限请求', () => {
    const rows = [
      started('c-1', 1),
      daemon('permission.requested', { permissionId: 'p1', detail: 'WebFetch' }, 3, 'turn-1'),
      daemon('permission.resolved', { permissionId: 'p1', allow: true }, 4, 'turn-1'),
      daemon('permission.requested', { permissionId: 'p2', detail: 'WebSearch' }, 5, 'turn-1'),
      daemon('permission.resolved', { permissionId: 'p1', allow: true }, 6, 'turn-1'),
    ];

    const hydrated = hydrateFromEvents(stateWith(), rows, 6, options);
    expect(hydrated.status).toBe('pending');
    expect(hydrated.permission).toEqual({ permissionId: 'p2', detail: 'WebSearch' });

    const incremental = applyAll(stateWith(), rows);
    expect(incremental.status).toBe('pending');
    expect(incremental.permission).toEqual({ permissionId: 'p2', detail: 'WebSearch' });
  });

  it('缓存未命中重放后已确认用户消息保持同一 id', () => {
    const afterUser = applyAll(
      stateWith([optimisticUser('user-c-1', 'c-1', 'hello')]),
      [started('c-1', 1), userLine('u-1', 'hello', 2)],
    );
    expect(afterUser.items.find((item) => item.type === 'user')?.id).toBe('u-1');

    // Sending the next message creates a new optimisticUsers array, so the
    // projection cache misses and replays every durable row.
    const afterNextMessage = projectState({
      ...afterUser,
      optimisticUsers: [
        ...afterUser.optimisticUsers,
        optimisticUser('user-c-2', 'c-2', 'next'),
      ],
    });

    const users = afterNextMessage.items.filter((item) => item.type === 'user');
    expect(users.map((item) => item.id)).toEqual(['u-1', 'user-c-2']);
    expect(users[0]?.text).toBe('hello');
  });

  it('[session-chat/local-command-projection] stdout 不回写旧投影快照', () => {
    const command = line(
      {
        type: 'user',
        uuid: 'u-cmd',
        message: { role: 'user', content: '<command-name>/compact</command-name>' },
      },
      2,
      'turn-1',
    );
    const stdout = line(
      {
        type: 'system',
        uuid: 'sys-1',
        subtype: 'local_command',
        content: '<local-command-stdout>Compacted</local-command-stdout>',
      },
      3,
    );

    const afterCommand = applyAll(stateWith(), [started('c-1', 1), command, stdout]);

    let state = applyAll(stateWith(), [started('c-1', 1), command]);
    const snapshotUser = state.items.find((item) => item.type === 'user');
    expect(snapshotUser?.type).toBe('user');
    if (snapshotUser?.type !== 'user') throw new Error('user item missing');
    expect(snapshotUser.localCommand?.output).toBeUndefined();

    state = applyDurableEvent(state, stdout, options);
    const finalUser = state.items.find((item) => item.type === 'user');
    if (finalUser?.type !== 'user') throw new Error('user item missing');
    expect(finalUser.localCommand?.output).toBe('Compacted');
    expect(snapshotUser.localCommand?.output).toBeUndefined();
    expect(snapshotUser.localCommand).not.toBe(finalUser.localCommand);

    const replayedUser = afterCommand.items.find((item) => item.type === 'user');
    expect(replayedUser?.type).toBe('user');
    if (replayedUser?.type !== 'user') throw new Error('user item missing');
    expect(replayedUser.localCommand).toEqual(finalUser.localCommand);
  });
});

describe('context usage projection', () => {
  it('applies live turn.usage context usage', () => {
    const state = applyLiveEvent(
      stateWith(),
      {
        type: 'turn.usage',
        payloadJson: JSON.stringify({
          turnId: 't1',
          contextUsage: { usedTokens: 42, windowTokens: 200 },
        }),
      },
      { liveStatus: (): Status => 'running' },
    );
    expect(state.contextUsage).toEqual({ usedTokens: 42, windowTokens: 200 });
  });

  it('restores context usage from turn.completed and clears on model change', () => {
    const completed = daemon(
      'turn.completed',
      {
        turnId: 't1',
        contextUsage: { usedTokens: 42, windowTokens: 200 },
      },
      2,
      't1',
    );
    let state = applyDurableEvent(stateWith(), completed, options);
    expect(state.contextUsage).toEqual({ usedTokens: 42, windowTokens: 200 });

    const replayed = hydrateFromEvents(stateWith(), [completed], 2, options);
    expect(replayed.contextUsage).toEqual({ usedTokens: 42, windowTokens: 200 });

    state = applyDurableEvent(
      state,
      daemon('session.model.changed', { model: { providerId: 'p', modelId: 'm' } }, 3),
      options,
    );
    expect(state.contextUsage).toBeNull();
  });
});

describe('running turn metadata projection', () => {
  it('tracks the active turn start and clears it on terminal rows', () => {
    let state = applyDurableEvent(stateWith(), started('c-1', 1), options);
    expect(state.activeTurnId).toBe('turn-1');
    expect(state.activeTurnStartedAt).toBe(1_001);

    state = applyDurableEvent(
      state,
      daemon('turn.completed', { turnId: 'turn-1' }, 2, 'turn-1'),
      options,
    );
    expect(state.activeTurnStartedAt).toBeNull();
    expect(state.liveUsage).toBeNull();
  });

  it('restores the turn start from hydration replay', () => {
    const running = hydrateFromEvents(stateWith(), [started('c-1', 1)], 1, options);
    expect(running.activeTurnStartedAt).toBe(1_001);

    const completed = hydrateFromEvents(
      stateWith(),
      [started('c-1', 1), daemon('turn.completed', { turnId: 'turn-1' }, 2, 'turn-1')],
      2,
      options,
    );
    expect(completed.activeTurnStartedAt).toBeNull();
  });

  it('stores live usage and keeps it on context-only updates', () => {
    let state = applyLiveEvent(
      stateWith(),
      {
        type: 'turn.usage',
        payloadJson: JSON.stringify({
          turnId: 'turn-1',
          usage: {
            inputTokens: 100,
            cachedInputTokens: 20,
            outputTokens: 322,
            requestCount: 1,
          },
        }),
      },
      { liveStatus: (): Status => 'running' },
    );
    expect(state.liveUsage).toEqual({
      turnId: 'turn-1',
      inputTokens: 100,
      cachedInputTokens: 20,
      outputTokens: 322,
      requestCount: 1,
    });

    state = applyLiveEvent(
      state,
      {
        type: 'turn.usage',
        payloadJson: JSON.stringify({
          turnId: 'turn-1',
          contextUsage: { usedTokens: 42, windowTokens: 200 },
        }),
      },
      { liveStatus: (): Status => 'running' },
    );
    expect(state.contextUsage).toEqual({ usedTokens: 42, windowTokens: 200 });
    expect(state.liveUsage?.outputTokens).toBe(322);

    state = applyDurableEvent(
      state,
      daemon('turn.started', { turnId: 'turn-1' }, 3, 'turn-1'),
      options,
    );
    expect(state.liveUsage).toBeNull();
  });

  it('ignores invalid live usage values', () => {
    const state = applyLiveEvent(
      stateWith(),
      {
        type: 'turn.usage',
        payloadJson: JSON.stringify({
          turnId: 'turn-1',
          usage: { inputTokens: -1, outputTokens: 'many' },
        }),
      },
      { liveStatus: (): Status => 'running' },
    );
    expect(state.liveUsage).toBeNull();
  });
});

describe('[desktop-chat/composer-steer] 运行中注入的乐观用户项', () => {
  it('追加乐观项并由同 id durable 行抑制', () => {
    let state = applyAll(stateWith(), [started('c-1', 1)]);
    state = appendOptimisticSteer(state, 'turn-1', 'msg-1', 'stop');

    const live = state.items.find((item) => item.type === 'user');
    expect(live).toMatchObject({
      id: 'agentgo-steered-msg-1',
      turnId: 'turn-1',
      text: 'stop',
      optimistic: true,
      steered: true,
    });

    state = applyDurableEvent(
      state,
      line(
        {
          type: 'user',
          uuid: 'agentgo-steered-msg-1',
          agentgoSynthetic: true,
          agentgoClientMessageId: 'msg-1',
          message: { role: 'user', content: 'stop' },
        },
        2,
        'turn-1',
      ),
      options,
    );

    const users = state.items.filter((item) => item.type === 'user');
    expect(users).toHaveLength(1);
    expect(users[0]).toMatchObject({
      id: 'agentgo-steered-msg-1',
      text: 'stop',
      optimistic: false,
      steered: true,
    });
  });

  it('重复追加幂等，失败时移除乐观项', () => {
    let state = applyAll(stateWith(), [started('c-1', 1)]);
    state = appendOptimisticSteer(state, 'turn-1', 'msg-1', 'stop');
    state = appendOptimisticSteer(state, 'turn-1', 'msg-1', 'stop');
    expect(state.liveByTurn['turn-1']).toHaveLength(1);

    state = removeLiveItem(state, 'turn-1', 'agentgo-steered-msg-1');
    expect(state.liveByTurn['turn-1']).toBeUndefined();
    expect(state.items.filter((item) => item.type === 'user')).toHaveLength(0);
  });
});

describe('batch projection', () => {
  it('batch durable apply equals sequential apply', () => {
    const rows = [
      started('c-1', 1),
      userLine('u-1', 'hello', 2),
      assistantLine('a-1', 'first', 3),
      assistantLine('a-2', 'second', 4),
      completed(5),
    ];
    const base = stateWith([optimisticUser('user-c-1', 'c-1', 'hello')]);
    expect(applyDurableEvents(base, rows, options)).toEqual(applyAll(base, rows));
  });

  it('batch live apply equals sequential apply', () => {
    const events = [
      { type: 'turn.delta', payloadJson: JSON.stringify({ turnId: 'turn-1', itemId: 'm1', text: 'he' }) },
      { type: 'turn.delta', payloadJson: JSON.stringify({ turnId: 'turn-1', itemId: 'm1', text: 'llo' }) },
      {
        type: 'turn.item.completed',
        payloadJson: JSON.stringify({
          turnId: 'turn-1',
          item: { type: 'toolCall', id: 'tool-1', name: 'Read', kind: 'read', status: 'completed' },
        }),
      },
      { type: 'turn.usage', payloadJson: JSON.stringify({ turnId: 'turn-1', contextUsage: { usedTokens: 10, windowTokens: 100 } }) },
    ];
    const base = stateWith();
    let sequential = base;
    for (const event of events) sequential = applyLiveEvent(sequential, event, { liveStatus: (): Status => 'running' });
    expect(applyLiveEvents(base, events, { liveStatus: (): Status => 'running' })).toEqual(sequential);
  });

  it('keeps unchanged item identity across durable batches', () => {
    const first = hydrateFromEvents(
      stateWith(),
      [started('c-1', 1), assistantLine('a-1', 'one', 2)],
      2,
      options,
    );
    const firstItem = first.items.find((item) => item.type === 'agentMessage');
    expect(firstItem).toBeDefined();
    const second = applyDurableEvents(first, [assistantLine('a-2', 'two', 3)], options);
    const kept = second.items.find((item) => item.id === firstItem?.id);
    expect(kept).toBe(firstItem);
    expect(first.items.find((item) => item.id === firstItem?.id)).toBe(firstItem);
    expect(firstItem && 'text' in firstItem ? firstItem.text : undefined).toBe('one');
  });

  it('async hydration equals synchronous hydration', async () => {
    const rows = [
      started('c-1', 1),
      userLine('u-1', 'hello', 2),
      assistantLine('a-1', 'first', 3),
      assistantLine('a-2', 'second', 4),
      completed(5),
    ];
    const base = stateWith([optimisticUser('user-c-1', 'c-1', 'hello')]);
    const asyncState = await hydrateFromEventsAsync(base, rows, 5, options, {
      chunkSize: 2,
      yieldTo: async () => undefined,
    });
    expect(asyncState).toEqual(hydrateFromEvents(base, rows, 5, options));
  });

  it('async hydration aborts between chunks', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      hydrateFromEventsAsync(stateWith(), [started('c-1', 1), assistantLine('a-1', 'x', 2)], 2, options, {
        chunkSize: 1,
        yieldTo: async () => undefined,
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('stops projecting after a terminal turn', () => {
    const base = hydrateFromEvents(stateWith(), [started('c-1', 1), completed(2)], 2, options);
    expect(base.terminalTurns).toEqual(['turn-1']);
    const event = { type: 'turn.delta', payloadJson: JSON.stringify({ turnId: 'turn-1', text: 'late' }) };
    expect(applyLiveEvents(base, [event], { liveStatus: (): Status => 'running' })).toBe(base);
  });
});

describe('plan approval projection', () => {
  const requested = daemon(
    'plan.approval.requested',
    {
      approvalId: 'approval-1',
      placement: 'post_turn',
      plan: '1. change code',
      options: [
        { id: 'implement', kind: 'approve', targetMode: 'default' },
        { id: 'stay', kind: 'reject' },
      ],
      contextUsage: { usedTokens: 10, windowTokens: 100 },
      turnId: 'turn-1',
    },
    1,
    'turn-1',
  );

  it('[plan-approval/reconnect-pending] 重放恢复待审批卡', () => {
    const state = hydrateFromEvents(stateWith(), [requested], 1, options);
    expect(state.planApproval).toMatchObject({
      approvalId: 'approval-1',
      placement: 'post_turn',
      plan: '1. change code',
      status: 'pending',
      contextUsage: { usedTokens: 10, windowTokens: 100 },
      options: [
        { id: 'implement', kind: 'approve', targetMode: 'default' },
        { id: 'stay', kind: 'reject' },
      ],
    });
  });

  it('[events/plan-approval-card-order] 计划卡按事件顺序插入并原位更新', () => {
    const rows = [
      started('c-1', 1),
      assistantLine('a-1', 'before plan', 2),
      daemon('plan.approval.requested', requested.payload, 3, 'turn-1'),
      assistantLine('a-2', 'after plan', 4),
      completed(5),
    ];
    const state = hydrateFromEvents(stateWith(), rows, 5, options);
    expect(state.items.map((item) => item.type)).toEqual([
      'agentMessage',
      'planApproval',
      'agentMessage',
    ]);
    expect(state.items[1]).toMatchObject({
      type: 'planApproval',
      approvalId: 'approval-1',
      approvalStatus: 'pending',
      plan: '1. change code',
    });

    const resolved = applyDurableEvent(
      state,
      daemon(
        'plan.approval.resolved',
        {
          approvalId: 'approval-1',
          optionId: 'implement',
          status: 'approved',
          mode: 'default',
          turnId: 'turn-1',
        },
        6,
        'turn-1',
      ),
      options,
    );
    expect(resolved.items.map((item) => item.type)).toEqual([
      'agentMessage',
      'planApproval',
      'agentMessage',
    ]);
    expect(resolved.items[1]).toMatchObject({
      approvalStatus: 'approved',
      selectedOptionId: 'implement',
      mode: 'default',
    });
    expect(resolved.planApproval).toMatchObject({ status: 'approved' });
  });

  it('[events/plan-approval-anchor-exit-line] 延迟镜像时卡片重排到 ExitPlanMode 之后', () => {
    const inTurn = daemon(
      'plan.approval.requested',
      {
        approvalId: 'approval-2',
        placement: 'in_turn',
        plan: '1. change code',
        options: [{ id: 'auto', kind: 'approve', targetMode: 'auto' }],
        turnId: 'turn-1',
      },
      2,
      'turn-1',
    );
    const toolUse = (uuid: string, id: string, name: string, seq: number): TranscriptRow =>
      line(
        {
          type: 'assistant',
          uuid,
          message: {
            role: 'assistant',
            content: [{ type: 'tool_use', id, name, input: {} }],
          },
        },
        seq,
        'turn-1',
      );
    const state = applyAll(stateWith(), [
      started('c-1', 1),
      inTurn,
      toolUse('a-1', 'tool-bash', 'Bash', 3),
      toolUse('a-2', 'tool-exit', 'ExitPlanMode', 4),
    ]);
    expect(
      state.items.map((item) =>
        item.type === 'toolCall' ? `tool:${item.name}` : item.type,
      ),
    ).toEqual(['tool:Bash', 'tool:ExitPlanMode', 'planApproval']);
  });

  it('[events/plan-approval-anchor-live-exit] ExitPlanMode 仍为 live 条目时卡片排在其后', () => {
    let state = applyAll(stateWith(), [
      started('c-live', 1),
      daemon(
        'plan.approval.requested',
        {
          approvalId: 'approval-live',
          placement: 'in_turn',
          plan: '1. change code',
          options: [{ id: 'accept_edits', kind: 'approve', targetMode: 'acceptEdits' }],
          turnId: 'turn-1',
        },
        2,
        'turn-1',
      ),
    ]);
    // The assistant text and ExitPlanMode tool call are still live: the native
    // transcript line may be mirrored only after the approval request.
    state = applyLiveEvent(
      state,
      {
        type: 'turn.delta',
        payloadJson: JSON.stringify({
          turnId: 'turn-1',
          itemId: 'assistant-live',
          text: '是否要修：',
        }),
      },
      { liveStatus: (): Status => 'pending' },
    );
    state = applyLiveEvent(
      state,
      {
        type: 'turn.item.started',
        payloadJson: JSON.stringify({
          turnId: 'turn-1',
          item: {
            type: 'toolCall',
            id: 'call-exit',
            turnId: 'turn-1',
            name: 'ExitPlanMode',
            kind: 'other',
            status: 'inProgress',
            input: { plan: '1. change code' },
          },
        }),
      },
      { liveStatus: (): Status => 'pending' },
    );
    const shape = (current: State): string[] =>
      current.items.map((item) => {
        if (item.type === 'toolCall') return `tool:${item.name}`;
        if (item.type === 'agentMessage') return `text:${item.text}`;
        return item.type;
      });
    expect(shape(state)).toEqual(['text:是否要修：', 'tool:ExitPlanMode', 'planApproval']);

    // Resolution updates the card in place without moving it before the tool.
    state = applyDurableEvent(
      state,
      daemon(
        'plan.approval.resolved',
        {
          approvalId: 'approval-live',
          optionId: 'accept_edits',
          status: 'approved',
          mode: 'acceptEdits',
          turnId: 'turn-1',
        },
        3,
        'turn-1',
      ),
      options,
    );
    expect(shape(state)).toEqual(['text:是否要修：', 'tool:ExitPlanMode', 'planApproval']);
    expect(state.items.find((item) => item.type === 'planApproval')).toMatchObject({
      approvalStatus: 'approved',
      selectedOptionId: 'accept_edits',
    });

    // The delayed durable ExitPlanMode line replaces the live item; neither
    // the tool call nor the plan card is duplicated and the card stays after.
    state = applyDurableEvent(
      state,
      line(
        {
          type: 'assistant',
          uuid: 'a-exit',
          message: {
            role: 'assistant',
            content: [
              {
                type: 'tool_use',
                id: 'call-exit',
                name: 'ExitPlanMode',
                input: { plan: '1. change code' },
              },
            ],
          },
        },
        4,
        'turn-1',
      ),
      options,
    );
    expect(
      state.items.filter(
        (item) => item.type === 'toolCall' && item.name === 'ExitPlanMode',
      ),
    ).toHaveLength(1);
    expect(state.items.filter((item) => item.type === 'planApproval')).toHaveLength(1);
    const exitIndex = state.items.findIndex(
      (item) => item.type === 'toolCall' && item.name === 'ExitPlanMode',
    );
    const cardIndex = state.items.findIndex((item) => item.type === 'planApproval');
    expect(exitIndex).toBeGreaterThanOrEqual(0);
    expect(exitIndex).toBeLessThan(cardIndex);

    // Live items produced after approval stay after the card.
    state = applyLiveEvent(
      state,
      {
        type: 'turn.item.started',
        payloadJson: JSON.stringify({
          turnId: 'turn-1',
          item: {
            type: 'toolCall',
            id: 'call-after',
            turnId: 'turn-1',
            name: 'Bash',
            kind: 'other',
            status: 'inProgress',
            input: { command: 'pnpm test' },
          },
        }),
      },
      { liveStatus: (): Status => 'running' },
    );
    const afterIndex = state.items.findIndex(
      (item) => item.type === 'toolCall' && item.id === 'call-after',
    );
    expect(afterIndex).toBeGreaterThan(state.items.findIndex((item) => item.type === 'planApproval'));
  });

  it('[events/plan-approval-resolved-idempotent] resolved 更新同一卡片', () => {
    const applied = applyDurableEvent(
      hydrateFromEvents(stateWith(), [requested], 1, options),
      daemon(
        'plan.approval.resolved',
        {
          approvalId: 'approval-1',
          optionId: 'implement',
          status: 'approved',
          mode: 'default',
          turnId: 'turn-impl',
        },
        2,
        'turn-impl',
      ),
      options,
    );
    expect(applied.planApproval).toMatchObject({
      approvalId: 'approval-1',
      status: 'approved',
      selectedOptionId: 'implement',
      mode: 'default',
      turnId: 'turn-impl',
    });
    const duplicate = applyDurableEvent(
      applied,
      daemon(
        'plan.approval.resolved',
        { approvalId: 'approval-1', status: 'canceled' },
        3,
      ),
      options,
    );
    expect(duplicate.planApproval).toMatchObject({ status: 'approved' });
  });

  it('resolved 不影响其它审批卡', () => {
    const applied = applyDurableEvent(
      hydrateFromEvents(stateWith(), [requested], 1, options),
      daemon(
        'plan.approval.resolved',
        { approvalId: 'other', status: 'approved' },
        2,
      ),
      options,
    );
    expect(applied.planApproval?.status).toBe('pending');
  });
});

describe('[mobile-workspace/auto-scroll-prepend-anchor] 前置更早 durable 行', () => {
  const tailRows: TranscriptRow[] = [
    started('c-1', 10),
    userLine('u-1', 'tail', 11),
    assistantLine('a-1', 'tail reply', 12),
    completed(13),
  ];
  const olderRows: TranscriptRow[] = [
    daemon('turn.started', { turnId: 'turn-0', clientTurnId: 'c-0' }, 1, 'turn-0'),
    line(
      { type: 'user', uuid: 'u-0', message: { role: 'user', content: 'older' } },
      2,
      'turn-0',
    ),
    line(
      {
        type: 'assistant',
        uuid: 'a-0',
        message: { role: 'assistant', content: [{ type: 'text', text: 'older reply' }] },
      },
      3,
      'turn-0',
    ),
    daemon('turn.completed', { turnId: 'turn-0' }, 4, 'turn-0'),
  ];

  function tailState(): State {
    const applied = applyAll(stateWith([optimisticUser('user-c-9', 'c-9', 'pending')]), tailRows);
    return projectState({
      ...applied,
      activeTurnId: 'turn-live',
      contextUsage: { usedTokens: 42, windowTokens: 100 },
      liveByTurn: {
        'turn-live': [
          {
            type: 'agentMessage',
            id: 'live-1',
            turnId: 'turn-live',
            text: 'streaming',
            status: 'inProgress',
          },
        ],
      },
    });
  }

  it('按 seq 前置、去重并保留实时字段与乐观项', () => {
    const tail = tailState();
    const next = prependDurableEvents(tail, [...olderRows, userLine('u-dup', 'dup', 10)]);

    expect(next.durableRows.map((row) => row.seq)).toEqual([1, 2, 3, 4, 10, 11, 12, 13]);
    expect(next.items.map((item) => item.id)).toEqual([
      'u-0',
      'a-0:text:0',
      'u-1',
      'a-1:text:0',
      'user-c-9',
      'live-1',
    ]);
    expect(next.lastSeq).toBe(13);
    expect(next.activeTurnId).toBe('turn-live');
    expect(next.contextUsage).toEqual({ usedTokens: 42, windowTokens: 100 });
    expect(next.optimisticUsers).toEqual(tail.optimisticUsers);
    expect(next.liveByTurn).toBe(tail.liveByTurn);
    expect(new Set(next.terminalTurns)).toEqual(new Set(['turn-1', 'turn-0']));
  });

  it('异步分块前置与同步结果一致', async () => {
    const tail = tailState();
    const asyncState = await prependDurableEventsAsync(tail, olderRows, {
      chunkSize: 2,
      yieldTo: async () => undefined,
    });
    expect(asyncState).toEqual(prependDurableEvents(tail, olderRows));
  });

  it('没有更早行时返回原状态', () => {
    const tail = tailState();
    expect(prependDurableEvents(tail, tailRows)).toBe(tail);
    expect(prependDurableEvents(stateWith(), olderRows)).toEqual(stateWith());
  });

  it('异步前置可中止', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      prependDurableEventsAsync(tailState(), olderRows, {
        chunkSize: 1,
        yieldTo: async () => undefined,
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('模型自动调整时间线条目', () => {
  const agentChanged = daemon(
    'session.agent.changed',
    { agentId: 'claude', previousAgentId: 'codex' },
    1,
  );
  const modelChanged = (
    reason: string,
    seq: number,
    model = { providerId: 'deepseek', modelId: 'deepseek-flash' },
    previousModel = { providerId: 'openai', modelId: 'gpt-6.2-sol' },
  ): TranscriptRow =>
    daemon('session.model.changed', { model, previousModel, reason }, seq);

  it('agent_switch 模型变更在 Agent 切换后生成 modelSwitch 条目', () => {
    const state = applyDurableEvents(
      stateWith(),
      [agentChanged, modelChanged('agent_switch', 2)],
      options,
    );
    expect(state.items.map((item) => item.type)).toEqual(['agentSwitch', 'modelSwitch']);
    const item = state.items[1];
    if (item?.type !== 'modelSwitch') throw new Error('expected modelSwitch');
    expect(item.id).toBe('model-switch-2');
    expect(item.model).toEqual({ providerId: 'deepseek', modelId: 'deepseek-flash' });
    expect(item.previousModel).toEqual({ providerId: 'openai', modelId: 'gpt-6.2-sol' });
    expect(item.reason).toBe('agent_switch');
  });

  it('用户手动切换模型不生成条目', () => {
    const state = applyDurableEvents(stateWith(), [modelChanged('user', 1)], options);
    expect(state.items).toEqual([]);
  });

  it('仅调整 effort（模型相同）不生成条目', () => {
    const same = { providerId: 'deepseek', modelId: 'deepseek-flash' };
    const state = applyDurableEvents(
      stateWith(),
      [modelChanged('agent_switch', 1, same, same)],
      options,
    );
    expect(state.items).toEqual([]);
  });

  it('auto_fallback 生成条目并在后续 turn 终态后保留', () => {
    let state = applyDurableEvents(
      stateWith(),
      [modelChanged('auto_fallback', 1)],
      options,
    );
    expect(state.items.map((item) => item.type)).toEqual(['modelSwitch']);
    state = applyDurableEvents(
      state,
      [daemon('turn.completed', { turnId: 't1' }, 2, 't1')],
      options,
    );
    expect(state.items.map((item) => item.type)).toEqual(['modelSwitch']);
  });

  it('hydrate 重放后条目仍然存在', () => {
    const rows = [agentChanged, modelChanged('agent_switch', 2)];
    const hydrated = hydrateFromEvents(stateWith(), rows, 2, options);
    expect(hydrated.items.map((item) => item.type)).toEqual(['agentSwitch', 'modelSwitch']);
  });
});

describe('[mobile-workspace/transcript-snapshot-merge] 重连快照合并保留已有 live 项', () => {
  it('较小快照不删除已有工具/thinking 项并按 id 合并更新', () => {
    const liveOptions = { liveStatus: (): Status => 'running' };
    let state = applyLiveEvent(
      stateWith(),
      {
        type: 'turn.snapshot',
        payloadJson: JSON.stringify({
          turnId: 'turn-1',
          items: [
            {
              type: 'toolCall',
              id: 'tool-1',
              name: 'Bash',
              kind: 'command',
              status: 'completed',
              input: { command: 'pnpm test' },
              result: 'ok',
            },
            {
              type: 'reasoning',
              id: 'reason-1',
              summary: [],
              content: ['thinking body'],
            },
            {
              type: 'agentMessage',
              id: 'msg-1',
              text: 'partial',
              status: 'inProgress',
            },
          ],
        }),
      },
      liveOptions,
    );

    state = applyLiveEvent(
      state,
      {
        type: 'turn.snapshot',
        payloadJson: JSON.stringify({
          turnId: 'turn-1',
          items: [
            {
              type: 'agentMessage',
              id: 'msg-1',
              text: 'partial and more',
              status: 'inProgress',
            },
          ],
        }),
      },
      liveOptions,
    );

    expect(state.items.find((item) => item.id === 'tool-1')).toMatchObject({
      type: 'toolCall',
      name: 'Bash',
      result: 'ok',
    });
    expect(state.items.find((item) => item.id === 'reason-1')).toMatchObject({
      type: 'reasoning',
      content: ['thinking body'],
    });
    expect(state.items.find((item) => item.id === 'msg-1')).toMatchObject({
      type: 'agentMessage',
      text: 'partial and more',
    });
    expect(state.streamingId).toBe('msg-1');
  });
});
