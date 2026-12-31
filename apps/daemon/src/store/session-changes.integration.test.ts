import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  openDatabaseAt,
  SessionRepository,
  type SessionRecord,
} from './index.js';

const dirs: string[] = [];

async function repo() {
  const dir = await mkdtemp(join(tmpdir(), 'agentgo-session-changes-'));
  dirs.push(dir);
  const db = openDatabaseAt(join(dir, 'state.db'));
  return { db, repository: new SessionRepository(db) };
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function session(
  title: string,
  updatedAt: number,
  projectId?: string,
): Omit<SessionRecord, 'id'> {
  return {
    agentId: 'fake-agent',
    status: 'completed',
    title,
    activeTurnId: null,
    createdAt: 1,
    updatedAt,
    lastUserMessageAt: 1,
    endedAt: null,
    ...(projectId === undefined ? {} : { projectId }),
  };
}

describe('[daemon/catalog-change-monotonic] 会话目录游标', () => {
  it('按 (updated_at, id) 分页且同时间戳不丢项', async () => {
    const { repository } = await repo();
    const a = repository.create(session('a', 10));
    const b = repository.create(session('b', 10));
    const c = repository.create(session('c', 10));
    const first = repository.listChangedAfter(0, '', 2);
    expect(first.map((item) => item.id)).toEqual([a, b]);
    const second = repository.listChangedAfter(
      first.at(-1)!.updatedAt,
      first.at(-1)!.id,
      2,
    );
    expect(second.map((item) => item.id)).toEqual([c]);
    expect(repository.maxUpdatedAt()).toBe(10);
  });

  it('解除项目归属推进 updated_at', async () => {
    const { repository } = await repo();
    const a = repository.create(session('a', 10, '1'));
    repository.create(session('b', 11, '2'));
    expect(repository.clearProject('1', 20)).toBe(1);
    const changed = repository.listChangedAfter(19, '', 10);
    expect(changed.map((item) => item.id)).toEqual([a]);
    expect(changed[0]?.projectId).toBeUndefined();
    expect(changed[0]?.updatedAt).toBe(20);
  });
});

describe('[daemon/catalog-delete-tombstone] 删除墓碑', () => {
  it('按 (deleted_at, session_id) 分页并幂等更新', async () => {
    const { repository } = await repo();
    repository.recordTombstones(['2', '1'], 10);
    repository.recordTombstones(['1'], 12);
    const all = repository.listTombstonesAfter(0, '', 10);
    expect(all).toEqual([
      { sessionId: '2', deletedAt: 10 },
      { sessionId: '1', deletedAt: 12 },
    ]);
    expect(repository.listTombstonesAfter(10, '2', 10)).toEqual([
      { sessionId: '1', deletedAt: 12 },
    ]);
    expect(repository.maxTombstoneAt()).toBe(12);
  });
});
