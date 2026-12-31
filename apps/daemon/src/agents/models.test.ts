import { describe, expect, it } from 'vitest';
import type { AgentModelCatalog } from '@agentgo/provider';
import { createAgentModelProbe } from './models.js';

const ready: AgentModelCatalog = {
  models: [
    { modelId: 'gpt-a', contextWindow: 200_000, effortLevels: ['low', 'medium', 'high'] },
    { modelId: 'gpt-b', contextWindow: 200_000, effortLevels: ['low', 'medium', 'high'] },
  ],
  state: 'ready',
  defaultModelId: 'gpt-a',
};

function probeWithCalls() {
  const calls = { codex: 0, claude: 0, acp: 0 };
  let now = 1_000;
  const probe = createAgentModelProbe({
    env: { PATH: '/bin' },
    home: '/tmp/agentgo-home',
    ttl: 10_000,
    failureTtl: 1_000,
    ports: {
      probeCodex: async () => {
        calls.codex += 1;
        return ready;
      },
      probeClaude: async () => {
        calls.claude += 1;
        return { models: [{ modelId: 'claude-a' }], state: 'ready', defaultModelId: 'claude-a' };
      },
      probeAcp: async () => {
        calls.acp += 1;
        return { models: [{ modelId: 'model-a' }], state: 'ready', switchSupported: true };
      },
      now: () => now,
    },
  });
  return {
    probe,
    calls,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe('[provider-catalogs/official-catalog-from-cli] 官方模型目录探针', () => {
  it('按 Agent 分派并在 TTL 内复用缓存', async () => {
    const { probe, calls, advance } = probeWithCalls();
    const first = await probe.modelsFor('codex');
    expect(first.state).toBe('ready');
    expect(calls.codex).toBe(1);
    await probe.modelsFor('codex');
    expect(calls.codex).toBe(1);
    advance(10_001);
    await probe.modelsFor('codex');
    expect(calls.codex).toBe(2);
  });

  it('Claude 与 ACP 分别走自己的探针，opencode 不探测', async () => {
    const { probe, calls } = probeWithCalls();
    await probe.modelsFor('claude');
    await probe.modelsFor('gemini');
    const opencode = await probe.modelsFor('opencode');
    expect(calls.claude).toBe(1);
    expect(calls.acp).toBe(1);
    expect(opencode.state).toBe('unsupported');
    expect(calls.codex).toBe(0);
  });

  it('opencode 的 unsupported 不污染 codex 的 openai 缓存', async () => {
    const { probe, calls } = probeWithCalls();
    const opencode = await probe.modelsFor('opencode');
    expect(opencode.state).toBe('unsupported');
    const codex = await probe.modelsFor('codex');
    expect(codex.state).toBe('ready');
    expect(calls.codex).toBe(1);
  });

  it('refresh 与 invalidate 触发重新探测', async () => {
    const { probe, calls } = probeWithCalls();
    await probe.modelsFor('codex');
    await probe.modelsFor('codex', { refresh: true });
    probe.invalidate('codex');
    await probe.modelsFor('codex');
    expect(calls.codex).toBe(3);
  });

  it('失败结果使用较短 TTL 后重试', async () => {
    let attempts = 0;
    let now = 0;
    const probe = createAgentModelProbe({
      env: { PATH: '/bin' },
      home: '/tmp/home',
      ttl: 10_000,
      failureTtl: 1_000,
      ports: {
        probeCodex: async () => {
          attempts += 1;
          return { models: [], state: 'error', code: 'model_probe_failed' };
        },
        now: () => now,
      },
    });
    await probe.modelsFor('codex');
    await probe.modelsFor('codex');
    expect(attempts).toBe(1);
    now += 1_001;
    await probe.modelsFor('codex');
    expect(attempts).toBe(2);
  });

  it('fake/测试环境短路且不调用真实探针', async () => {
    const { probe, calls } = probeWithCalls();
    const disabled = createAgentModelProbe({
      env: { AGENTGO_MODEL_PROBE: 'off' },
      home: '/tmp/home',
      ports: {
        probeCodex: async () => {
          calls.codex += 1;
          return ready;
        },
      },
    });
    const result = await disabled.modelsFor('codex');
    expect(result.state).toBe('unsupported');
    expect(calls.codex).toBe(0);
    expect(probe).toBeDefined();
  });
});
