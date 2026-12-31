import { describe, expect, it } from 'vitest';
import { listCodexModels, normalizeCodexModels } from './models.js';

function catalogModel(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    slug: 'gpt-test',
    priority: 1,
    visibility: 'list',
    supported_in_api: true,
    context_window: 500_000,
    input_modalities: ['text', 'image'],
    supported_reasoning_levels: [
      { effort: 'low', description: 'L' },
      { effort: 'medium', description: 'M' },
      { effort: 'high', description: 'H' },
      { effort: 'xhigh', description: 'X' },
    ],
    ...overrides,
  };
}

describe('[codex-agent-adapter/model-catalog] Codex 模型目录', () => {
  it('按 picker 可见性/API 过滤并按 priority 排序，默认项为首项', () => {
    const models = normalizeCodexModels([
      catalogModel({ slug: 'slow', priority: 9 }),
      catalogModel({ slug: 'hidden', visibility: 'hide', priority: 0 }),
      catalogModel({ slug: 'no-api', supported_in_api: false, priority: 1 }),
      catalogModel({ slug: 'fast', priority: 2 }),
      catalogModel({ slug: 'fast', priority: 3 }),
    ]);
    expect(models.map((model) => model.modelId)).toEqual(['fast', 'slow']);
    expect(models[0]).toMatchObject({
      modelId: 'fast',
      contextWindow: 500_000,
      vision: true,
      toolCalling: true,
      reasoning: true,
    });
    expect(models[0]?.effortLevels).toEqual(['low', 'medium', 'high', 'xhigh']);
  });

  it('保留 Codex 原生扩展思考强度并保持标准顺序', () => {
    const models = normalizeCodexModels([
      catalogModel({
        supported_reasoning_levels: [
          { effort: 'persistent', description: 'P' },
          { effort: 'low', description: 'L' },
          { effort: 'ultra', description: 'U' },
          { effort: 'max', description: 'M' },
          { effort: 'high', description: 'H' },
          { effort: 'xhigh', description: 'X' },
          { effort: 'medium', description: 'MD' },
          { effort: 'unknown-future', description: '?' },
        ],
      }),
    ]);
    expect(models[0]?.effortLevels).toEqual([
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
      'ultra',
      'persistent',
    ]);
  });

  it('读取 codex debug models --bundled 并返回 ready/默认模型', async () => {
    const calls: Array<{ command: string; args: readonly string[] }> = [];
    const result = await listCodexModels({
      command: '/opt/codex',
      env: { PATH: '/opt', OPENAI_BASE_URL: 'https://relay.example/v1' },
      home: '/tmp/home',
      run: async (command, args) => {
        calls.push({ command, args });
        return JSON.stringify({
          models: [
            catalogModel({ slug: 'second', priority: 2 }),
            catalogModel({ slug: 'first', priority: 1 }),
          ],
        });
      },
    });
    expect(calls).toEqual([
      { command: '/opt/codex', args: ['debug', 'models', '--bundled'] },
    ]);
    expect(result.state).toBe('ready');
    expect(result.defaultModelId).toBe('first');
    expect(result.models.map((model) => model.modelId)).toEqual(['first', 'second']);
  });

  it('命令失败时返回 error 状态供 Daemon 回退', async () => {
    const result = await listCodexModels({
      run: async () => {
        throw new Error('command not found');
      },
    });
    expect(result.state).toBe('error');
    expect(result.models).toEqual([]);
    expect(result.code).toBe('model_probe_failed');
  });

  it('输出不是 JSON 时返回错误状态', async () => {
    const result = await listCodexModels({ run: async () => 'not json' });
    expect(result.state).toBe('error');
    expect(result.code).toBe('invalid_catalog_json');
  });
});
