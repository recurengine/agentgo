import { describe, expect, it } from 'vitest';
import { SessionGitState, SessionStatus } from '@agentgo/proto/daemon';
import type { Event, Session } from '@agentgo/client/daemon';
import {
  compareSessionsByLastUserMessage,
  reconcileSessions,
  sessionUpdateFromEvent,
  sortSessionsByLastUserMessage,
  upsertSession,
} from './session-list.js';

const snapshot = {
  id: 'session-1',
  agentId: 'fake-agent',
  status: SessionStatus.RUNNING,
  title: 'hello metadata',
  createdAt: 100,
  updatedAt: 200,
  lastUserMessageAt: 150,
  projectId: '',
  projectPath: '',
  desiredMode: 'default',
  desiredEffort: 2,
  desiredModel: { providerId: 'fake', modelId: 'one' },
};

function eventWith(
  type: string,
  payload: unknown,
  sessionId = 'session-1',
): Event {
  return {
    seq: 1n,
    sessionId,
    turnId: '',
    type,
    payloadJson: JSON.stringify(payload),
    createdAt: 1n,
    rowKind: 'daemon',
  } as unknown as Event;
}

describe('[desktop-chat/session-list-live-metadata] session.updated 解析', () => {
  it('解析元数据快照并把时间戳还原为 bigint', () => {
    const update = sessionUpdateFromEvent(eventWith('session.updated', { session: snapshot }));
    expect(update).toEqual({
      ...snapshot,
      createdAt: 100n,
      updatedAt: 200n,
      lastUserMessageAt: 150n,
    });
  });

  it('忽略其他事件、畸形载荷与不一致的会话 id', () => {
    expect(sessionUpdateFromEvent(eventWith('session.status.changed', { session: snapshot }))).toBeNull();
    expect(sessionUpdateFromEvent(eventWith('session.updated', { session: snapshot }, 'other'))).toBeNull();
    expect(
      sessionUpdateFromEvent(
        eventWith('session.updated', { session: { ...snapshot, status: 0 } }),
      ),
    ).toBeNull();
    expect(
      sessionUpdateFromEvent(
        eventWith('session.updated', { session: { ...snapshot, updatedAt: 'later' } }),
      ),
    ).toBeNull();
    expect(
      sessionUpdateFromEvent(
        eventWith('session.updated', { session: { ...snapshot, lastUserMessageAt: 'later' } }),
      ),
    ).toBeNull();
    const withoutLastUserMessage = { ...snapshot } as Record<string, unknown>;
    delete withoutLastUserMessage.lastUserMessageAt;
    expect(
      sessionUpdateFromEvent(
        eventWith('session.updated', { session: withoutLastUserMessage }),
      ),
    ).toBeNull();
    expect(
      sessionUpdateFromEvent({
        ...eventWith('session.updated', {}),
        payloadJson: '{',
      } as Event),
    ).toBeNull();
  });
});

describe('[desktop-chat/session-list-live-metadata] 列表 upsert', () => {
  it('按 id 替换已有项且不修改原数组', () => {
    const existing = { id: 'session-1', title: 'old' } as unknown as Session;
    const incoming = { id: 'session-1', title: 'new' } as unknown as Session;
    const list = [existing];

    expect(upsertSession(list, incoming)).toEqual([incoming]);
    expect(list).toEqual([existing]);
  });

  it('缺失时追加新项', () => {
    const incoming = { id: 'session-1', title: 'new' } as unknown as Session;
    expect(upsertSession([], incoming)).toEqual([incoming]);
  });
});

describe('[desktop-chat/session-list-order] 会话排序', () => {
  function session(id: string, createdAt: bigint, lastUserMessageAt: bigint): Session {
    return { id, createdAt, lastUserMessageAt } as unknown as Session;
  }

  it('按最后用户消息时间倒序，相同值时按创建时间倒序、再按 id 升序', () => {
    const list = [
      session('c', 200n, 100n),
      session('b', 100n, 300n),
      session('a', 200n, 300n),
      session('d', 100n, 300n),
    ];
    expect(sortSessionsByLastUserMessage(list).map((item) => item.id)).toEqual([
      'a',
      'b',
      'd',
      'c',
    ]);
    expect(list.map((item) => item.id)).toEqual(['c', 'b', 'a', 'd']);
    expect(compareSessionsByLastUserMessage(list[0]!, list[0]!)).toBe(0);
  });
});

describe('[desktop-chat/session-git-dot-refresh] Git 状态合并', () => {
  const status = {
    state: SessionGitState.UNCOMMITTED,
    branch: 'dev',
    changeCount: 1,
    commitCount: 0,
  };

  it('事件或动作响应缺状态时保留上一次列表读取的值', () => {
    const previous = { id: 'session-1', gitStatus: status } as unknown as Session;
    const incoming = { id: 'session-1', title: 'new' } as unknown as Session;
    const next = upsertSession([previous], incoming);
    expect(next[0]?.title).toBe('new');
    expect(next[0]?.gitStatus).toEqual(status);
  });

  it('新快照带状态时替换', () => {
    const previous = {
      id: 'session-1',
      gitStatus: { ...status, changeCount: 1 },
    } as unknown as Session;
    const incoming = {
      id: 'session-1',
      gitStatus: { ...status, changeCount: 3 },
    } as unknown as Session;
    expect(upsertSession([previous], incoming)[0]?.gitStatus?.changeCount).toBe(3);
  });

  it('全量列表是权威：状态消失时清除，变化时替换对象', () => {
    const withStatus = { id: 'session-1', gitStatus: status } as unknown as Session;
    const withoutStatus = { id: 'session-1' } as unknown as Session;
    const changed = {
      id: 'session-1',
      gitStatus: { ...status, changeCount: 2 },
    } as unknown as Session;

    expect(reconcileSessions([withStatus], [withoutStatus])[0]?.gitStatus).toBeUndefined();
    expect(reconcileSessions([withStatus], [changed])[0]).toBe(changed);
    expect(reconcileSessions([withStatus], [{ ...withStatus }])[0]).toBe(withStatus);
  });
});

describe('[desktop-chat/session-list-branch-retained] 分支保留与刷新', () => {
  it('事件或动作响应缺分支时保留上一次列表读取的值', () => {
    const previous = {
      id: 'session-1',
      gitBranch: 'feature/x',
    } as unknown as Session;
    const incoming = { id: 'session-1', title: 'new' } as unknown as Session;
    const next = upsertSession([previous], incoming);
    expect(next[0]?.title).toBe('new');
    expect(next[0]?.gitBranch).toBe('feature/x');
  });

  it('全量列表是权威：分支变化时替换，消失时清除', () => {
    const previous = {
      id: 'session-1',
      gitBranch: 'feature/x',
    } as unknown as Session;
    const changed = {
      id: 'session-1',
      gitBranch: 'feature/y',
    } as unknown as Session;
    const absent = { id: 'session-1' } as unknown as Session;

    expect(reconcileSessions([previous], [changed])[0]).toBe(changed);
    expect(reconcileSessions([previous], [absent])[0]?.gitBranch).toBeUndefined();
    expect(reconcileSessions([previous], [{ ...previous }])[0]).toBe(previous);
  });
});
