import { describe, expect, it } from 'vitest';
import {
  canStartTurn,
  canSwitchAgent,
  createSessionState,
  resolveStartTurn,
  transition,
} from './state-machine.js';

describe('[session-chat/one-turn-at-a-time] 单会话单 in-flight turn', () => {
  it('idle 会话允许启动 turn，进入 running', () => {
    const state = createSessionState('s1', 'fake-agent');
    const result = transition(state, { type: 'startTurn', turnId: 't1', clientTurnId: 'c1' });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.state.status).toBe('running');
      expect(result.state.activeTurnId).toBe('t1');
    }
  });

  it('running 或 blocked 时拒绝新 turn', () => {
    const running = { ...createSessionState('s1', 'a'), status: 'running' as const, activeTurnId: 't1' };
    const blocked = { ...running, status: 'pending' as const };
    expect(canStartTurn(running)).toBe(false);
    expect(canStartTurn(blocked)).toBe(false);
    expect(transition(running, { type: 'startTurn', turnId: 't2', clientTurnId: 'c2' }).ok).toBe(
      false,
    );
    expect(transition(blocked, { type: 'startTurn', turnId: 't2', clientTurnId: 'c2' }).ok).toBe(
      false,
    );
  });

  it('相同 clientTurnId 返回已有 turn，不创建第二个', () => {
    const state = {
      ...createSessionState('s1', 'a'),
      status: 'running' as const,
      activeTurnId: 't1',
    };
    const result = resolveStartTurn(state, 'c1', 't1');
    expect(result).toEqual({ ok: true, existingTurnId: 't1' });
  });
});

describe('[session-chat/permission-*] 权限阻塞与恢复', () => {
  it('running 收到权限请求进入 blocked，响应后回到 running', () => {
    const running = {
      ...createSessionState('s1', 'a'),
      status: 'running' as const,
      activeTurnId: 't1',
    };
    const blocked = transition(running, { type: 'permissionRequested' });
    expect(blocked.ok).toBe(true);
    if (!blocked.ok) return;
    expect(blocked.state.status).toBe('pending');
    const resumed = transition(blocked.state, { type: 'permissionResolved' });
    expect(resumed.ok).toBe(true);
    if (resumed.ok) expect(resumed.state.status).toBe('running');
  });

  it('非 running 状态不接受权限请求', () => {
    const idle = createSessionState('s1', 'a');
    expect(transition(idle, { type: 'permissionRequested' }).ok).toBe(false);
  });
});

describe('[session-chat/interrupt-turn] 中断回到 idle', () => {
  it.each(['running', 'pending'] as const)('%s 状态中断后回到 idle', (status) => {
    const state = { ...createSessionState('s1', 'a'), status, activeTurnId: 't1' };
    const result = transition(state, { type: 'interrupt' });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.state.status).toBe('completed');
      expect(result.state.activeTurnId).toBeNull();
    }
  });

  it('idle 状态没有可中断的 turn', () => {
    const state = createSessionState('s1', 'a');
    expect(transition(state, { type: 'interrupt' }).ok).toBe(false);
  });
});

describe('[session-chat/running-turn-blocks-agent-switch] 运行中拒绝切换 Agent', () => {
  it.each(['running', 'pending'] as const)('%s 状态拒绝切换', (status) => {
    const state = { ...createSessionState('s1', 'a'), status, activeTurnId: 't1' };
    expect(canSwitchAgent(state)).toBe(false);
    const result = transition(state, { type: 'switchAgent', agentId: 'b' });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('turn_in_progress');
  });
});

describe('[session-chat/idle-agent-switch-preserves-history] 空闲切换保留历史', () => {
  it('idle 切换 Agent，会话状态保持不变', () => {
    const state = createSessionState('s1', 'a');
    const result = transition(state, { type: 'switchAgent', agentId: 'b' });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.state.agentId).toBe('b');
      expect(result.state.status).toBe('completed');
      expect(result.state.activeTurnId).toBeNull();
    }
  });
});

describe('resolveStartTurn 与边界转移', () => {
  it('ended 会话拒绝启动 turn', () => {
    const ended = { ...createSessionState('s1', 'a'), status: 'ended' as const };
    expect(resolveStartTurn(ended, 'c1', undefined)).toEqual({
      ok: false,
      reason: 'session_ended',
    });
  });

  it('running 会话拒绝启动 turn，空 clientTurnId 也拒绝', () => {
    const running = {
      ...createSessionState('s1', 'a'),
      status: 'running' as const,
      activeTurnId: 't1',
    };
    expect(resolveStartTurn(running, 'c2', undefined)).toEqual({
      ok: false,
      reason: 'turn_in_progress',
    });
    expect(resolveStartTurn(createSessionState('s1', 'a'), '', undefined)).toEqual({
      ok: false,
      reason: 'turn_in_progress',
    });
    expect(resolveStartTurn(createSessionState('s1', 'a'), 'c3', undefined)).toEqual({ ok: true });
  });

  it('非 blocked 状态不接受权限恢复', () => {
    const idle = createSessionState('s1', 'a');
    expect(transition(idle, { type: 'permissionResolved' }).ok).toBe(false);
  });

  it('ended 会话拒绝 turn 终态动作', () => {
    const ended = { ...createSessionState('s1', 'a'), status: 'ended' as const };
    for (const action of [
      { type: 'turnCompleted' as const },
      { type: 'turnFailed' as const },
      { type: 'turnCanceled' as const },
    ]) {
      const result = transition(ended, action);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toBe('session_ended');
    }
  });

  it('idle 状态没有可结束的 turn', () => {
    const idle = createSessionState('s1', 'a');
    expect(transition(idle, { type: 'turnCompleted' }).ok).toBe(false);
    expect(transition(idle, { type: 'turnFailed' }).ok).toBe(false);
    expect(transition(idle, { type: 'turnCanceled' }).ok).toBe(false);
  });

  it('切换到同一个 Agent 是幂等的', () => {
    const idle = createSessionState('s1', 'a');
    const result = transition(idle, { type: 'switchAgent', agentId: 'a' });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.state).toBe(idle);
  });
});

describe('[session-chat/ended-is-terminal] ended 终态', () => {
  it('idle 可以结束，ended 后拒绝新 turn 与切换', () => {
    const idle = createSessionState('s1', 'a');
    const ended = transition(idle, { type: 'end' });
    expect(ended.ok).toBe(true);
    if (!ended.ok) return;
    expect(ended.state.status).toBe('ended');
    expect(transition(ended.state, { type: 'startTurn', turnId: 't', clientTurnId: 'c' }).ok).toBe(
      false,
    );
    expect(transition(ended.state, { type: 'switchAgent', agentId: 'b' }).ok).toBe(false);
    expect(transition(ended.state, { type: 'end' }).ok).toBe(false);
  });

  it('running 不能直接结束', () => {
    const running = {
      ...createSessionState('s1', 'a'),
      status: 'running' as const,
      activeTurnId: 't1',
    };
    const result = transition(running, { type: 'end' });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('session_not_completed');
  });
});

