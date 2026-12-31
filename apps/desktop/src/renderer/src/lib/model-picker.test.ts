import { describe, expect, it } from 'vitest';
import { messages as zh } from '@agentgo/i18n';
import { AvailabilityState, type ModelAvailability } from '@agentgo/proto/daemon';
import {
  activeGroup,
  availabilityReasonLabel,
  countHiddenUnauthenticatedModels,
  groupModelsByProvider,
  groupVisibleModelsByProvider,
  isUnauthenticatedOfficialModel,
  modelKey,
  modelOptionLabel,
  parseModel,
  pickFallbackModel,
  pickSelectableModel,
  providerOptionLabel,
  sameModelRef,
} from './model-picker.js';

function model(
  providerId: string,
  modelId: string,
  options: {
    providerName?: string;
    providerOfficial?: boolean;
    state?: AvailabilityState;
    reasons?: string[];
  } = {},
): ModelAvailability {
  return {
    model: { providerId, modelId },
    providerName: options.providerName ?? '',
    providerOfficial: options.providerOfficial ?? false,
    state: options.state ?? AvailabilityState.AVAILABLE,
    reasons: options.reasons ?? [],
    effectiveEffortLevels: [],
    warnings: [],
  } as unknown as ModelAvailability;
}

describe('[desktop-chat/model-provider-selector] 模型供应商分组', () => {
  it('按 Daemon 顺序分组并去重', () => {
    const groups = groupModelsByProvider([
      model('anthropic', 'default', { providerName: 'Anthropic', providerOfficial: true }),
      model('custom-1', 'kimi-k2', { providerName: 'Kimi CN' }),
      model('anthropic', 'claude-sonnet-5', { providerName: 'Anthropic', providerOfficial: true }),
      model('anthropic', 'default', { providerName: 'Anthropic', providerOfficial: true }),
    ]);
    expect(groups.map((group) => group.providerId)).toEqual(['anthropic', 'custom-1']);
    expect(groups[0]?.name).toBe('Anthropic');
    expect(groups[0]?.official).toBe(true);
    expect(groups[0]?.models.map((item) => modelKey(item.model))).toEqual([
      'anthropic/default',
      'anthropic/claude-sonnet-5',
    ]);
    expect(groups[1]?.official).toBe(false);
  });

  it('缺少供应商名时回退 providerId', () => {
    const groups = groupModelsByProvider([model('custom-1', 'model-1')]);
    expect(groups[0]?.name).toBe('custom-1');
  });
});

describe('[desktop-chat/model-provider-switch] 供应商与模型标签', () => {
  it('标注官方与已添加，并优先选择可用模型', () => {
    const official = {
      providerId: 'anthropic',
      name: 'Anthropic',
      official: true,
      models: [],
    };
    expect(providerOptionLabel(official, zh)).toBe('Anthropic（官方）');
    expect(providerOptionLabel({ ...official, official: false }, zh)).toBe('Anthropic（已添加）');

    const unavailable = model('custom-1', 'model-1', {
      state: AvailabilityState.UNAVAILABLE,
    });
    const available = model('custom-1', 'model-2');
    expect(pickSelectableModel([unavailable, available])).toBe(available);
    expect(pickSelectableModel([unavailable])).toBeNull();
    expect(pickSelectableModel([])).toBeNull();
    expect(modelOptionLabel(unavailable, zh)).toBe('model-1（不可用）');
    expect(modelOptionLabel(available, zh)).toBe('model-2');
  });

  it('不可用模型展示稳定原因文案', () => {
    const unauthenticated = {
      ...model('anthropic', 'default', {
        providerName: 'Anthropic',
        providerOfficial: true,
        state: AvailabilityState.UNAVAILABLE,
      }),
      reasons: ['agent_not_authenticated'],
    } as unknown as ModelAvailability;
    expect(modelOptionLabel(unauthenticated, zh)).toBe('default（未登录）');
    expect(availabilityReasonLabel('agent_not_authenticated', zh)).toBe('未登录');
    expect(availabilityReasonLabel('agent_no_model_switch', zh)).toBe('不支持切换');
    expect(availabilityReasonLabel('unknown_reason', zh)).toBe('unknown_reason');
  });
});

describe('[desktop-chat/model-provider-agent-change] 当前分组', () => {
  it('优先当前模型所在组，否则回退第一组', () => {
    const groups = groupModelsByProvider([
      model('anthropic', 'default', { providerName: 'Anthropic', providerOfficial: true }),
      model('custom-1', 'model-1', { providerName: 'Kimi CN' }),
    ]);
    expect(activeGroup(groups, { providerId: 'custom-1', modelId: 'model-1' })?.providerId).toBe(
      'custom-1',
    );
    expect(activeGroup(groups, { providerId: 'missing', modelId: 'x' })?.providerId).toBe(
      'anthropic',
    );
    expect(activeGroup([], null)).toBeNull();
  });
});

