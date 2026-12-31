import { describe, expect, it } from 'vitest';
import type { Event, LiveEvent, Session } from '@agentgo/client/daemon';
import {
  appendUserMessage,
  applyDaemonEvent,
  applyLiveEvent,
  fromSession,
  hydrateFromEvents,
  initialSessionState,
  setNotice,
} from './session-store.js';

function event(
  type: string,
  payload: Record<string, unknown> = {},
  seq = 1n,
): Event {
  return {
    seq,
    sessionId: 's1',
    turnId: 'turn-1',
    rowKind: 'daemon',
    type,
    payloadJson: JSON.stringify(payload),
    createdAt: 1_000n,
  } as unknown as Event;
}

function lineEvent(
  payload: Record<string, unknown>,
  seq: bigint,
  turnId = 'turn-1',
): Event {
  return {
    seq,
    sessionId: 's1',
    turnId,
    rowKind: 'line',
    type: String(payload.type),
    ...(typeof payload.uuid === 'string' ? { uuid: payload.uuid } : {}),
    provider: 'fake',
    payloadJson: JSON.stringify(payload),
    createdAt: 1_000n,
  } as unknown as Event;
}

function liveEvent(type: string, payload: Record<string, unknown> = {}): LiveEvent {
  return {
    sessionId: 's1',
    turnId: 'turn-1',
    type,
    payloadJson: JSON.stringify(payload),
    createdAt: 2_000n,
  } as unknown as LiveEvent;
}

describe('[desktop-chat/native-context-invisible] 原生上下文元数据', () => {
  it('上下文转移与原生状态 Daemon 行不产生消息', () => {
    let state = applyDaemonEvent(
      initialSessionState(),
      event('context.transfer.started', { transferId: 't1' }),
    );
    state = applyDaemonEvent(state, event('session.native.changed', { state: 'ready' }, 2n));
    expect(state.items).toEqual([]);
  });

  it('会话快照只建立基线且不含消息', () => {
    const session = {
      id: 's1',
      agentId: 'claude',
      status: 0,
      title: '',
      createdAt: 0n,
      updatedAt: 0n,
      desiredMode: '',
    } as unknown as Session;
    const state = fromSession(session);
    expect(state.items).toEqual([]);
    expect(state.sessionId).toBe('s1');
  });
});

