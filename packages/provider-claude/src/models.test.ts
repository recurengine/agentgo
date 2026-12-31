import { describe, expect, it } from 'vitest';
import type { ModelInfo } from '@anthropic-ai/claude-agent-sdk';
import { listClaudeModels, normalizeClaudeModels } from './models.js';

function modelInfo(overrides: Partial<ModelInfo> = {}): ModelInfo {
  return {
    value: 'sonnet',
    displayName: 'Sonnet',
    description: 'Balanced',
    supportedEffortLevels: ['low', 'medium', 'high', 'xhigh'],
    ...overrides,
  } as ModelInfo;
}

describe('[claude-agent-adapter/model-catalog] Claude 模型目录', () => {
  it('过滤 default 伪模型并用 resolvedModel 作为默认', () => {
    const { models, defaultModelId } = normalizeClaudeModels([
      modelInfo({ value: 'default', resolvedModel: 'opus', displayName: 'Default' }),
      modelInfo({ value: 'sonnet' }),
      modelInfo({ value: 'opus', supportedEffortLevels: ['high'] }),
      modelInfo({ value: 'sonnet' }),
    ]);
    expect(models.map((model) => model.modelId)).toEqual(['sonnet', 'opus']);
    expect(defaultModelId).toBe('opus');
    expect(models[0]?.effortLevels).toEqual(['low', 'medium', 'high']);
    expect(models[1]?.effortLevels).toEqual(['high']);
  });

  it('读取 supportedModels 并关闭探测会话', async () => {
    let closed = false;
    const result = await listClaudeModels({
      startQuery: () => ({
        supportedModels: async () => [
          modelInfo({ value: 'fable' }),
          modelInfo({ value: 'default', resolvedModel: 'fable' }),
        ],
        close: () => {
          closed = true;
        },
      }),
    });
    expect(result.state).toBe('ready');
    expect(result.defaultModelId).toBe('fable');
    expect(result.models.map((model) => model.modelId)).toEqual(['fable']);
    expect(closed).toBe(true);
  });

  it('SDK 失败时返回 error 状态并关闭会话', async () => {
    let closed = false;
    const result = await listClaudeModels({
      startQuery: () => ({
        supportedModels: async () => {
          throw new Error('not authenticated');
        },
        close: () => {
          closed = true;
        },
      }),
    });
    expect(result.state).toBe('error');
    expect(result.code).toBe('model_probe_failed');
    expect(closed).toBe(true);
  });

  it('空目录返回 unavailable 供 Daemon 回退', async () => {
    const result = await listClaudeModels({
      startQuery: () => ({
        supportedModels: async () => [],
        close: () => undefined,
      }),
    });
    expect(result.state).toBe('unavailable');
    expect(result.models).toEqual([]);
  });
});
