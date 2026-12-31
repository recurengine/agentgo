import type {
  MobileEvent,
  MobileSession,
  MobileSessionChangesPage,
} from '@agentgo/core/mobile';
import {
  MemorySessionCacheStore,
  SessionCache,
  sessionCacheProfileKey,
} from '../session-cache';
import {
  listAllSessions,
  reconcileWorkspaceGit,
  pullSessionEvents,
  pullSessionEventsBefore,
  smallerEventPageSize,
  syncCatalog,
} from '../session-sync';

const profile = sessionCacheProfileKey('http://server', 'computer-1');

function session(id: string, updatedAt: number): MobileSession {
  return {
    id,
    agentId: 'fake-agent',
    status: 'completed',
    title: id,
    createdAt: 1,
    updatedAt,
    lastUserMessageAt: 1,
    lastSeq: 0,
  };
}

function event(sessionId: string, seq: number, type = 'turn.completed'): MobileEvent {
  return {
    seq,
    sessionId,
    type,
    payloadJson: '{}',
    createdAt: seq,
    rowKind: 'daemon',
  };
}

function storeWithCache(maxBytes?: number): {
  store: MemorySessionCacheStore;
  cache: SessionCache;
} {
  const store = new MemorySessionCacheStore();
  return { store, cache: new SessionCache(store, maxBytes) };
}

describe('session cache', () => {
  it('[mobile-remote-access/cache-first-list] 合并会话快照与删除墓碑', async () => {
    const { cache } = storeWithCache();
    await cache.applySessionChanges(
      profile,
      [
        { kind: 'session', changedAt: 10, session: session('a', 10) },
        { kind: 'session', changedAt: 11, session: session('b', 11) },
      ],
      { afterUpdatedAt: 11, afterSessionId: 'b', storeEpoch: 'epoch-1' },
    );
    expect((await cache.loadSessions(profile)).map((item) => item.id)).toEqual(['a', 'b']);
    await cache.applySessionChanges(
      profile,
      [{ kind: 'deletion', changedAt: 12, sessionId: 'a', deletedAt: 12 }],
      { afterUpdatedAt: 12, afterSessionId: 'a', storeEpoch: 'epoch-1' },
    );
    expect((await cache.loadSessions(profile)).map((item) => item.id)).toEqual(['b']);
  });

  it('[mobile-remote-access/cache-first-session] 事件追加、游标与替换', async () => {
    const { cache } = storeWithCache();
    await cache.appendEvents(profile, 'a', [event('a', 1), event('a', 2)], 2, 1);
    const loaded = await cache.loadEvents(profile, 'a');
    expect(loaded.events.map((item) => item.seq)).toEqual([1, 2]);
    expect(loaded.lastSeq).toBe(2);
    expect(loaded.firstSeq).toBe(1);
    await cache.appendEvents(profile, 'a', [], 5, 0);
    const appended = await cache.loadEvents(profile, 'a');
    expect(appended.lastSeq).toBe(5);
    expect(appended.firstSeq).toBe(1);
    await cache.replaceEvents(profile, 'a', [event('a', 3)], 3, 3);
    const replaced = await cache.loadEvents(profile, 'a');
    expect(replaced.events.map((item) => item.seq)).toEqual([3]);
    expect(replaced.lastSeq).toBe(3);
    expect(replaced.firstSeq).toBe(3);
    await cache.deleteEvents(profile, 'a');
    expect(await cache.loadEvents(profile, 'a')).toEqual({
      events: [],
      lastSeq: 0,
      firstSeq: 0,
    });
  });

  it('分页读取缓存事件与全量读取等价', async () => {
    const { cache } = storeWithCache();
    const events = [1, 2, 3, 4, 5].map((seq) => event('a', seq));
    await cache.appendEvents(profile, 'a', events, 5, 1);
    const first = await cache.loadEventsPage(profile, 'a', 0, 2);
    expect(first.events.map((item) => item.seq)).toEqual([1, 2]);
    expect(first.lastSeq).toBe(5);
    const second = await cache.loadEventsPage(profile, 'a', 2, 2);
    expect(second.events.map((item) => item.seq)).toEqual([3, 4]);
    const third = await cache.loadEventsPage(profile, 'a', 4, 10);
    expect(third.events.map((item) => item.seq)).toEqual([5]);
    expect((await cache.loadEventsPage(profile, 'a', 5, 10)).events).toEqual([]);
    const all = await cache.loadEvents(profile, 'a');
    expect([...first.events, ...second.events, ...third.events]).toEqual(all.events);
  });

  it('[mobile-remote-access/cache-isolation] 不同 profile 隔离', async () => {
    const { cache } = storeWithCache();
    const other = sessionCacheProfileKey('http://other', 'computer-2');
    await cache.applySessionChanges(
      profile,
      [{ kind: 'session', changedAt: 1, session: session('a', 1) }],
      { afterUpdatedAt: 1, afterSessionId: 'a', storeEpoch: 'e1' },
    );
    await cache.appendEvents(profile, 'a', [event('a', 1)], 1, 1);
    expect(await cache.loadSessions(other)).toEqual([]);
    expect(await cache.loadEvents(other, 'a')).toEqual({
      events: [],
      lastSeq: 0,
      firstSeq: 0,
    });
  });

  it('[mobile-remote-access/cache-lru-eviction] 超预算整会话淘汰且跳过 pin', async () => {
    const { store, cache } = storeWithCache(120);
    await cache.appendEvents(profile, 'old', [event('old', 1)], 1, 1);
    await cache.appendEvents(profile, 'pinned', [event('pinned', 1)], 1, 1);
    await store.touchSession(profile, 'old', 100);
    await store.touchSession(profile, 'pinned', 200);
    cache.pinSession(profile, 'pinned');
    await cache.enforceBudget(profile);
    expect((await cache.loadEvents(profile, 'old')).events).toHaveLength(0);
    expect((await cache.loadEvents(profile, 'pinned')).events).toHaveLength(1);
  });

  it('store epoch 独立于目录游标保存', async () => {
    const { cache } = storeWithCache();
    await cache.saveStoreEpoch(profile, 'epoch-1');
    expect(await cache.loadSyncMeta(profile)).toEqual({ storeEpoch: 'epoch-1' });
    await cache.applySessionChanges(profile, [], {
      afterUpdatedAt: 5,
      afterSessionId: 's',
      storeEpoch: 'epoch-1',
    });
    await cache.saveStoreEpoch(profile, 'epoch-2');
    expect(await cache.loadSyncMeta(profile)).toEqual({
      afterUpdatedAt: 5,
      afterSessionId: 's',
      storeEpoch: 'epoch-2',
    });
  });
});