describe('[desktop-chat/streaming] 会话状态 reducer', () => {
  it('用户消息进入运行态', () => {
    const state = appendUserMessage(initialSessionState(), 'hi', 'c1');
    expect(state.status).toBe('running');
    expect(state.items).toHaveLength(1);
    expect(state.items[0]).toMatchObject({ type: 'user', text: 'hi', clientTurnId: 'c1' });
  });

  it('durable started + live delta 累加，完成由 durable 行收尾', () => {
    let state = applyDaemonEvent(
      initialSessionState(),
      event('turn.started', { turnId: 't1', clientTurnId: 'c1' }),
    );
    state = applyLiveEvent(state, liveEvent('turn.delta', { turnId: 't1', itemId: 'a1', text: 'Hel' }));
    state = applyLiveEvent(state, liveEvent('turn.delta', { turnId: 't1', itemId: 'a1', text: 'lo' }));
    expect(state.items.find((item) => item.type === 'agentMessage')).toMatchObject({ text: 'Hello' });
    state = applyDaemonEvent(
      state,
      lineEvent({ type: 'user', uuid: 'u1', message: { role: 'user', content: 'hi' } }, 2n, 't1'),
    );
    state = applyDaemonEvent(
      state,
      lineEvent(
        {
          type: 'assistant',
          uuid: 'a1',
          message: { role: 'assistant', content: [{ type: 'text', text: 'Hello' }] },
        },
        3n,
        't1',
      ),
    );
    state = applyDaemonEvent(state, event('turn.completed', { turnId: 't1' }, 4n));
    expect(state.status).toBe('completed');
    expect(state.streamingId).toBeNull();
    expect(state.items.filter((item) => item.type === 'agentMessage')).toHaveLength(1);
    expect(state.items.filter((item) => item.type === 'user')).toHaveLength(1);
  });

  it('live tool/thinking items 更新，durable 完成后保留', () => {
    let state = applyDaemonEvent(
      initialSessionState(),
      event('turn.started', { turnId: 't1', clientTurnId: 'c1', input: 'hi' }),
    );
    state = applyLiveEvent(
      state,
      liveEvent('turn.item.started', {
        turnId: 't1',
        item: {
          type: 'toolCall',
          id: 'tool-1',
          name: 'Read',
          kind: 'other',
          provider: 'fake',
          status: 'inProgress',
          input: { path: 'a' },
        },
      }),
    );
    state = applyLiveEvent(
      state,
      liveEvent('turn.item.completed', {
        turnId: 't1',
        item: {
          type: 'reasoning',
          id: 'r1',
          provider: 'fake',
          status: 'completed',
          summary: ['s'],
          content: ['c'],
          signature: 'sig',
        },
      }),
    );
    expect(state.items.find((item) => item.type === 'toolCall')).toMatchObject({ name: 'Read' });
    expect(state.items.find((item) => item.type === 'reasoning')).toMatchObject({ signature: 'sig' });
  });

  it('权限请求阻塞并可由 resolved 清除', () => {
    let state = applyDaemonEvent(
      initialSessionState(),
      event('permission.requested', { permissionId: 'p1', detail: 'Write file' }),
    );
    expect(state.status).toBe('pending');
    expect(state.permission).toEqual({ permissionId: 'p1', detail: 'Write file' });
    state = applyDaemonEvent(state, event('permission.resolved', { permissionId: 'p1' }, 2n));
    expect(state.permission).toBeNull();
  });

  it('取消回到空闲并由 turnStatus 项呈现，不重复写 notice', () => {
    const state = applyDaemonEvent(initialSessionState(), event('turn.canceled', { message: '已取消' }));
    expect(state.status).toBe('completed');
    expect(state.notice).toBeNull();
    expect(state.items.find((item) => item.type === 'turnStatus')).toMatchObject({
      status: 'canceled',
      message: '已取消',
    });
  });

  it('agent.changed 插入切换项', () => {
    const state = applyDaemonEvent(
      initialSessionState(),
      event('session.agent.changed', { agentId: 'codex', previousAgentId: 'claude' }),
    );
    expect(state.items[0]).toMatchObject({ type: 'agentSwitch', agentId: 'codex' });
  });

  it('会话快照只恢复元数据，transcript 来自 durable 事件', () => {
    const session = { id: 's1', status: 2, title: 'hello' } as unknown as Session;
    const state = fromSession(session);
    expect(state.status).toBe('running');
    expect(state.items).toEqual([]);

    const hydrated = hydrateFromEvents(
      state,
      [
        event('turn.started', { turnId: 'turn-1', clientTurnId: 'c1' }, 1n),
        lineEvent(
          { type: 'user', uuid: 'u1', message: { role: 'user', content: 'hi' } },
          2n,
        ),
        lineEvent(
          {
            type: 'assistant',
            uuid: 'a1',
            message: { role: 'assistant', content: [{ type: 'text', text: 'hello' }] },
          },
          3n,
        ),
        event('turn.completed', { turnId: 'turn-1' }, 4n),
      ],
      4,
    );
    expect(hydrated.items).toEqual([
      expect.objectContaining({ type: 'user', text: 'hi' }),
      expect.objectContaining({ type: 'agentMessage', text: 'hello' }),
    ]);
  });

  it('已有历史中发送的新消息显示在 transcript 末尾', () => {
    let state = hydrateFromEvents(
      initialSessionState(),
      [
        event('turn.started', { turnId: 't1', clientTurnId: 'c1' }, 1n),
        lineEvent(
          { type: 'user', uuid: 'u1', message: { role: 'user', content: 'first' } },
          2n,
          't1',
        ),
        lineEvent(
          {
            type: 'assistant',
            uuid: 'a1',
            message: { role: 'assistant', content: [{ type: 'text', text: 'answer' }] },
          },
          3n,
          't1',
        ),
        event('turn.completed', { turnId: 't1' }, 4n),
      ],
      4,
    );
    state = appendUserMessage(state, 'second', 'c2');
    expect(state.items.map((item) => item.type)).toEqual(['user', 'agentMessage', 'user']);
    expect(state.items[state.items.length - 1]).toMatchObject({
      type: 'user',
      text: 'second',
      clientTurnId: 'c2',
    });

    state = applyDaemonEvent(
      state,
      event('turn.started', { turnId: 't2', clientTurnId: 'c2' }, 5n),
    );
    state = applyDaemonEvent(
      state,
      lineEvent(
        { type: 'user', uuid: 'u2', message: { role: 'user', content: 'second' } },
        6n,
        't2',
      ),
    );
    expect(state.items.map((item) => item.type)).toEqual(['user', 'agentMessage', 'user']);
    expect(state.items[state.items.length - 1]).toMatchObject({ type: 'user', text: 'second' });
    expect(state.items.filter((item) => item.type === 'user')).toHaveLength(2);
  });

  it('权限等待期间实时增量与快照不覆盖阻塞状态', () => {
    let state = applyDaemonEvent(
      initialSessionState(),
      event('permission.requested', { permissionId: 'p1', detail: 'Write file' }),
    );
    state = applyLiveEvent(
      state,
      liveEvent('turn.delta', { turnId: 'turn-2', itemId: 'a1', text: 'still working' }),
    );
    expect(state.status).toBe('pending');
    expect(state.permission).toEqual({ permissionId: 'p1', detail: 'Write file' });
    expect(state.items.find((item) => item.type === 'agentMessage')).toMatchObject({
      text: 'still working',
    });
    state = applyLiveEvent(
      state,
      liveEvent('turn.snapshot', {
        turnId: 'turn-2',
        items: [{ type: 'agentMessage', id: 'a2', text: 'snap', status: 'inProgress' }],
      }),
    );
    expect(state.status).toBe('pending');
  });

  it('[desktop-chat/permission] 水合重放末尾权限请求', () => {
    const hydrated = hydrateFromEvents(
      fromSession({ id: 's1', status: 2 } as unknown as Session),
      [
        event('turn.started', { turnId: 'turn-1', clientTurnId: 'c1' }, 1n),
        event('permission.requested', { permissionId: 'p1', detail: 'Write file' }, 2n),
      ],
      2,
    );
    expect(hydrated.status).toBe('pending');
    expect(hydrated.permission).toEqual({ permissionId: 'p1', detail: 'Write file' });
    expect(hydrated.activeTurnId).toBe('turn-1');
  });

  it('已结束 turn 的迟到实时事件被忽略', () => {
    let state = applyDaemonEvent(
      initialSessionState(),
      event('turn.started', { turnId: 'turn-3', input: 'hi' }),
    );
    state = applyDaemonEvent(
      state,
      event('turn.completed', { turnId: 'turn-3', text: 'done' }, 2n),
    );
    expect(state.status).toBe('completed');
    const before = state.items.length;
    state = applyLiveEvent(
      state,
      liveEvent('turn.delta', { turnId: 'turn-3', itemId: 'late', text: 'late chunk' }),
    );
    expect(state.status).toBe('completed');
    expect(state.streamingId).toBeNull();
    expect(state.items).toHaveLength(before);
  });

  it('setNotice 不改变其他字段', () => {
    const state = setNotice(initialSessionState(), 'note');
    expect(state.notice).toBe('note');
    expect(state.status).toBe('completed');
  });
});

describe('[desktop-chat/duplicate-seq-ignored] durable 事件按 seq 幂等', () => {
  it('同一 seq 的 durable 行第二次应用为 no-op', () => {
    let state = applyDaemonEvent(
      initialSessionState(),
      event('turn.started', { turnId: 't1', clientTurnId: 'c1' }, 1n),
    );
    const line = lineEvent(
      { type: 'user', uuid: 'u1', message: { role: 'user', content: 'hi' } },
      2n,
      't1',
    );
    state = applyDaemonEvent(state, line);
    const before = state.items.length;
    state = applyDaemonEvent(state, line);
    expect(state.items).toHaveLength(before);
    expect(state.items.filter((item) => item.type === 'user')).toHaveLength(1);
  });
});
