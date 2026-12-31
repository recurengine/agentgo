import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  closeDatabase,
  NativeContextRepository,
  NativeTranscriptCursorRepository,
  NativeTransferRepository,
  openDatabaseAt,
  SessionRepository,
} from './index.js';

const dirs: string[] = [];

async function tempDb() {
  const dir = await mkdtemp(join(tmpdir(), 'agentgo-native-ledger-'));
  dirs.push(dir);
  const db = openDatabaseAt(join(dir, 'state.db'));
  return { db };
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function seedSession(db: ReturnType<typeof openDatabaseAt>) {
  new SessionRepository(db).create({
    agentId: 'claude',
    status: 'completed',
    title: '',
    activeTurnId: null,
    createdAt: 1,
    updatedAt: 1,
    lastUserMessageAt: 1,
    endedAt: null,
  });
}

describe('native context ledger repositories', () => {
  it('upserts and advances a native context', async () => {
    const { db } = await tempDb();
    seedSession(db);
    const repo = new NativeContextRepository(db);
    const key = { sessionId: '1', agentId: 'claude', route: 'native' as const };
    repo.upsert({
      ...key,
      kind: 'claude-jsonl',
      agentVersion: '0.3.325',
      storageRoot: '/tmp/claude',
      workspacePath: '/work',
      state: 'empty',
      coveredThroughSeq: 0,
      createdAt: 1,
      updatedAt: 1,
    });
    expect(repo.get(key)).toMatchObject({ kind: 'claude-jsonl', state: 'empty' });

    repo.upsert({
      ...key,
      kind: 'claude-jsonl',
      nativeSessionId: 'native-1',
      agentVersion: '0.3.325',
      storageRoot: '/tmp/claude',
      workspacePath: '/work',
      state: 'seeding',
      coveredThroughSeq: 0,
      createdAt: 1,
      updatedAt: 2,
    });
    expect(repo.get(key)).toMatchObject({
      nativeSessionId: 'native-1',
      state: 'seeding',
    });

    repo.markCovered(key, 42, 'ready', 3);
    expect(repo.get(key)).toMatchObject({
      coveredThroughSeq: 42,
      state: 'ready',
    });

    repo.markState(key, 'stale', 4, 'resume_failed');
    expect(repo.get(key)).toMatchObject({ state: 'stale', lastError: 'resume_failed' });

    expect(repo.listForSession('1')).toHaveLength(1);
    repo.deleteForSession('1');
    expect(repo.get(key)).toBeNull();
    closeDatabase(db);
  });

  it('matches import sources after rebind and keeps provenance', async () => {
    const { db } = await tempDb();
    seedSession(db);
    const repo = new NativeContextRepository(db);
    const key = { sessionId: '1', agentId: 'claude', route: 'native' as const };
    repo.upsert({
      ...key,
      kind: 'claude-jsonl',
      sourceNativeSessionId: 'source-1',
      agentVersion: '',
      storageRoot: '/tmp/claude',
      workspacePath: '/work',
      state: 'empty',
      coveredThroughSeq: 0,
      createdAt: 1,
      updatedAt: 1,
    });
    expect(repo.findByNativeSessionId('claude', 'native', 'source-1')).toMatchObject({
      sessionId: '1',
      sourceNativeSessionId: 'source-1',
    });

    // First turn rebinds the ledger to a freshly created native session. The
    // upsert intentionally omits the source to prove the repository preserves
    // provenance across bind/rebind writes.
    repo.upsert({
      ...key,
      kind: 'claude-jsonl',
      nativeSessionId: 'native-new',
      agentVersion: '',
      storageRoot: '/tmp/claude',
      workspacePath: '/work',
      state: 'seeding',
      coveredThroughSeq: 0,
      createdAt: 1,
      updatedAt: 2,
    });
    expect(repo.findByNativeSessionId('claude', 'native', 'source-1')?.sessionId).toBe('1');
    expect(repo.findByNativeSessionId('claude', 'native', 'native-new')).toMatchObject({
      sessionId: '1',
      sourceNativeSessionId: 'source-1',
    });
    closeDatabase(db);
  });

  it('tracks unfinished transfers and commits them', async () => {
    const { db } = await tempDb();
    seedSession(db);
    const repo = new NativeTransferRepository(db);
    const t1 = repo.create({
      sessionId: '1',
      agentId: 'codex',
      route: 'native',
      sourceAgentId: 'claude',
      mode: 'full',
      strategy: 'native-inject',
      fromSeq: 0,
      toSeq: 12,
      status: 'transferring',
      marker: 'agentgo-context-transfer:t1',
      seedUuids: [],
      createdAt: 10,
      completedAt: null,
    });
    expect(repo.get(t1)).toMatchObject({ id: t1, status: 'transferring' });

    repo.markStatus(t1, 'committed', { completedAt: 11, seedUuids: ['u1', 'u2'] });
    expect(repo.get(t1)).toMatchObject({
      status: 'committed',
      seedUuids: ['u1', 'u2'],
      completedAt: 11,
    });
    closeDatabase(db);
  });

  it('persists transcript cursor offsets', async () => {
    const { db } = await tempDb();
    seedSession(db);
    const repo = new NativeTranscriptCursorRepository(db);
    const key = {
      sessionId: '1',
      agentId: 'claude',
      route: 'native' as const,
      path: '/tmp/claude/session.jsonl',
    };
    expect(repo.get(key)).toBeNull();
    repo.upsert({ ...key, offset: 100, size: 200, updatedAt: 1 });
    expect(repo.get(key)).toMatchObject({ offset: 100, size: 200 });
    repo.upsert({ ...key, offset: 220, size: 220, updatedAt: 2 });
    expect(repo.get(key)).toMatchObject({ offset: 220, size: 220 });
    repo.deleteForSession('1');
    expect(repo.get(key)).toBeNull();
    closeDatabase(db);
  });
});