describe('[mobile-remote-access/catalog-incremental] syncCatalog', () => {
  it('按游标分页合并并保存下一页游标', async () => {
    const { cache } = storeWithCache();
    const calls: Array<{ afterUpdatedAt?: number; afterSessionId?: string }> = [];
    const pages: MobileSessionChangesPage[] = [
      {
        changes: [{ kind: 'session', changedAt: 10, session: session('a', 10) }],
        hasMore: true,
        nextUpdatedAt: 10,
        nextSessionId: 'a',
        storeEpoch: 'e1',
      },
      {
        changes: [{ kind: 'session', changedAt: 11, session: session('b', 11) }],
        hasMore: false,
        nextUpdatedAt: 11,
        nextSessionId: 'b',
        storeEpoch: 'e1',
      },
    ];
    const relay = {
      listSessionChanges: async (params: {
        afterUpdatedAt?: number;
        afterSessionId?: string;
        limit?: number;
      }) => {
        calls.push(params);
        return pages[calls.length - 1]!;
      },
    };
    const sessions = await syncCatalog(relay, cache, profile);
    expect(sessions.map((item) => item.id)).toEqual(['a', 'b']);
    expect(calls[1]).toMatchObject({ afterUpdatedAt: 10, afterSessionId: 'a' });
    expect(await cache.loadSyncMeta(profile)).toEqual({
      afterUpdatedAt: 11,
      afterSessionId: 'b',
      storeEpoch: 'e1',
    });
  });

  it('一个会话带回新 Git 状态时同步写入同工作区的其他本地会话', async () => {
    const { cache } = storeWithCache();
    const dirty = {
      state: 'uncommitted' as const,
      branch: 'main',
      changeCount: 1,
      commitCount: 0,
    };
    const unmerged = {
      state: 'unmerged' as const,
      branch: 'main',
      changeCount: 0,
      commitCount: 2,
    };
    await cache.applySessionChanges(
      profile,
      [
        {
          kind: 'session',
          changedAt: 1,
          session: { ...session('a', 1), projectPath: '/repo', gitStatus: dirty, gitBranch: 'main' },
        },
        {
          kind: 'session',
          changedAt: 1,
          session: { ...session('b', 1), projectPath: '/repo', gitStatus: dirty, gitBranch: 'main' },
        },
        {
          kind: 'session',
          changedAt: 1,
          session: { ...session('c', 1), projectPath: '/repo-wt', gitStatus: dirty, gitBranch: 'main' },
        },
      ],
      { afterUpdatedAt: 1, afterSessionId: 'c', storeEpoch: 'e1' },
    );
    const relay = {
      listSessionChanges: async () => ({
        changes: [
          {
            kind: 'session' as const,
            changedAt: 2,
            session: {
              ...session('a', 2),
              projectPath: '/repo',
              gitStatus: unmerged,
              gitBranch: 'main',
            },
          },
        ],
        hasMore: false,
        nextUpdatedAt: 2,
        nextSessionId: 'a',
        storeEpoch: 'e1',
      }),
    };
    const sessions = await syncCatalog(relay, cache, profile);
    expect(sessions.find((item) => item.id === 'a')?.gitStatus?.state).toBe('unmerged');
    expect(sessions.find((item) => item.id === 'b')?.gitStatus?.state).toBe('unmerged');
    expect(sessions.find((item) => item.id === 'c')?.gitStatus?.state).toBe('uncommitted');
  });

  it('[mobile-remote-access/catalog-store-epoch-reset] epoch 变化清空缓存重来', async () => {
    const { cache } = storeWithCache();
    await cache.applySessionChanges(
      profile,
      [{ kind: 'session', changedAt: 1, session: session('stale', 1) }],
      { afterUpdatedAt: 1, afterSessionId: 'stale', storeEpoch: 'e1' },
    );
    let calls = 0;
    const relay = {
      listSessionChanges: async () => {
        calls += 1;
        return calls === 1
          ? {
              changes: [],
              hasMore: false,
              storeEpoch: 'e2',
            }
          : {
              changes: [{ kind: 'session' as const, changedAt: 2, session: session('new', 2) }],
              hasMore: false,
              nextUpdatedAt: 2,
              nextSessionId: 'new',
              storeEpoch: 'e2',
            };
      },
    };
    const sessions = await syncCatalog(relay, cache, profile);
    expect(sessions.map((item) => item.id)).toEqual(['new']);
  });
});

