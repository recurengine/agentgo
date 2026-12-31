import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { listAcpModels } from './models.js';
import { ACP_AGENT_DEFINITIONS } from './defs.js';

const fixturePath = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../../tests/fixtures/fake-acp-agent/index.mjs',
);
const homes: string[] = [];

afterEach(async () => {
  await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })));
});

async function probe(extraEnv: Record<string, string> = {}) {
  const home = await mkdtemp(join(tmpdir(), 'agentgo-acp-models-'));
  homes.push(home);
  const definition = ACP_AGENT_DEFINITIONS.find((candidate) => candidate.id === 'gemini');
  if (definition === undefined) throw new Error('missing gemini definition');
  return listAcpModels(definition, {
    command: process.execPath,
    args: [fixturePath],
    home,
    cwd: home,
    timeout: 10_000,
    env: { PATH: process.env.PATH, ...extraEnv },
  });
}

describe('[multi-agent-adapters/model-catalog] ACP 模型目录', () => {
  it('读取 session/new 广告的模型与 currentModelId', async () => {
    const result = await probe({ FAKE_ACP_MODELS: '1' });
    expect(result.state).toBe('ready');
    expect(result.models.map((model) => model.modelId)).toEqual(['model-a', 'model-b']);
    expect(result.defaultModelId).toBe('model-a');
    expect(result.switchSupported).toBe(true);
  });

  it('currentModelId 不在 availableModels 时补入并作为默认', async () => {
    const result = await probe({
      FAKE_ACP_MODELS: '1',
      FAKE_ACP_CURRENT_MODEL: 'model-c',
    });
    expect(result.defaultModelId).toBe('model-c');
    expect(result.models.map((model) => model.modelId)).toEqual([
      'model-c',
      'model-a',
      'model-b',
    ]);
  });

  it('未广告模型时回退 config option 并据此判断可切换', async () => {
    const result = await probe({
      FAKE_ACP_SET_MODEL_ERROR: 'method_not_found',
      FAKE_ACP_CONFIG_OPTIONS: 'model',
    });
    expect(result.state).toBe('ready');
    expect(result.models.map((model) => model.modelId)).toContain('agentgo-model');
    expect(result.switchSupported).toBe(true);
  });

  it('既无模型广告也无 config option 时返回 unsupported', async () => {
    const result = await probe({ FAKE_ACP_SET_MODEL_ERROR: 'method_not_found' });
    expect(result.state).toBe('unsupported');
    expect(result.code).toBe('models_not_advertised');
  });

  it('进程启动失败时返回 error', async () => {
    const home = await mkdtemp(join(tmpdir(), 'agentgo-acp-models-'));
    homes.push(home);
    const definition = ACP_AGENT_DEFINITIONS.find((candidate) => candidate.id === 'gemini');
    if (definition === undefined) throw new Error('missing gemini definition');
    const result = await listAcpModels(definition, {
      command: join(home, 'missing-binary'),
      args: [],
      home,
      cwd: home,
      timeout: 2_000,
      env: { PATH: process.env.PATH },
    });
    expect(result.state).toBe('error');
  });
});
