import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentEvent } from '@agentgo/provider';
import { FakeProviderAdapter } from '@agentgo/provider/testing';
import { SessionWorker } from './worker.js';

const scriptPath = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../tests/fixtures/fake-agent-cli/index.mjs',
);

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function setup(scenario: string, agentId = 'fake-agent') {
  const dir = await mkdtemp(join(tmpdir(), 'agentgo-worker-'));
  dirs.push(dir);
  const pidFile = join(dir, 'agent.pid');
  const adapter = new FakeProviderAdapter({
    agentId,
    scriptPath,
    scenario,
    env: { FAKE_AGENT_PID_FILE: pidFile },
  });
  const worker = new SessionWorker({
    adapter,
    sessionId: `session-${agentId}`,
    workspacePath: dir,
  });
  await worker.open();
  return { dir, pidFile, worker };
}

function collect(iterable: AsyncIterable<AgentEvent>) {
  const events: AgentEvent[] = [];
  const done = (async () => {
    for await (const event of iterable) events.push(event);
    return events;
  })();
  return { events, done };
}

async function waitFor(
  condition: () => boolean | Promise<boolean>,
  timeout = 5_000,
  interval = 10,
): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (await condition()) return;
    await new Promise((resolvePromise) => setTimeout(resolvePromise, interval));
  }
  throw new Error('waitFor timeout');
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function readPids(pidFile: string): Promise<{ pid: number; grandchildPid: number | null }> {
  return JSON.parse(await readFile(pidFile, 'utf8')) as {
    pid: number;
    grandchildPid: number | null;
  };
}

describe('[provider-adapters/normalized-events] 事件归一化', () => {
  it('happy 场景输出增量、usage 与完成事件', async () => {
    const { worker } = await setup('happy');
    try {
      const { done } = collect(
        worker.runTurn({
          sessionId: 'session-fake-agent',
          turnId: 'turn-1',
          agentId: 'fake-agent',
          modelRef: { providerId: 'fake', modelId: 'fake-model-a' },
          effort: 'medium',
          route: 'native',
          input: 'hello',
        }),
      );
      const events = await done;
      expect(events.map((event) => event.type)).toEqual([
        'delta',
        'delta',
        'usage',
        'completed',
      ]);
      expect(events.at(-1)).toEqual({ type: 'completed', text: 'hello world' });
    } finally {
      await worker.close();
    }
  });
});

describe('[provider-adapters/one-worker-per-session] 会话 worker 隔离', () => {
  it('两个 worker 各自只收到自己的事件', async () => {
    const first = await setup('happy', 'fake-agent');
    const second = await setup('happy', 'fake-agent-b');
    try {
      const one = collect(
        first.worker.runTurn({
          sessionId: 'session-fake-agent',
          turnId: 'turn-1',
          agentId: 'fake-agent',
          modelRef: { providerId: 'fake', modelId: 'fake-model-a' },
          effort: 'medium',
          route: 'native',
          input: 'one',
        }),
      );
      const two = collect(
        second.worker.runTurn({
          sessionId: 'session-fake-agent-b',
          turnId: 'turn-2',
          agentId: 'fake-agent-b',
          modelRef: { providerId: 'fake', modelId: 'fake-model-a' },
          effort: 'medium',
          route: 'native',
          input: 'two',
        }),
      );
      const [firstEvents, secondEvents] = await Promise.all([one.done, two.done]);
      expect(firstEvents.every((event) => event.type !== 'error')).toBe(true);
      expect(secondEvents.every((event) => event.type !== 'error')).toBe(true);
      expect(first.worker.sessionId).not.toBe(second.worker.sessionId);
    } finally {
      await first.worker.close();
      await second.worker.close();
    }
  });
});

describe('[provider-adapters/permission-correlation] 权限关联', () => {
  it('正确 requestId 的允许响应恢复并完成 turn', async () => {
    const { worker } = await setup('permission');
    try {
      const { events, done } = collect(
        worker.runTurn({
          sessionId: 'session-fake-agent',
          turnId: 'turn-permission',
          agentId: 'fake-agent',
          modelRef: { providerId: 'fake', modelId: 'fake-model-a' },
          effort: 'medium',
          route: 'native',
          input: 'need permission',
        }),
      );
      await waitFor(() => events.some((event) => event.type === 'permission_request'));
      const request = events.find((event) => event.type === 'permission_request');
      expect(request).toBeDefined();
      if (request?.type !== 'permission_request') return;
      await worker.respondPermission(request.requestId, true);
      const all = await done;
      expect(all.some((event) => event.type === 'completed')).toBe(true);
    } finally {
      await worker.close();
    }
  });
});

