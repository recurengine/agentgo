import { describe, expect, it } from 'vitest';
import { resolveSessionLaunch, type LaunchCatalog, type LaunchModelOption } from './session-launch.js';

const model = (providerId: string, modelId: string, levels: LaunchModelOption['effortLevels'] = ['low', 'medium', 'high']): LaunchModelOption => ({
  modelRef: { providerId, modelId },
  available: true,
  effortLevels: levels,
});

function catalog(overrides: Partial<LaunchCatalog> = {}): LaunchCatalog {
  const models = [model('a', 'a1'), model('b', 'b1', ['medium', 'high'])];
  return {
    availableAgents: ['claude', 'codex'],
    defaultAgentId: 'claude',
    modesFor: (agentId) => (agentId === 'claude' ? ['plan', 'default', 'auto'] : ['default']),
    modelsFor: async () => models,
    systemDefault: async () => ({
      modelRef: { providerId: 'a', modelId: 'a1' },
      effort: 'medium',
    }),
    ...overrides,
  };
}

describe('resolveSessionLaunch', () => {
  it('按项目默认、上次选择、系统默认逐项解析', async () => {
    const result = await resolveSessionLaunch(
      {
        defaults: { agentId: 'codex', providerId: 'b', effort: 'high' },
        lastUsed: { mode: 'plan', model: { providerId: 'a', modelId: 'a1' } },
      },
      catalog(),
    );
    expect(result).toEqual({
      agentId: 'codex',
      mode: 'default',
      model: { providerId: 'b', modelId: 'b1' },
      effort: 'high',
    });
  });

  it('默认值缺失或清空时使用上次选择', async () => {
    const result = await resolveSessionLaunch(
      {
        defaults: {},
        lastUsed: {
          agentId: 'codex',
          mode: 'plan',
          model: { providerId: 'b', modelId: 'b1' },
          effort: 'high',
        },
      },
      catalog(),
    );
    expect(result).toEqual({
      agentId: 'codex',
      mode: 'default',
      model: { providerId: 'b', modelId: 'b1' },
      effort: 'high',
    });
  });

  it('跳过失效 Agent 和模型，不跨供应商补位', async () => {
    const result = await resolveSessionLaunch(
      {
        defaults: { agentId: 'removed', providerId: 'gone', model: { providerId: 'gone', modelId: 'x' } },
        lastUsed: { model: { providerId: 'a', modelId: 'missing' }, effort: 'high' },
      },
      catalog(),
    );
    expect(result.agentId).toBe('claude');
    expect(result.model).toEqual({ providerId: 'a', modelId: 'a1' });
    expect(result.effort).toBe('high');
  });

  it('默认供应商没有可用模型时回退其他候选', async () => {
    const result = await resolveSessionLaunch(
      { defaults: { providerId: 'offline' }, lastUsed: { model: { providerId: 'b', modelId: 'b1' } } },
      catalog({
        modelsFor: async () => [
          model('a', 'a1'),
          { modelRef: { providerId: 'offline', modelId: 'o1' }, available: false, effortLevels: ['high'] },
        ],
      }),
    );
    expect(result.model).toEqual({ providerId: 'a', modelId: 'a1' });
  });

  it('失效的安全模式不会退回更宽松的上次选择', async () => {
    const result = await resolveSessionLaunch(
      { defaults: { mode: 'removed' }, lastUsed: { mode: 'auto' } },
      catalog(),
    );
    expect(result.mode).toBe('plan');
  });

  it('显式选择 Agent 时其余字段仍解析且不覆盖 Agent', async () => {
    const result = await resolveSessionLaunch(
      { defaults: { agentId: 'codex' }, lastUsed: {} },
      catalog({ selectedAgentId: 'claude' }),
    );
    expect(result.agentId).toBe('claude');
    expect(result.mode).toBe('plan');
  });

  it('没有可用模型时保持未设置', async () => {
    const result = await resolveSessionLaunch(
      { defaults: {}, lastUsed: {} },
      catalog({ modelsFor: async () => [] }),
    );
    expect(result.model).toBeUndefined();
    expect(result.effort).toBeUndefined();
  });

  it('同步创建 Worktree 按默认、上次、开启解析并保留 false', async () => {
    const catalogWithWorktree = catalog({ supportsWorktree: true });
    await expect(
      resolveSessionLaunch(
        { defaults: { syncWorktree: false }, lastUsed: { syncWorktree: true } },
        catalogWithWorktree,
      ),
    ).resolves.toMatchObject({ syncWorktree: false });
    await expect(
      resolveSessionLaunch(
        { defaults: {}, lastUsed: { syncWorktree: false } },
        catalogWithWorktree,
      ),
    ).resolves.toMatchObject({ syncWorktree: false });
    await expect(
      resolveSessionLaunch({ defaults: {}, lastUsed: {} }, catalogWithWorktree),
    ).resolves.toMatchObject({ syncWorktree: true });
    const nonGit = await resolveSessionLaunch({ defaults: {}, lastUsed: {} }, catalog());
    expect(nonGit.syncWorktree).toBeUndefined();
  });
});
