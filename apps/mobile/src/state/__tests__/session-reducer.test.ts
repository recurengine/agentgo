import type { MobileEvent, MobileLiveEvent, MobileSession } from '@agentgo/core/mobile';
import {
  appendUser,
  applyEvent,
  applyLiveEvent,
  emptySessionView,
  fromSession,
  hydrateFromEvents,
} from '../session-reducer';

function event(seq: number, type: string, payload: Record<string, unknown> = {}): MobileEvent {
  return {
    seq,
    sessionId: 's1',
    turnId: 't1',
    rowKind: 'daemon',
    type,
    payloadJson: JSON.stringify(payload),
    createdAt: seq,
  };
}

function line(seq: number, payload: Record<string, unknown>, turnId = 't1'): MobileEvent {
  return {
    seq,
    sessionId: 's1',
    turnId,
    rowKind: 'line',
    type: String(payload.type),
    ...(typeof payload.uuid === 'string' ? { uuid: payload.uuid } : {}),
    provider: 'fake',
    payloadJson: JSON.stringify(payload),
    createdAt: seq,
  };
}

function live(type: string, payload: Record<string, unknown> = {}): MobileLiveEvent {
  return {
    sessionId: 's1',
    turnId: 't1',
    type,
    payloadJson: JSON.stringify(payload),
    createdAt: 100,
  };
}

describe('[mobile-workspace/native-context-invisible] 原生上下文元数据', () => {
  it('上下文转移与原生状态 Daemon 行不产生消息', () => {
    let view = emptySessionView();
    view = applyEvent(view, event(1, 'context.transfer.started', { transferId: 't1' }));
    view = applyEvent(view, event(2, 'session.native.changed', { state: 'ready' }));
    expect(view.items).toEqual([]);
  });

  it('会话快照只建立基线且不含消息', () => {
    const session = {
      id: 's1',
      agentId: 'claude',
      status: 'completed',
      title: '',
      createdAt: 1,
      updatedAt: 2,
      lastUserMessageAt: 2,
      lastSeq: 5,
    } as MobileSession;
    const view = fromSession(session);
    expect(view.items).toEqual([]);
    expect(view.lastSeq).toBe(5);
  });
});

