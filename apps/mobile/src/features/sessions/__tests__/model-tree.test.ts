import { messages as zh } from '@agentgo/i18n';
import type { MobileModelAvailability } from '@agentgo/core/mobile';
import {
  clampMobileEffort,
  countHiddenMobileModels,
  groupMobileModelsByProvider,
  groupVisibleMobileModelsByProvider,
  isUnauthenticatedOfficialModel,
  mobileEffortOptions,
  mobileProviderLabel,
  pickMobileFallbackModel,
  pickMobileSelectableModel,
} from '../model-tree';

function model(
  providerId: string,
  modelId: string,
  options: {
    providerName?: string;
    providerOfficial?: boolean;
    state?: 'available' | 'degraded' | 'unavailable';
    levels?: Array<
      'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultra' | 'persistent'
    >;
    reasons?: string[];
  } = {},
): MobileModelAvailability {
  return {
    model: { providerId, modelId },
    state: options.state ?? 'available',
    reasons: options.reasons ?? [],
    route: 'native',
    effectiveEffortLevels: options.levels ?? ['low', 'medium', 'high'],
    ...(options.providerName === undefined ? {} : { providerName: options.providerName }),
    ...(options.providerOfficial === undefined
      ? {}
      : { providerOfficial: options.providerOfficial }),
  };
}

describe('移动模型树分组', () => {
  it('按 Daemon 顺序分组、去重并保留元数据', () => {
    const groups = groupMobileModelsByProvider([
      model('anthropic', 'default', { providerName: 'Anthropic', providerOfficial: true }),
      model('custom-1', 'kimi-k2', { providerName: 'Kimi CN', providerOfficial: false }),
      model('anthropic', 'sonnet', { providerName: 'Anthropic', providerOfficial: true }),
      model('anthropic', 'default', { providerName: 'Anthropic', providerOfficial: true }),
    ]);
    expect(groups.map((group) => group.providerId)).toEqual(['anthropic', 'custom-1']);
    expect(groups[0]?.models.map((item) => item.model.modelId)).toEqual(['default', 'sonnet']);
    expect(groups[0]?.official).toBe(true);
    expect(groups[1]?.official).toBe(false);
  });

  it('缺少供应商元数据时回退 providerId 且不伪造官方/已添加', () => {
    const [group] = groupMobileModelsByProvider([model('custom-1', 'model-1')]);
    expect(group?.name).toBe('custom-1');
    expect(group?.official).toBeUndefined();
    expect(group === undefined ? '' : mobileProviderLabel(group, zh)).toBe('custom-1');
  });

  it('标签标注官方与已添加', () => {
    const [official, added] = groupMobileModelsByProvider([
      model('anthropic', 'default', { providerName: 'Anthropic', providerOfficial: true }),
      model('custom-1', 'kimi-k2', { providerName: 'Kimi CN', providerOfficial: false }),
    ]);
    expect(official === undefined ? '' : mobileProviderLabel(official, zh)).toBe('Anthropic（官方）');
    expect(added === undefined ? '' : mobileProviderLabel(added, zh)).toBe('Kimi CN（已添加）');
  });
});

describe('移动模型选择与思考强度', () => {
  it('选择首个可用模型', () => {
    const models = [
      model('fake', 'one', { state: 'unavailable' }),
      model('fake', 'two', { state: 'degraded' }),
      model('fake', 'three'),
    ];
    expect(pickMobileSelectableModel(models)?.model.modelId).toBe('two');
    expect(pickMobileSelectableModel([model('fake', 'one', { state: 'unavailable' })])).toBeNull();
  });

  it('思考强度按标准顺序过滤能力等级，未知能力回退低/中/高', () => {
    expect(mobileEffortOptions(['high', 'low'])).toEqual(['low', 'high']);
    expect(mobileEffortOptions(['ultra', 'xhigh', 'high', 'persistent'])).toEqual([
      'high',
      'xhigh',
      'ultra',
      'persistent',
    ]);
    expect(mobileEffortOptions()).toEqual(['low', 'medium', 'high']);
    expect(mobileEffortOptions([])).toEqual(['low', 'medium', 'high']);
  });

  it('不支持当前等级时就近降级', () => {
    expect(clampMobileEffort('high', ['low', 'medium'])).toBe('medium');
    expect(clampMobileEffort('low', ['medium', 'high'])).toBe('medium');
    expect(clampMobileEffort('medium', ['low', 'medium', 'high'])).toBe('medium');
    expect(clampMobileEffort('ultra', ['low', 'medium', 'high'])).toBe('high');
    expect(clampMobileEffort('ultra', ['low', 'high', 'ultra'])).toBe('ultra');
  });
});

describe('[mobile-workspace/session-model-auth-hidden] 未登录官方模型隐藏', () => {
  const unauthenticated = (
    providerId: string,
    modelId: string,
    options: {
      providerName?: string;
      providerOfficial?: boolean;
      reasons?: string[];
    } = {},
  ): MobileModelAvailability =>
    model(providerId, modelId, {
      ...options,
      state: 'unavailable',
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

    const groups = groupVisibleMobileModelsByProvider(models);
    expect(groups.map((group) => group.providerId)).toEqual(['anthropic', 'custom-1']);
    expect(groups[0]?.models.map((item) => item.model.modelId)).toEqual(['legacy']);
    expect(groups[1]?.models.map((item) => item.model.modelId)).toEqual([
      'kimi',
      'kimi-2',
    ]);
    expect(countHiddenMobileModels(models)).toBe(1);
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
    expect(
      groupVisibleMobileModelsByProvider(models).map((group) => group.providerId),
    ).toEqual(['custom-1']);
    expect(countHiddenMobileModels(models)).toBe(2);
    expect(countHiddenMobileModels([])).toBe(0);
  });
});

describe('[mobile-workspace/session-model-auth-fallback] 回退选择', () => {
  it('优先当前供应商，否则按 Daemon 顺序跳过无可用模型的组', () => {
    const groups = groupMobileModelsByProvider([
      model('anthropic', 'opus', {
        providerName: 'Anthropic',
        providerOfficial: true,
        state: 'unavailable',
      }),
      model('custom-1', 'kimi', { providerName: 'Kimi', state: 'unavailable' }),
      model('custom-2', 'glm', { providerName: 'GLM' }),
      model('custom-3', 'qwen', { providerName: 'Qwen' }),
    ]);

    expect(pickMobileFallbackModel(groups, 'custom-3')?.model.model).toEqual({
      providerId: 'custom-3',
      modelId: 'qwen',
    });
    expect(pickMobileFallbackModel(groups, 'custom-1')?.model.model).toEqual({
      providerId: 'custom-2',
      modelId: 'glm',
    });
    expect(pickMobileFallbackModel(groups, 'missing')?.group.providerId).toBe('custom-2');
  });

  it('全部不可用时返回 null', () => {
    const groups = groupMobileModelsByProvider([
      model('custom-1', 'kimi', { state: 'unavailable' }),
    ]);
    expect(pickMobileFallbackModel(groups, 'custom-1')).toBeNull();
    expect(pickMobileFallbackModel([], 'custom-1')).toBeNull();
  });
});
