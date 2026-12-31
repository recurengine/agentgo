import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, onTestFailed } from 'vitest';
import { EffortLevel, Protocol } from '@agentgo/proto/daemon';
import {
  assistantText,
  openEventStream,
  startDaemon,
  waitFor,
  type DaemonProcess,
} from '../../harness/index.js';

const fakeUpstreamPath = new URL(
  '../../fixtures/fake-upstream-provider/index.mjs',
  import.meta.url,
).href;
const fakeGeminiPath = fileURLToPath(
  new URL('../../fixtures/fake-gemini-cli/index.mjs', import.meta.url),
);

interface FakeUpstream {
  url: string;
  requests: Array<{
    path: string;
    headers: Record<string, string | string[] | undefined>;
    body: unknown;
  }>;
  close(): Promise<void>;
}

const daemons: DaemonProcess[] = [];
const upstreams: FakeUpstream[] = [];
const envDirs: string[] = [];

afterEach(async () => {
  await Promise.all(daemons.splice(0).map((daemon) => daemon.cleanup()));
  await Promise.all(upstreams.splice(0).map((upstream) => upstream.close()));
  await Promise.all(envDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function setup() {
  const module = (await import(fakeUpstreamPath)) as {
    startFakeUpstream: (options?: { mode?: string }) => Promise<FakeUpstream>;
  };
  const upstream = await module.startFakeUpstream({ mode: 'text' });
  upstreams.push(upstream);
  const envDir = await mkdtemp(join(tmpdir(), 'agentgo-gemini-e2e-'));
  envDirs.push(envDir);
  const envFile = join(envDir, 'env.jsonl');
  const daemon = await startDaemon({
    scenario: 'happy',
    env: {
      AGENTGO_FAKE_AGENT: '',
      AGENTGO_GEMINI_BIN: process.execPath,
      AGENTGO_GEMINI_ACP_ARGS: fakeGeminiPath,
      FAKE_GEMINI_ENV_FILE: envFile,
    },
  });
  daemons.push(daemon);
  onTestFailed(async () => {
    await daemon.capture();
  });
  return { upstream, daemon, envFile };
}

function model() {
  return {
    modelId: 'gemini-model',
    upstreamModelId: 'gemini-upstream',
    capabilities: {
      toolCalling: true,
      vision: false,
      reasoning: false,
      contextWindow: 128_000n,
      effortLevels: [EffortLevel.LOW, EffortLevel.MEDIUM, EffortLevel.HIGH],
    },
    bindings: [
      {
        protocol: Protocol.GEMINI_GENERATE_CONTENT,
        upstreamModelId: 'gemini-upstream',
      },
    ],
  };
}

describe('[multi-agent-adapters/gateway-route-e2e] Gemini CLI 经网关', () => {
  it('CLI 请求发往网关，上游只收到真实 Key', async () => {
    const { upstream, daemon, envFile } = await setup();
    const created = await daemon.client.upsertCustomProvider({
      name: 'Gemini Gateway Provider',
      apiKey: 'upstream-secret',
      endpoints: [
        { protocol: Protocol.GEMINI_GENERATE_CONTENT, baseUrl: upstream.url },
      ],
      models: [model()],
    });
    const providerId = created.provider?.providerId;
    expect(providerId).toBeDefined();
    if (providerId === undefined) return;

    const session = await daemon.client.createSession({
      agentId: 'gemini',
      model: { providerId, modelId: 'gemini-model' },
      effort: EffortLevel.MEDIUM,
    });
    const sessionId = session.session?.id;
    expect(sessionId).toBeDefined();
    if (sessionId === undefined) return;

    const stream = openEventStream(daemon.client, sessionId);
    await daemon.client.startTurn({
      sessionId,
      clientTurnId: 'gateway-cli-turn',
      input: 'hello prompt',
    });
    await waitFor(() => stream.events.find((event) => event.type === 'turn.completed'));
    await stream.done;
    await stream.run;

    expect(assistantText(stream.events)).toBe('fake upstream');
    expect(upstream.requests).toHaveLength(1);
    expect(upstream.requests[0]?.path).toBe(
      '/v1beta/models/gemini-upstream:streamGenerateContent',
    );
    expect(upstream.requests[0]?.headers['x-goog-api-key']).toBe('upstream-secret');
    expect(JSON.stringify(stream.events)).not.toContain('upstream-secret');

    const records = (await readFile(envFile, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(records).toHaveLength(1);
    expect(records[0]?.baseUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(records[0]?.apiKey).not.toBe('upstream-secret');
    expect(records[0]?.forbidden).toEqual([]);
    expect(String(records[0]?.model)).toMatch(/^agentgo-/);

    await daemon.client.endSession({ sessionId });
  });
});