describe('modelKey 与 parseModel', () => {
  it('保持 providerId/modelId 格式', () => {
    expect(modelKey({ providerId: 'fake', modelId: 'one' })).toBe('fake/one');
    expect(modelKey(null)).toBe('');
    expect(parseModel('fake/one')).toEqual({ providerId: 'fake', modelId: 'one' });
    expect(parseModel('missing-slash')).toBeNull();
    expect(sameModelRef({ providerId: 'a', modelId: 'b' }, { providerId: 'a', modelId: 'b' })).toBe(
      true,
    );
    expect(sameModelRef({ providerId: 'a', modelId: 'b' }, null)).toBe(false);
  });
});

describe('[desktop-chat/model-provider-auth-hidden] 未登录官方模型隐藏', () => {
  const unauthenticated = (
    providerId: string,
    modelId: string,
    options: {
      providerName?: string;
      providerOfficial?: boolean;
      reasons?: string[];
    } = {},
  ): ModelAvailability =>
    model(providerId, modelId, {
      ...options,
      state: AvailabilityState.UNAVAILABLE,
      reasons: options.reasons ?? ['agent_not_authenticated'],
    });

  it('只隐藏官方供应商的 agent_not_authenticated 模型', () => {
    const hidden = unauthenticated('anthropic', 'opus', {
      providerName: 'Anthropic',
      providerOfficial: true,
    });
    const noSwitch = unauthenticated('anthropic', 'legacy', {
      providerName: 'Anthropic',
      providerOfficial: true,
      reasons: ['agent_no_model_switch'],
    });
    const customSameReason = unauthenticated('custom-1', 'kimi', {
      providerName: 'Kimi',
    });
    const customAvailable = model('custom-1', 'kimi-2', { providerName: 'Kimi' });
    const models = [hidden, noSwitch, customSameReason, customAvailable];

    expect(isUnauthenticatedOfficialModel(hidden)).toBe(true);
    expect(isUnauthenticatedOfficialModel(noSwitch)).toBe(false);
    expect(isUnauthenticatedOfficialModel(customSameReason)).toBe(false);

    const groups = groupVisibleModelsByProvider(models);
    expect(groups.map((group) => group.providerId)).toEqual(['anthropic', 'custom-1']);
    expect(groups[0]?.models.map((item) => modelKey(item.model))).toEqual([
      'anthropic/legacy',
    ]);
    expect(groups[1]?.models.map((item) => modelKey(item.model))).toEqual([
      'custom-1/kimi',
      'custom-1/kimi-2',
    ]);
    expect(countHiddenUnauthenticatedModels(models)).toBe(1);
  });

  it('官方供应商整组被隐藏时不再出现', () => {
    const models = [
      unauthenticated('anthropic', 'opus', {
        providerName: 'Anthropic',
        providerOfficial: true,
      }),
      unauthenticated('anthropic', 'sonnet', {
        providerName: 'Anthropic',
        providerOfficial: true,
      }),
      model('custom-1', 'kimi', { providerName: 'Kimi' }),
    ];
    expect(groupVisibleModelsByProvider(models).map((group) => group.providerId)).toEqual([
      'custom-1',
    ]);
    expect(countHiddenUnauthenticatedModels(models)).toBe(2);
    expect(countHiddenUnauthenticatedModels([])).toBe(0);
  });
});

describe('[desktop-chat/unavailable-current-model-fallback] 回退选择', () => {
  it('优先当前供应商，否则按 Daemon 顺序跳过无可用模型的组', () => {
    const groups = groupModelsByProvider([
      model('anthropic', 'opus', {
        providerName: 'Anthropic',
        providerOfficial: true,
        state: AvailabilityState.UNAVAILABLE,
      }),
      model('custom-1', 'kimi', { providerName: 'Kimi', state: AvailabilityState.UNAVAILABLE }),
      model('custom-2', 'glm', { providerName: 'GLM' }),
      model('custom-3', 'qwen', { providerName: 'Qwen' }),
    ]);

    expect(pickFallbackModel(groups, 'custom-3')?.ref).toEqual({
      providerId: 'custom-3',
      modelId: 'qwen',
    });
    expect(pickFallbackModel(groups, 'custom-1')?.ref).toEqual({
      providerId: 'custom-2',
      modelId: 'glm',
    });
    expect(pickFallbackModel(groups, 'missing')?.ref).toEqual({
      providerId: 'custom-2',
      modelId: 'glm',
    });
    expect(pickFallbackModel(groups, 'custom-3')?.group.providerId).toBe('custom-3');
  });

  it('全部不可用时返回 null', () => {
    const groups = groupModelsByProvider([
      model('custom-1', 'kimi', { state: AvailabilityState.UNAVAILABLE }),
    ]);
    expect(pickFallbackModel(groups, 'custom-1')).toBeNull();
    expect(pickFallbackModel([], 'custom-1')).toBeNull();
  });
});