describe('[mobile-remote-access/workspace-git-conflict] reconcileWorkspaceGit', () => {
  it('旧缓存同工作区状态冲突时取一次权威结果并写回整组', async () => {
    const { cache } = storeWithCache();
    const dirty = { state: 'uncommitted' as const, branch: 'main', changeCount: 1, commitCount: 0 };
    const unmerged = { state: 'unmerged' as const, branch: 'main', changeCount: 0, commitCount: 1 };
    const a = { ...session('a', 2), projectPath: '/repo', gitStatus: unmerged, gitBranch: 'main' };
    const b = { ...session('b', 1), projectPath: '/repo', gitStatus: dirty, gitBranch: 'main' };
    await cache.applySessionChanges(
      profile,
      [
        { kind: 'session', changedAt: 2, session: a },
        { kind: 'session', changedAt: 1, session: b },
      ],
      { afterUpdatedAt: 2, afterSessionId: 'a', storeEpoch: 'e1' },
    );
    const calls: string[] = [];
    const relay = {
      request: async <T,>(_method: string, params: Record<string, unknown> = {}) => {
        calls.push(String(params.sessionId));
        return { session: a } as T;
      },
    };
    const sessions = await reconcileWorkspaceGit(relay, cache, profile, [a, b]);
    expect(calls).toEqual(['a']);
    expect(sessions.find((item) => item.id === 'b')?.gitStatus?.state).toBe('unmerged');

    const before = calls.length;
    await reconcileWorkspaceGit(relay, cache, profile, sessions);
    expect(calls).toHaveLength(before);
  });
});

