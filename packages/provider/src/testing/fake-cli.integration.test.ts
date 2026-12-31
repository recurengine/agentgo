import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentEvent } from '../types.js';
import { FakeProviderAdapter } from './fake-adapter.js';

const here = dirname(fileURLToPath(import.meta.url));
const scriptPath = resolve(here, '../../../../tests/fixtures/fake-agent-cli/index.mjs');
const transcriptDir = resolve(here, '../../../../tests/fixtures/transcripts');

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

interface TranscriptEvent {
  turn: number;
  seq: number;
  type: string;
  payload: Record<string, unknown>;
}

function normalize(events: AgentEvent[]): TranscriptEvent[] {
  return events.map((event, index) => {
    switch (event.type) {
      case 'delta':
        return { turn: 1, seq: index + 1, type: event.type, payload: { text: event.text } };
      case 'usage':
        return {
          turn: 1,
          seq: index + 1,
          type: event.type,
          payload: {
            ...(event.inputTokens === undefined ? {} : { inputTokens: event.inputTokens }),
            ...(event.outputTokens === undefined ? {} : { outputTokens: event.outputTokens }),
          },
        };
      case 'permission_request':
        return {
          turn: 1,
          seq: index + 1,
          type: event.type,
          payload: {
            requestId: event.requestId,
            kind: event.kind,
            detail: event.detail,
          },
        };
      case 'completed':
        return { turn: 1, seq: index + 1, type: event.type, payload: { text: event.text } };
      case 'error':
        return {
          turn: 1,
          seq: index + 1,
          type: event.type,
          payload: {
            message: event.message,
            ...(event.code === undefined ? {} : { code: event.code }),
          },
        };
      default:
        return { turn: 1, seq: index + 1, type: event.type, payload: {} };
    }
  });
}

async function readTranscript(name: string): Promise<TranscriptEvent[]> {
  const raw = await readFile(join(transcriptDir, `${name}.jsonl`), 'utf8');
  return raw
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as TranscriptEvent);
}

async function createAdapter(scenario: string) {
  const workspace = await mkdtemp(join(tmpdir(), 'agentgo-fake-cli-'));
  dirs.push(workspace);
  const adapter = new FakeProviderAdapter({ agentId: 'fake-agent', scriptPath, scenario });
  await adapter.openSession({ sessionId: 'fake-cli-session', workspacePath: workspace });
  return adapter;
}

async function collect(adapter: FakeProviderAdapter): Promise<AgentEvent[]> {
  const events: AgentEvent[] = [];
  for await (const event of adapter.startTurn({
    sessionId: 'fake-cli-session',
    turnId: 'turn-1',
    agentId: 'fake-agent',
    modelRef: { providerId: 'fake', modelId: 'fake-model-a' },
    effort: 'medium',
    route: 'native',
    input: 'hello',
  })) {
    events.push(event);
  }
  return events;
}

async function waitFor(
  condition: () => boolean,
  timeout = 5_000,
  interval = 10,
): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (condition()) return;
    await new Promise((resolvePromise) => setTimeout(resolvePromise, interval));
  }
  throw new Error('waitFor timeout');
}

describe('[provider-adapters/fake-cli] 确定性 transcript', () => {
  it.each(['happy', 'crash', 'slow', 'flood', 'orphan'] as const)(
    '%s 场景与 transcript 一致',
    async (scenario) => {
      const adapter = await createAdapter(scenario);
      try {
        const events = await collect(adapter);
        expect(normalize(events)).toEqual(await readTranscript(scenario));
      } finally {
        await adapter.close();
      }
    },
  );

  it('permission 场景允许路径与 transcript 一致', async () => {
    const adapter = await createAdapter('permission');
    try {
      const events: AgentEvent[] = [];
      const done = (async () => {
        for await (const event of adapter.startTurn({
          sessionId: 'fake-cli-session',
          turnId: 'turn-1',
          agentId: 'fake-agent',
          modelRef: { providerId: 'fake', modelId: 'fake-model-a' },
          effort: 'medium',
          route: 'native',
          input: 'need permission',
        })) {
          events.push(event);
        }
      })();
      await waitFor(() => events.some((event) => event.type === 'permission_request'));
      await adapter.respondPermission('perm-1', true);
      await done;
      expect(normalize(events)).toEqual(await readTranscript('permission'));
    } finally {
      await adapter.close();
    }
  });
});
