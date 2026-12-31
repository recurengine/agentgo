import { describe, expect, it } from 'vitest';
import {
  pickProviderSelection,
  type ModelSelectionAdapter,
} from './index.js';

type Effort = 'low' | 'medium' | 'high' | 'xhigh';

interface Item {
  modelId: string;
  selectable: boolean;
  levels: Effort[];
}

const levels: readonly Effort[] = ['low', 'medium', 'high', 'xhigh'];

const adapter: ModelSelectionAdapter<Item> = {
  key: (item) => item.modelId,
  provider: () => ({ id: 'p', name: 'Provider' }),
  isSelectable: (item) => item.selectable,
  isUnauthenticatedOfficial: () => false,
};

function pick(options: {
  models?: Item[];
  explicit?: { modelId: string; effort?: Effort };
  defaults?: { modelId: string; effort?: Effort };
  currentEffort?: Effort;
}) {
  return pickProviderSelection({
    group: {
      providerId: 'p',
      name: 'Provider',
      models: options.models ?? [
        { modelId: 'first', selectable: true, levels: ['low', 'medium', 'high'] },
        { modelId: 'default', selectable: true, levels: ['low', 'medium', 'high', 'xhigh'] },
      ],
    },
    adapter,
    levels,
    currentEffort: options.currentEffort ?? 'high',
    modelId: (item) => item.modelId,
    effortLevels: (item) => item.levels,
    ...(options.explicit === undefined ? {} : { explicit: options.explicit }),
    ...(options.defaults === undefined ? {} : { defaults: options.defaults }),
  });
}

describe('切换供应商的默认选择', () => {
  it('用户显式选择优先于预设默认值', () => {
    expect(
      pick({
        explicit: { modelId: 'first', effort: 'low' },
        defaults: { modelId: 'default', effort: 'xhigh' },
      }),
    ).toMatchObject({ item: { modelId: 'first' }, effort: 'low' });
  });

  it('没有显式选择时采用预设默认并按模型能力钳制强度', () => {
    expect(
      pick({
        defaults: { modelId: 'default', effort: 'xhigh' },
      })?.item.modelId,
    ).toBe('default');
    expect(
      pick({
        defaults: { modelId: 'default', effort: 'xhigh' },
        models: [
          { modelId: 'first', selectable: true, levels: ['low', 'medium'] },
          { modelId: 'default', selectable: true, levels: ['low', 'medium'] },
        ],
      })?.effort,
    ).toBe('medium');
  });

  it('默认模型不可用时退回首个可用模型并沿用默认强度', () => {
    expect(
      pick({
        defaults: { modelId: 'default', effort: 'high' },
        models: [
          { modelId: 'default', selectable: false, levels: ['low', 'medium', 'high'] },
          { modelId: 'first', selectable: true, levels: ['low', 'medium'] },
        ],
      }),
    ).toMatchObject({ item: { modelId: 'first' }, effort: 'medium' });
  });

  it('显式模型不可用时不用预设补位，保持用户强度', () => {
    expect(
      pick({
        explicit: { modelId: 'gone', effort: 'low' },
        defaults: { modelId: 'default', effort: 'xhigh' },
      }),
    ).toMatchObject({ item: { modelId: 'first' }, effort: 'low' });
  });

  it('两者都没有时保持当前强度并选首个可用模型', () => {
    expect(pick({})).toMatchObject({ item: { modelId: 'first' }, effort: 'high' });
  });
});