describe('[mobile-remote-access/events-cursor] mobile session reducer', () => {
  it('从 Daemon 会话快照建立基线并忽略旧事件', () => {
    const session = {
      id: 's1',
      agentId: 'fake-agent',
      status: 'completed',
      title: 'hi',
      createdAt: 1,
      updatedAt: 2,
      lastUserMessageAt: 2,
      lastSeq: 5,
    } as MobileSession;
    const view = fromSession(session);
    expect(view.items).toEqual([]);
    expect(view.lastSeq).toBe(5);
    expect(applyEvent(view, event(4, 'turn.delta', { text: 'old' }))).toBe(view);
  });

  it('durable started + live 增量，完成由 durable 行收尾', () => {
    let view = appendUser(emptySessionView(), 'go', 'c1');
    view = applyEvent(
      view,
      event(1, 'turn.started', { turnId: 't1', clientTurnId: 'c1' }),
    );
    view = applyLiveEvent(view, live('turn.delta', { turnId: 't1', itemId: 'a1', text: 'Hel' }));
    view = applyLiveEvent(view, live('turn.delta', { turnId: 't1', itemId: 'a1', text: 'lo' }));
    expect(view.items.find((item) => item.type === 'agentMessage')).toMatchObject({ text: 'Hello' });
    expect(view.status).toBe('running');
    view = applyEvent(
      view,
      line(2, { type: 'user', uuid: 'u1', message: { role: 'user', content: 'go' } }),
    );
    view = applyEvent(
      view,
      line(3, {
        type: 'assistant',
        uuid: 'a1',
        message: { role: 'assistant', content: [{ type: 'text', text: 'Hello' }] },
      }),
    );
    view = applyEvent(view, event(4, 'turn.completed', { turnId: 't1' }));
    expect(view.status).toBe('completed');
    expect(view.items.filter((item) => item.type === 'user')).toHaveLength(1);
    expect(view.items.find((item) => item.type === 'agentMessage')).toMatchObject({ text: 'Hello' });
    expect(view.lastSeq).toBe(4);
  });

  it('重连基线缺少助手增量时由 durable 行补齐最终消息', () => {
    let view = fromSession({
      id: 's1',
      agentId: 'fake-agent',
      status: 'running',
      title: 'slow',
      createdAt: 1,
      updatedAt: 2,
      lastUserMessageAt: 2,
      lastSeq: 4,
    } as MobileSession);
    view = applyEvent(
      view,
      event(5, 'turn.started', { turnId: 't1', clientTurnId: 'c1' }),
    );
    view = applyEvent(
      view,
      line(6, { type: 'user', uuid: 'u1', message: { role: 'user', content: 'slow' } }),
    );
    view = applyEvent(
      view,
      line(7, {
        type: 'assistant',
        uuid: 'a1',
        message: { role: 'assistant', content: [{ type: 'text', text: 'mobile 1mobile 2' }] },
      }),
    );
    view = applyEvent(view, event(8, 'turn.completed', { turnId: 't1' }));
    expect(view.status).toBe('completed');
    expect(view.items.find((item) => item.type === 'user')).toMatchObject({ text: 'slow' });
    const agent = view.items.find((item) => item.type === 'agentMessage');
    expect(agent).toMatchObject({ text: 'mobile 1mobile 2' });
  });

  it('已有历史中发送的新消息追加在末尾', () => {
    let view = emptySessionView();
    view = applyEvent(
      view,
      event(1, 'turn.started', { turnId: 't1', clientTurnId: 'c1' }),
    );
    view = applyEvent(
      view,
      line(2, { type: 'user', uuid: 'u1', message: { role: 'user', content: 'first' } }),
    );
    view = applyEvent(
      view,
      line(3, {
        type: 'assistant',
        uuid: 'a1',
        message: { role: 'assistant', content: [{ type: 'text', text: 'answer' }] },
      }),
    );
    view = applyEvent(view, event(4, 'turn.completed', { turnId: 't1' }));

    view = appendUser(view, 'second', 'c2');
    expect(view.items.map((item) => item.type)).toEqual(['user', 'agentMessage', 'user']);
    expect(view.items[view.items.length - 1]).toMatchObject({
      type: 'user',
      text: 'second',
      clientTurnId: 'c2',
    });

    view = applyEvent(
      view,
      event(5, 'turn.started', { turnId: 't2', clientTurnId: 'c2' }),
    );
    view = applyEvent(
      view,
      line(6, { type: 'user', uuid: 'u2', message: { role: 'user', content: 'second' } }, 't2'),
    );
    expect(view.items.map((item) => item.type)).toEqual(['user', 'agentMessage', 'user']);
    expect(view.items[view.items.length - 1]).toMatchObject({ type: 'user', text: 'second' });
    expect(view.items.filter((item) => item.type === 'user')).toHaveLength(2);
  });

  it('live tool/thinking items 更新', () => {
    let view = applyEvent(
      emptySessionView(),
      event(1, 'turn.started', { turnId: 't1', clientTurnId: 'c1', input: 'go' }),
    );
    view = applyLiveEvent(
      view,
      live('turn.item.completed', {
        turnId: 't1',
        item: {
          type: 'toolCall',
          id: 'tool-1',
          name: 'Read',
          kind: 'other',
          provider: 'fake',
          status: 'completed',
          result: 'ok',
        },
      }),
    );
    expect(view.items.find((item) => item.type === 'toolCall')).toMatchObject({
      name: 'Read',
      result: 'ok',
    });
  });

  it('权限请求阻塞并可由 resolved 清除', () => {
    let view = applyEvent(
      emptySessionView(),
      event(1, 'permission.requested', { permissionId: 'p1', detail: 'run tests' }),
    );
    expect(view.status).toBe('pending');
    expect(view.permission).toEqual({ permissionId: 'p1', detail: 'run tests' });
    view = applyEvent(view, event(2, 'permission.resolved', { permissionId: 'p1' }));
    expect(view.permission).toBeNull();
  });

  it('[mobile-remote-access/permission] 水合重放末尾权限请求', () => {
    const events = [
      event(1, 'turn.started', { turnId: 't1', clientTurnId: 'c1' }),
      event(3, 'permission.requested', { permissionId: 'p1', detail: 'run tests' }),
    ];
    const view = hydrateFromEvents(emptySessionView('s1'), events, 3);
    expect(view.status).toBe('pending');
    expect(view.permission).toEqual({ permissionId: 'p1', detail: 'run tests' });
    expect(view.activeTurnId).toBe('t1');
    expect(view.lastSeq).toBe(3);

    const resolved = hydrateFromEvents(
      emptySessionView('s1'),
      [...events, event(4, 'permission.resolved', { permissionId: 'p1' })],
      4,
    );
    expect(resolved.permission).toBeNull();
  });

  it('权限阻塞时迟到的 live delta 不覆盖 blocked 状态', () => {
    let view = applyEvent(
      emptySessionView(),
      event(1, 'permission.requested', { permissionId: 'p1', detail: 'run tests' }),
    );
    expect(view.status).toBe('pending');
    view = applyLiveEvent(
      view,
      live('turn.delta', { turnId: 't1', itemId: 'a1', text: 'late' }),
    );
    expect(view.status).toBe('pending');
    expect(view.items.find((item) => item.type === 'agentMessage')).toMatchObject({
      text: 'late',
    });
  });

  it('中断回到空闲并由 turnStatus 项呈现，不重复写 notice', () => {
    const view = applyEvent(
      emptySessionView(),
      event(1, 'turn.canceled', { message: 'interrupted' }),
    );
    expect(view.status).toBe('completed');
    expect(view.notice).toBeNull();
    expect(view.items.find((item) => item.type === 'turnStatus')).toMatchObject({
      status: 'canceled',
      message: 'interrupted',
    });
  });
});
