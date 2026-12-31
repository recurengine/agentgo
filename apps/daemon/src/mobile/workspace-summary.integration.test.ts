import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import type { SessionManager } from '../sessions/index.js';
import { WorkspaceSummaryService, type WorkspaceSummary } from './workspace-summary.js';

const run = promisify(execFile);
const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function repo(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'agentgo-summary-'));
  dirs.push(dir);
  await run('git', ['init', '-b', 'main'], { cwd: dir });
  await run('git', ['config', 'user.email', 'e2e@example.com'], { cwd: dir });
  await run('git', ['config', 'user.name', 'E2E'], { cwd: dir });
  await writeFile(join(dir, 'tracked.txt'), 'one\n');
  await run('git', ['add', '.'], { cwd: dir });
  await run('git', ['commit', '-m', 'init'], { cwd: dir });
  return dir;
}

async function plain(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'agentgo-summary-plain-'));
  dirs.push(dir);
  return dir;
}

function fakeManager(workspaces: Map<string, string>): {
  manager: SessionManager;
  emit(sessionId: string): void;
} {
  const listeners = new Map<string, Set<() => void>>();
  const manager = {
    workspacePathFor(sessionId: string): string {
      const workspace = workspaces.get(sessionId);
      if (workspace === undefined) throw new Error(`session not found: ${sessionId}`);
      return workspace;
    },
    observeDurable(sessionId: string, listener: () => void): () => void {
      const set = listeners.get(sessionId) ?? new Set<() => void>();
      set.add(listener);
      listeners.set(sessionId, set);
      return () => {
        set.delete(listener);
      };
    },
  };
  return {
    manager: manager as unknown as SessionManager,
    emit(sessionId: string): void {
      for (const listener of listeners.get(sessionId) ?? []) listener();
    },
  };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(condition: () => boolean, timeout = 3_000): Promise<void> {
  const started = Date.now();
  while (!condition()) {
    if (Date.now() - started > timeout) throw new Error('timed out waiting for condition');
    await delay(20);
  }
}

interface Send {
  deviceId: string;
  sessionId: string;
  summary: WorkspaceSummary;
}

describe('[mobile-workspace/workspace-summary-push] 工作区摘要推送', () => {
  it('订阅即推，事件后去抖推送，revision 不变不重复推送', async () => {
    const dir = await repo();
    await writeFile(join(dir, 'new.txt'), 'new\n');
    const fake = fakeManager(new Map([['s1', dir]]));
    const sends: Send[] = [];
    const service = new WorkspaceSummaryService(fake.manager, (deviceId, sessionId, summary) => {
      sends.push({ deviceId, sessionId, summary });
    });

    service.addSubscriber('phone', 's1');
    await waitFor(() => sends.length === 1);
    expect(sends[0]?.deviceId).toBe('phone');
    expect(sends[0]?.sessionId).toBe('s1');
    expect(sends[0]?.summary.changesCount).toBe(1);
    expect(sends[0]?.summary.revision).toMatch(/^mw1:/);

    const firstRevision = sends[0]?.summary.revision;
    await writeFile(join(dir, 'new.txt'), 'changed\n');
    fake.emit('s1');
    await waitFor(() => sends.length === 2);
    expect(sends[1]?.summary.revision).not.toBe(firstRevision);

    fake.emit('s1');
    await delay(700);
    expect(sends).toHaveLength(2);
    service.dispose();
  });

  it('同一 workspace 的多个会话共享探测并分别推送', async () => {
    const dir = await repo();
    await writeFile(join(dir, 'new.txt'), 'new\n');
    const fake = fakeManager(
      new Map([
        ['s1', dir],
        ['s2', dir],
      ]),
    );
    const sends: Send[] = [];
    const service = new WorkspaceSummaryService(fake.manager, (deviceId, sessionId, summary) => {
      sends.push({ deviceId, sessionId, summary });
    });

    service.addSubscriber('phone-a', 's1');
    service.addSubscriber('phone-b', 's2');
    await waitFor(() => sends.length === 2);
    expect(new Set(sends.map((send) => send.sessionId))).toEqual(new Set(['s1', 's2']));

    await writeFile(join(dir, 'new.txt'), 'again\n');
    fake.emit('s1');
    await waitFor(() => sends.length === 4);
    expect(new Set(sends.slice(2).map((send) => send.sessionId))).toEqual(
      new Set(['s1', 's2']),
    );
    service.dispose();
  });

  it('非 git 工作区推送诊断错误且不重复', async () => {
    const dir = await plain();
    const fake = fakeManager(new Map([['s1', dir]]));
    const sends: Send[] = [];
    const service = new WorkspaceSummaryService(fake.manager, (deviceId, sessionId, summary) => {
      sends.push({ deviceId, sessionId, summary });
    });

    service.addSubscriber('phone', 's1');
    await waitFor(() => sends.length === 1);
    expect(sends[0]?.summary.changesCount).toBe(0);
    expect(sends[0]?.summary.revision).toBe('');
    expect(sends[0]?.summary.error).toMatch(/not a git repository/);

    fake.emit('s1');
    await delay(700);
    expect(sends).toHaveLength(1);
    service.dispose();
  });

  it('取消订阅后不再推送', async () => {
    const dir = await repo();
    const fake = fakeManager(new Map([['s1', dir]]));
    const sends: Send[] = [];
    const service = new WorkspaceSummaryService(fake.manager, (deviceId, sessionId, summary) => {
      sends.push({ deviceId, sessionId, summary });
    });

    service.addSubscriber('phone', 's1');
    await waitFor(() => sends.length === 1);
    service.removeSubscriber('phone', 's1');
    await writeFile(join(dir, 'tracked.txt'), 'one\ntwo\n');
    fake.emit('s1');
    await delay(700);
    expect(sends).toHaveLength(1);
    service.dispose();
  });
});