describe('[mobile-remote-access/catalog-pagination] listAllSessions', () => {
  it('按游标逐页取完且不重复', async () => {
    const calls: Array<Record<string, unknown>> = [];
    const relay = {
      request: async <T,>(_method: string, params: Record<string, unknown> = {}) => {
        calls.push(params);
        return (
          calls.length === 1
            ? {
                sessions: [session('a', 3)],
                hasMore: true,
                nextUpdatedAt: 2,
                nextSessionId: 'a',
              }
            : { sessions: [session('b', 2), session('a', 2)], hasMore: false }
        ) as T;
      },
    };
    const sessions = await listAllSessions(relay);
    expect(sessions.map((item) => item.id)).toEqual(['a', 'b']);
    expect(calls).toEqual([{}, { beforeUpdatedAt: 2, beforeSessionId: 'a' }]);
  });
});

describe('[mobile-remote-access/notice-coalesced] pullSessionEvents', () => {
  it('单页事件数保持有界，避免超大 transcript 的单页响应压垮中继', async () => {
    const { cache } = storeWithCache();
    const limits: Array<number | undefined> = [];
    const relay = {
      listSessionEvents: async (
        _sessionId: string,
        params: { afterSeq?: number; limit?: number } = {},
      ) => {
        limits.push(params.limit);
        return {
          events: [event('a', (params.afterSeq ?? 0) + 1)],
          lastSeq: 3,
          firstSeq: 1,
        };
      },
    };
    const cursor = await pullSessionEvents(relay, cache, profile, 'a', 0, 3);
    expect(cursor).toBe(3);
    expect(limits.length).toBeGreaterThan(1);
    for (const limit of limits) expect(limit ?? 0).toBeLessThanOrEqual(50);
  });

  it('分页拉取到目标，空页推进游标', async () => {
    const { cache } = storeWithCache();
    const delivered: MobileEvent[] = [];
    const pages = [
      { events: [event('a', 1), event('a', 2)], lastSeq: 4, firstSeq: 1 },
      { events: [event('a', 4)], lastSeq: 4, firstSeq: 1 },
    ];
    const relay = {
      listSessionEvents: async (
        _sessionId: string,
        params: { afterSeq?: number } = {},
      ) => {
        if ((params.afterSeq ?? 0) === 0) return pages[0]!;
        if (params.afterSeq === 2) return pages[1]!;
        return { events: [], lastSeq: 9, firstSeq: 1 };
      },
    };
    const cursor = await pullSessionEvents(relay, cache, profile, 'a', 0, 4, {
      onEvents: (events) => {
        delivered.push(...events);
      },
    });
    expect(cursor).toBe(4);
    expect(delivered.map((item) => item.seq)).toEqual([1, 2, 4]);
    expect(await cache.loadEvents(profile, 'a')).toMatchObject({
      lastSeq: 4,
      firstSeq: 1,
    });

    const advanced = await pullSessionEvents(relay, cache, profile, 'a', 4, 9);
    expect(advanced).toBe(9);
    expect(await cache.loadEvents(profile, 'a')).toMatchObject({
      lastSeq: 9,
      firstSeq: 1,
    });
  });

  it('[mobile-remote-access/event-page-budget] 无缓存路径同样使用有界自适应分页', async () => {
    const delivered: number[] = [];
    const limits: number[] = [];
    const relay = {
      listSessionEvents: async (
        _sessionId: string,
        params: { afterSeq?: number; limit?: number } = {},
      ) => {
        limits.push(params.limit ?? 0);
        const seq = (params.afterSeq ?? 0) + 1;
        return {
          events: [event('a', seq)],
          lastSeq: 3,
          firstSeq: 1,
        };
      },
    };
    const cursor = await pullSessionEvents(relay, null, null, 'a', 0, 3, {
      onEvents: (events) => {
        delivered.push(...events.map((item) => item.seq));
      },
    });
    expect(cursor).toBe(3);
    expect(delivered).toEqual([1, 2, 3]);
    expect(limits.length).toBe(3);
    for (const limit of limits) {
      expect(limit).toBeGreaterThan(0);
      expect(limit).toBeLessThanOrEqual(50);
    }
  });

  it('离开会话页后不再拉取或写入后续分页', async () => {
    const { cache } = storeWithCache();
    const cursors: number[] = [];
    const relay = {
      listSessionEvents: async (
        _sessionId: string,
        params: { afterSeq?: number } = {},
      ) => {
        const afterSeq = params.afterSeq ?? 0;
        cursors.push(afterSeq);
        return { events: [event('a', afterSeq + 1)], lastSeq: 4, firstSeq: 1 };
      },
    };
    let active = true;
    const cursor = await pullSessionEvents(relay, cache, profile, 'a', 0, 4, {
      onEvents: () => {
        active = false;
      },
      shouldContinue: () => active,
    });
    expect(cursor).toBe(1);
    expect(cursors).toEqual([0]);
    expect((await cache.loadEvents(profile, 'a')).lastSeq).toBe(1);
  });
});

