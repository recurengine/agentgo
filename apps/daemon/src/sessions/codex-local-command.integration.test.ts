import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { MemoryVault } from '@agentgo/core/testing';
import { buildDurableTranscript } from '@agentgo/core/transcript';
import { ProviderRegistry } from '@agentgo/provider';
import { CodexProviderAdapter } from '@agentgo/provider-codex';
import { closeDatabase, openDatabaseAt } from '../store/index.js';
import type { DaemonDatabase } from '../store/index.js';
import { SessionManager } from './index.js';

const fixturePath = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../../tests/fixtures/fake-codex-app-server/index.mjs',
);
const homes: string[] = [];
const dbs: DaemonDatabase[] = [];
const managers: SessionManager[] = [];

afterEach(async () => {
  await Promise.all(managers.splice(0).map((manager) => manager.shutdown()));
  for (const db of dbs.splice(0)) closeDatabase(db);
  await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })));
});

async function setup(
  options: { mode?: string; env?: Record<string, string> } = {},
): Promise<{
  manager: SessionManager;
  db: DaemonDatabase;
  home: string;
}> {
  const home = await mkdtemp(join(tmpdir(), 'agentgo-codex-local-command-'));
  homes.push(home);
  const db = openDatabaseAt(join(home, 'state.db'));
  dbs.push(db);
  const makeAdapter = (): CodexProviderAdapter =>
    new CodexProviderAdapter({
      home,
      command: process.execPath,
      args: [fixturePath],
      baseEnv: {
        PATH: process.env.PATH,
        FAKE_CODEX_MODE: options.mode ?? 'happy',
        FAKE_CODEX_REQUESTS_FILE: join(home, 'requests.jsonl'),
        CODEX_HOME: home,
        ...options.env,
      },
    });
  const registry = new ProviderRegistry();
  registry.register(makeAdapter().describe(), makeAdapter);
  const manager = new SessionManager({
    home,
    db,
    registry,
    vault: new MemoryVault(),
  });
  managers.push(manager);
  return { manager, db, home };
}

async function waitIdle(manager: SessionManager, sessionId: string): Promise<void> {
  for (let index = 0; index < 1_000; index += 1) {
    if (manager.getSession(sessionId).status === 'completed') return;
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 5));
  }
  throw new Error('session did not become idle');
}

describe('[session-chat/synth-local-command] Codex 本地命令投影', () => {
  it('writes a LocalCommand user row with its output', async () => {
    const { manager } = await setup();
    const session = await manager.createSession('codex');
    const { turn } = await manager.startTurn(session.id, 'c-1', '/pwd');
    await waitIdle(manager, session.id);

    const events = manager.listEvents(session.id, { afterSeq: 0, limit: 200 }).events;
    const items = buildDurableTranscript(events);
    const command = items.find((item) => item.type === 'user');
    expect(command).toMatchObject({
      text: '/pwd',
      localCommand: { name: 'pwd', output: manager.workspacePathFor(session.id) },
    });
    expect(manager.getSession(session.id).title ?? '').not.toContain('/pwd');
    expect(turn.id.length).toBeGreaterThan(0);
  });

  it('[session-chat/synth-local-command-error] projects an error without failing the turn', async () => {
    const { manager } = await setup();
    const session = await manager.createSession('codex');
    const { turn } = await manager.startTurn(session.id, 'c-1', '/compact extra');
    await waitIdle(manager, session.id);

    const events = manager.listEvents(session.id, { afterSeq: 0, limit: 200 }).events;
    const items = buildDurableTranscript(events);
    const command = items.find((item) => item.type === 'user');
    expect(command).toMatchObject({
      text: '/compact extra',
      localCommand: {
        name: 'compact',
        args: 'extra',
        isError: true,
        code: 'command_invalid_argument',
      },
    });
    const completed = events.find(
      (event) =>
        event.type === 'turn.completed' &&
        (event.payload as { turnId?: string }).turnId === turn.id,
    );
    expect(completed).toBeDefined();
  });
});

describe('[codex-adapter/subagent-thread-isolation] 子代理线程通知不结束会话', () => {
  it('子代理 turn 完成后会话保持 running，直到主 turn 完成', async () => {
    const { manager, home } = await setup({
      mode: 'subagent_thread',
      env: { FAKE_CODEX_SUBAGENT_GATE: '1' },
    });
    const session = await manager.createSession('codex');
    const iterator = manager.subscribeLive(session.id)[Symbol.asyncIterator]();
    const reachedMainDelta = (async () => {
      while (true) {
        const next = await iterator.next();
        if (next.done) throw new Error('live stream ended before main delta');
        const event = next.value;
        if (
          event.type === 'turn.delta' &&
          (event.payload as { text?: string }).text === 'still '
        ) {
          await iterator.return?.();
          return;
        }
      }
    })();
    const { turn } = await manager.startTurn(session.id, 'c-main', 'hello');
    await reachedMainDelta;

    expect(manager.getSession(session.id).status).toBe('running');
    const beforeRelease = manager.listEvents(session.id, { afterSeq: 0, limit: 200 }).events;
    expect(
      beforeRelease.some(
        (event) =>
          event.type === 'turn.completed' &&
          (event.payload as { turnId?: string }).turnId === turn.id,
      ),
    ).toBe(false);

    await writeFile(join(home, 'subagent-gate.release'), '1');
    await waitIdle(manager, session.id);

    const events = manager.listEvents(session.id, { afterSeq: 0, limit: 200 }).events;
    expect(
      events.some(
        (event) =>
          event.type === 'turn.completed' &&
          (event.payload as { turnId?: string }).turnId === turn.id,
      ),
    ).toBe(true);
    const texts = buildDurableTranscript(events).flatMap((item) =>
      item.type === 'user' || item.type === 'agentMessage' ? [item.text] : [],
    );
    expect(texts).toContain('hello worldstill working');
    expect(JSON.stringify(events)).not.toContain('subagent output');
    expect(JSON.stringify(events)).not.toContain('subagent failed');
    const completed = events.find(
      (event) =>
        event.type === 'turn.completed' &&
        (event.payload as { turnId?: string }).turnId === turn.id,
    );
    expect(completed?.payload).toMatchObject({
      usage: { inputTokens: 6, outputTokens: 4, requestCount: 2 },
    });
  });
});
