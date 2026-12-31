import { describe, expect, it } from 'vitest';
import type { EventEnvelope } from '@agentgo/core/events';
import { EffortLevel, SessionGitState } from '@agentgo/proto/daemon';
import {
  fromProtoEffort,
  toProtoEffort,
  toProtoEvent,
  toProtoSession,
  toProtoSessionJson,
} from './proto.js';
import type { SessionRecord } from './store/index.js';

describe('[provider-adapters/native-session-id-private] 事件投影', () => {
  it('proto 事件不暴露 native session id', () => {
    const event: EventEnvelope = {
      seq: 7,
      sessionId: '1',
      type: 'user',
      payload: { type: 'user' },
      createdAt: 1,
      rowKind: 'line',
      nativeSessionId: 'native-secret',
      provider: 'anthropic',
    };
    const proto = toProtoEvent(event);
    expect('nativeSessionId' in proto).toBe(false);
    const serialized = JSON.stringify(proto, (_key, value: unknown) =>
      typeof value === 'bigint' ? value.toString() : value,
    );
    expect(serialized).not.toContain('native-secret');
  });
});

describe('[events/session-updated-last-user-message] 会话快照序列化', () => {
  it('最后用户消息时间以 number 进入 JSON 载荷', () => {
    const session: SessionRecord = {
      id: '1',
      agentId: 'fake-agent',
      status: 'completed',
      title: 'hello',
      activeTurnId: null,
      createdAt: 100,
      updatedAt: 200,
      lastUserMessageAt: 123,
      endedAt: null,
    };
    const json = toProtoSessionJson(session);
    expect(json.lastUserMessageAt).toBe(123);
    expect(json.createdAt).toBe(100);
    expect(json.updatedAt).toBe(200);
    expect(() => JSON.stringify(json)).not.toThrow();
  });
});

describe('[session-git-status/list-sessions] 会话快照 Git 状态', () => {
  const session: SessionRecord = {
    id: '1',
    agentId: 'fake-agent',
    status: 'completed',
    title: 'hello',
    activeTurnId: null,
    createdAt: 100,
    updatedAt: 200,
    lastUserMessageAt: 123,
    endedAt: null,
  };

  it('toProtoSession 在可判定时携带 git_status', () => {
    const proto = toProtoSession(session, undefined, {
      state: 'uncommitted',
      branch: 'dev',
      changeCount: 2,
      commitCount: 0,
    });
    expect(proto.gitStatus?.state).toBe(SessionGitState.UNCOMMITTED);
    expect(proto.gitStatus?.branch).toBe('dev');
    expect(proto.gitStatus?.changeCount).toBe(2);
  });

  it('toProtoSession 在提供分支时携带 git_branch', () => {
    expect(toProtoSession(session, undefined, undefined, 'feature/x').gitBranch).toBe(
      'feature/x',
    );
    expect(toProtoSession(session).gitBranch).toBeUndefined();
    expect(toProtoSession(session, undefined, undefined, '').gitBranch).toBeUndefined();
  });
});

describe('[session-git-status/event-payload-omits-status] 事件载荷省略运行时状态', () => {
  it('toProtoSessionJson 不携带运行时 Git 状态', () => {
    const session: SessionRecord = {
      id: '1',
      agentId: 'fake-agent',
      status: 'completed',
      title: 'hello',
      activeTurnId: null,
      createdAt: 100,
      updatedAt: 200,
      lastUserMessageAt: 123,
      endedAt: null,
    };
    const json = toProtoSessionJson(session);
    expect(json.gitStatus).toBeUndefined();
    expect(json.gitBranch).toBeUndefined();
  });
});

describe('[codex-agent-adapter/model-catalog-effort-levels] 扩展 effort 枚举映射', () => {
  it('低/中/高与 Codex 扩展等级在 proto 与核心之间往返', () => {
    const levels = [
      ['low', EffortLevel.LOW],
      ['medium', EffortLevel.MEDIUM],
      ['high', EffortLevel.HIGH],
      ['xhigh', EffortLevel.XHIGH],
      ['max', EffortLevel.MAX],
      ['ultra', EffortLevel.ULTRA],
      ['persistent', EffortLevel.PERSISTENT],
    ] as const;
    for (const [core, proto] of levels) {
      expect(toProtoEffort(core)).toBe(proto);
      expect(fromProtoEffort(proto)).toBe(core);
    }
    expect(fromProtoEffort(EffortLevel.UNSPECIFIED)).toBeUndefined();
  });
});