describe('[mobile-remote-access/scroll-back-history] pullSessionEventsBefore', () => {
  it('单次请求反向页，缓存高水位只取已存最大 seq', async () => {
    const { cache } = storeWithCache();
    await cache.appendEvents(profile, 'a', [event('a', 10)], 10, 0);
    const calls: Array<{ beforeSeq?: number; limit?: number }> = [];
    const relay = {
      listSessionEvents: async (
        _sessionId: string,
        params: { beforeSeq?: number; limit?: number } = {},
      ) => {
        calls.push({ ...params });
        return {
          events: [event('a', 8), event('a', 9)],
          lastSeq: 12,
          firstSeq: 1,
        };
      },
    };
    const page = await pullSessionEventsBefore(relay, cache, profile, 'a', 10, {
      localLastSeq: 10,
    });
    expect(calls).toEqual([{ beforeSeq: 10, limit: 20 }]);
    expect(page.events.map((item) => item.seq)).toEqual([8, 9]);
    expect(page.firstSeq).toBe(1);
    expect(page.lastSeq).toBe(12);
    const cached = await cache.loadEvents(profile, 'a');
    expect(cached.events.map((item) => item.seq)).toEqual([8, 9, 10]);
    expect(cached.lastSeq).toBe(10);
    expect(cached.firstSeq).toBe(1);
  });

  it('replaceCache 用最新页替换陈旧缓存窗口', async () => {
    const { cache } = storeWithCache();
    await cache.appendEvents(profile, 'a', [event('a', 1), event('a', 2)], 2, 0);
    const relay = {
      listSessionEvents: async () => ({
        events: [event('a', 8), event('a', 9)],
        lastSeq: 12,
        firstSeq: 1,
      }),
    };
    const page = await pullSessionEventsBefore(relay, cache, profile, 'a', 10, {
      replaceCache: true,
    });
    expect(page.events.map((item) => item.seq)).toEqual([8, 9]);
    const cached = await cache.loadEvents(profile, 'a');
    expect(cached.events.map((item) => item.seq)).toEqual([8, 9]);
    expect(cached.lastSeq).toBe(9);
    expect(cached.firstSeq).toBe(1);
  });

  it('[mobile-remote-access/cache-first-seq-persist] 空页响应记录最早游标且不推进高水位', async () => {
    const { cache } = storeWithCache();
    await cache.appendEvents(profile, 'a', [event('a', 10)], 10, 1);
    const relay = {
      listSessionEvents: async () => ({
        events: [],
        lastSeq: 12,
        firstSeq: 10,
      }),
    };
    await pullSessionEventsBefore(relay, cache, profile, 'a', 10, {
      localLastSeq: 10,
    });
    const cached = await cache.loadEvents(profile, 'a');
    expect(cached.events.map((item) => item.seq)).toEqual([10]);
    expect(cached.lastSeq).toBe(10);
    expect(cached.firstSeq).toBe(10);
  });

  it('页大小夹取在 1–50，并按字节自适应', async () => {
    const limits: number[] = [];
    const large = { ...event('a', 1), payloadJson: 'x'.repeat(3 * 1024 * 1024) };
    const relay = {
      listSessionEvents: async (
        _sessionId: string,
        params: { limit?: number } = {},
      ) => {
        limits.push(params.limit ?? 0);
        return { events: [large], lastSeq: 1, firstSeq: 1 };
      },
    };
    const clampedHigh = await pullSessionEventsBefore(relay, null, null, 'a', 10, {
      pageSize: 1_000,
    });
    expect(limits[0]).toBe(50);
    expect(clampedHigh.nextPageSize).toBe(25);
    const clampedLow = await pullSessionEventsBefore(relay, null, null, 'a', 10, {
      pageSize: 1,
    });
    expect(limits[1]).toBe(1);
    expect(clampedLow.nextPageSize).toBe(1);
  });

  it('失败后页大小减半，最小为 1', () => {
    expect(smallerEventPageSize(undefined)).toBe(10);
    expect(smallerEventPageSize(40)).toBe(20);
    expect(smallerEventPageSize(5)).toBe(2);
    expect(smallerEventPageSize(1)).toBe(1);
  });

  it('shouldContinue 为 false 时不写缓存', async () => {
    const { cache } = storeWithCache();
    const relay = {
      listSessionEvents: async () => ({
        events: [event('a', 1)],
        lastSeq: 5,
        firstSeq: 1,
      }),
    };
    const page = await pullSessionEventsBefore(relay, cache, profile, 'a', 10, {
      shouldContinue: () => false,
    });
    expect(page.events.map((item) => item.seq)).toEqual([1]);
    expect((await cache.loadEvents(profile, 'a')).events).toEqual([]);
  });
});