describe('[provider-adapters/stale-permission] 过期权限响应', () => {
  it('未知 requestId 被拒绝且不结束 turn', async () => {
    const { worker } = await setup('permission');
    try {
      const { events, done } = collect(
        worker.runTurn({
          sessionId: 'session-fake-agent',
          turnId: 'turn-stale',
          agentId: 'fake-agent',
          modelRef: { providerId: 'fake', modelId: 'fake-model-a' },
          effort: 'medium',
          route: 'native',
          input: 'need permission',
        }),
      );
      await waitFor(() => events.some((event) => event.type === 'permission_request'));
      await worker.respondPermission('unknown-request', true);
      await waitFor(() => events.some((event) => event.type === 'error'));
      const request = events.find((event) => event.type === 'permission_request');
      if (request?.type === 'permission_request') {
        await worker.respondPermission(request.requestId, true);
      }
      await done;
      expect(events.some((event) => event.type === 'error')).toBe(true);
    } finally {
      await worker.close();
    }
  });
});

describe('[provider-adapters/interrupt-cleanup] 中断清理进程树', () => {
  it('中断后 worker 与孙进程退出', async () => {
    const { worker, pidFile } = await setup('orphan');
    try {
      const { events, done } = collect(
        worker.runTurn({
          sessionId: 'session-fake-agent',
          turnId: 'turn-orphan',
          agentId: 'fake-agent',
          modelRef: { providerId: 'fake', modelId: 'fake-model-a' },
          effort: 'medium',
          route: 'native',
          input: 'orphan',
        }),
      );
      await waitFor(() => events.length > 0);
      const pids = await readPids(pidFile);
      await worker.interrupt();
      await done.catch(() => undefined);
      await waitFor(() => !isAlive(pids.pid) && (pids.grandchildPid === null || !isAlive(pids.grandchildPid)));
    } finally {
      await worker.close();
    }
  });
});

describe('[provider-adapters/crash-recovery] 崩溃不破坏会话一致性', () => {
  it('崩溃场景产生错误事件并结束 turn', async () => {
    const { worker } = await setup('crash');
    try {
      const { done } = collect(
        worker.runTurn({
          sessionId: 'session-fake-agent',
          turnId: 'turn-crash',
          agentId: 'fake-agent',
          modelRef: { providerId: 'fake', modelId: 'fake-model-a' },
          effort: 'medium',
          route: 'native',
          input: 'crash',
        }),
      );
      const events = await done;
      expect(events.some((event) => event.type === 'error')).toBe(true);
    } finally {
      await worker.close();
    }
  });
});

describe('[provider-adapters/command-list] 命令目录透传', () => {
  const query = {
    modelRef: { providerId: 'fake', modelId: 'default' },
    effort: 'medium' as const,
  };

  it('returns unsupported when the adapter does not implement listCommands', async () => {
    const { worker } = await setup('happy');
    const plain = Object.assign(Object.create(null), {
      describe: () => worker.descriptor,
      transcriptSource: () => worker.transcriptSource(),
      openSession: async () => undefined,
      startTurn: async function* () {
        yield* [] as AgentEvent[];
      },
      switchModel: async () => ({ ok: true as const }),
      health: async () => ({ ok: true }),
      respondPermission: async () => undefined,
      interrupt: async () => undefined,
      close: async () => undefined,
    });
    const bare = new SessionWorker({
      adapter: plain,
      sessionId: 'session-bare',
      workspacePath: process.cwd(),
    });
    await bare.open();
    try {
      expect(await bare.listCommands(query)).toEqual({
        commands: [],
        state: 'unsupported',
        code: 'commands_unsupported',
      });
    } finally {
      await bare.close();
    }
  });

  it('passes commands through when the adapter supports them', async () => {
    const { worker } = await setup('commands');
    try {
      const result = await worker.listCommands(query);
      expect(result.state).toBe('ready');
      expect(result.commands.map((command) => command.name)).toEqual([
        'fake-agent-review',
        'fake-agent-test',
      ]);
    } finally {
      await worker.close();
    }
  });

  it('returns unavailable before the worker is open', async () => {
    const adapter = new FakeProviderAdapter({
      agentId: 'fake-agent',
      scriptPath,
      scenario: 'commands',
    });
    const worker = new SessionWorker({
      adapter,
      sessionId: 'session-closed',
      workspacePath: process.cwd(),
    });
    expect(await worker.listCommands(query)).toEqual({
      commands: [],
      state: 'unavailable',
      code: 'worker_not_open',
    });
  });
});
