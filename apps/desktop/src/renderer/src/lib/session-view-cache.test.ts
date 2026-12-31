import { describe, expect, it } from 'vitest';
import type { SessionViewState } from './session-store.js';
import { SessionViewCache } from './session-view-cache.js';

function state(sessionId: string): SessionViewState {
  return {
    sessionId,
    status: 'completed',
    items: [],
    permission: null,
    planApproval: null,
    streamingId: null,
    activeTurnId: null,
    activeTurnStartedAt: null,
    lastSeq: 1,
    notice: null,
    contextUsage: null,
    liveUsage: null,
    durableRows: [],
    optimisticUsers: [],
    liveByTurn: {},
    terminalTurns: [],
  };
}

describe('[desktop-chat/session-switch-cache-evict] 会话视图 LRU 缓存', () => {
  it('超过上限淘汰最久未使用会话，get 命中刷新顺序', () => {
    const cache = new SessionViewCache(3);
    cache.set('a', { state: state('a'), cursor: 1 });
    cache.set('b', { state: state('b'), cursor: 2 });
    cache.set('c', { state: state('c'), cursor: 3 });

    expect(cache.get('a')?.cursor).toBe(1);
    cache.set('d', { state: state('d'), cursor: 4 });

    expect(cache.size).toBe(3);
    expect(cache.get('b')).toBeUndefined();
    expect(cache.get('a')?.cursor).toBe(1);
    expect(cache.get('c')?.cursor).toBe(3);
    expect(cache.get('d')?.cursor).toBe(4);
  });

  it('拒绝保存 sessionId 不匹配的状态', () => {
    const cache = new SessionViewCache(2);
    cache.set('a', { state: state('other'), cursor: 1 });
    expect(cache.size).toBe(0);
    expect(cache.get('a')).toBeUndefined();
  });
});