describe('[mobile-workspace/catalog-cache-isolation] 页面快照文档缓存', () => {
  it('读写、覆盖、删除并按 profile 隔离', async () => {
    const { cache } = storeWithCache();
    expect(await cache.loadDocument(profile, 'catalog.projects.v1')).toBeNull();

    await cache.saveDocument(profile, 'catalog.projects.v1', {
      projects: [{ id: 'p1' }],
    });
    expect(
      await cache.loadDocument<{ projects: Array<{ id: string }> }>(
        profile,
        'catalog.projects.v1',
      ),
    ).toEqual({ projects: [{ id: 'p1' }] });

    await cache.saveDocument(profile, 'catalog.projects.v1', { projects: [] });
    expect(
      await cache.loadDocument<{ projects: unknown[] }>(
        profile,
        'catalog.projects.v1',
      ),
    ).toEqual({ projects: [] });

    expect(
      await cache.loadDocument('http://other::c2', 'catalog.projects.v1'),
    ).toBeNull();
    await cache.deleteDocument(profile, 'catalog.projects.v1');
    expect(await cache.loadDocument(profile, 'catalog.projects.v1')).toBeNull();
  });

  it('resetProfile 清理文档，坏 JSON 视为未命中', async () => {
    const { store, cache } = storeWithCache();
    await cache.saveDocument(profile, 'catalog.providers.v1', {
      providers: [],
      officialSubscriptions: [],
    });
    await store.saveDocument(profile, 'catalog.broken.v1', '{not json');
    expect(await cache.loadDocument(profile, 'catalog.broken.v1')).toBeNull();

    await cache.resetProfile(profile);
    expect(await cache.loadDocument(profile, 'catalog.providers.v1')).toBeNull();
  });
});

describe('[mobile-workspace/session-git-refresh] 全量快照写回', () => {
  it('替换会话行、保留 gitStatus，且不推进目录同步游标', async () => {
    const { cache } = storeWithCache();
    await cache.applySessionChanges(
      profile,
      [{ kind: 'session', changedAt: 10, session: session('a', 10) }],
      { afterUpdatedAt: 10, afterSessionId: 'a', storeEpoch: 'epoch-1' },
    );
    const refreshed: MobileSession = {
      ...session('a', 10),
      title: 'Fresh',
      gitStatus: {
        state: 'unmerged',
        branch: 'feature/x',
        changeCount: 0,
        commitCount: 2,
      },
    };
    await cache.replaceSessionSnapshots(profile, [refreshed, session('b', 20)]);
    const sessions = await cache.loadSessions(profile);
    expect(sessions.map((item) => item.id).sort()).toEqual(['a', 'b']);
    expect(sessions.find((item) => item.id === 'a')?.title).toBe('Fresh');
    expect(sessions.find((item) => item.id === 'a')?.gitStatus?.state).toBe('unmerged');
    expect(await cache.loadSyncMeta(profile)).toEqual({
      afterUpdatedAt: 10,
      afterSessionId: 'a',
      storeEpoch: 'epoch-1',
    });
  });
});
