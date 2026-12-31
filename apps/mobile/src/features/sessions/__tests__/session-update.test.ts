import type { MobileEvent, MobileSession } from '@agentgo/core/mobile';
import {
  mergeFetchedSession,
  mergeSessionTitleUpdate,
  sessionTitleUpdateFromEvent,
} from '../session-update';

function updatedEvent(
  overrides: Partial<MobileEvent> & { payload?: unknown; rawPayload?: string } = {},
): MobileEvent {
  const { payload, rawPayload, ...rest } = overrides;
  return {
    seq: 1,
    sessionId: 's1',
    type: 'session.updated',
    payloadJson:
      rawPayload ??
      JSON.stringify(
        payload ?? {
          session: { id: 's1', title: 'Generated Title', updatedAt: 20 },
        },
      ),
    createdAt: 1,
    ...rest,
  };
}

function session(overrides: Partial<MobileSession> = {}): MobileSession {
  return {
    id: 's1',
    agentId: 'fake-agent',
    status: 'completed',
    title: '',
    createdAt: 1,
    updatedAt: 1,
    lastUserMessageAt: 1,
    lastSeq: 5,
    ...overrides,
  };
}

describe('[mobile-workspace/session-title-update-isolation] session.updated 标题合并', () => {
  it('解析当前会话的合法快照', () => {
    expect(sessionTitleUpdateFromEvent(updatedEvent())).toEqual({
      sessionId: 's1',
      title: 'Generated Title',
      updatedAt: 20,
    });
  });

  it('忽略其他事件、非法 JSON 与不完整载荷', () => {
    expect(
      sessionTitleUpdateFromEvent(updatedEvent({ type: 'session.status.changed' })),
    ).toBeNull();
    expect(
      sessionTitleUpdateFromEvent(updatedEvent({ rawPayload: '{not json' })),
    ).toBeNull();
    expect(
      sessionTitleUpdateFromEvent(updatedEvent({ payload: { session: null } })),
    ).toBeNull();
    expect(
      sessionTitleUpdateFromEvent(
        updatedEvent({ payload: { session: { id: 's1', title: 'x' } } }),
      ),
    ).toBeNull();
    expect(
      sessionTitleUpdateFromEvent(
        updatedEvent({
          payload: { session: { id: 's1', title: 3, updatedAt: 20 } },
        }),
      ),
    ).toBeNull();
  });

  it('忽略其他会话的快照', () => {
    expect(
      sessionTitleUpdateFromEvent(
        updatedEvent({
          payload: { session: { id: 's2', title: 'Other', updatedAt: 20 } },
        }),
      ),
    ).toBeNull();
  });

  it('合并新标题并保留其余字段', () => {
    const previous = session({
      title: '',
      updatedAt: 1,
      gitBranch: 'feature/x',
      desiredMode: 'plan',
    });
    const merged = mergeSessionTitleUpdate(previous, {
      sessionId: 's1',
      title: 'Generated Title',
      updatedAt: 20,
    });
    expect(merged).toEqual({
      ...previous,
      title: 'Generated Title',
      updatedAt: 20,
    });
    expect(merged?.lastSeq).toBe(5);
    expect(merged?.gitBranch).toBe('feature/x');
  });

  it('标题未变、更旧快照、ID 不匹配或空状态返回原值', () => {
    const previous = session({ title: 'Same', updatedAt: 20 });
    expect(
      mergeSessionTitleUpdate(previous, {
        sessionId: 's1',
        title: 'Same',
        updatedAt: 21,
      }),
    ).toBe(previous);
    expect(
      mergeSessionTitleUpdate(previous, {
        sessionId: 's1',
        title: 'Older',
        updatedAt: 19,
      }),
    ).toBe(previous);
    expect(
      mergeSessionTitleUpdate(previous, {
        sessionId: 's2',
        title: 'Other',
        updatedAt: 21,
      }),
    ).toBe(previous);
    expect(
      mergeSessionTitleUpdate(null, {
        sessionId: 's1',
        title: 'New',
        updatedAt: 21,
      }),
    ).toBeNull();
  });

  it('拉取快照较旧时保留已应用的新标题并采用 lastSeq', () => {
    const previous = session({ title: 'New Title', updatedAt: 20, lastSeq: 5 });
    const fetched = session({ title: 'Old Title', updatedAt: 10, lastSeq: 9 });
    expect(mergeFetchedSession(previous, fetched)).toEqual({
      ...previous,
      lastSeq: 9,
    });
    const newerFetched = session({ title: 'Fetched', updatedAt: 30 });
    expect(mergeFetchedSession(previous, newerFetched)).toBe(newerFetched);
    expect(mergeFetchedSession(null, fetched)).toBe(fetched);
  });
});
