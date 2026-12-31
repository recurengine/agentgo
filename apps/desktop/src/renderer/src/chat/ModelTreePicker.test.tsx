import { useState, type ReactElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import {
  AvailabilityState,
  EffortLevel,
  type ModelAvailability,
} from '@agentgo/proto/daemon';
import {
  groupModelsByProvider,
  pickSelectableModel,
  type ModelProviderGroup,
  type ModelRefValue,
} from '../lib/model-picker.js';
import { ModelTreePicker, type ModelTreePickerProps } from './ModelTreePicker.js';

function availability(
  providerId: string,
  modelId: string,
  providerName: string,
  official: boolean,
  state: AvailabilityState = AvailabilityState.AVAILABLE,
  levels: EffortLevel[] = [EffortLevel.LOW, EffortLevel.MEDIUM, EffortLevel.HIGH],
): ModelAvailability {
  return {
    model: { providerId, modelId },
    providerName,
    providerOfficial: official,
    state,
    reasons: [],
    effectiveEffortLevels: levels,
    warnings: [],
  } as unknown as ModelAvailability;
}

const GROUPS = groupModelsByProvider([
  availability('anthropic', 'default', 'Anthropic', true),
  availability('anthropic', 'claude-sonnet-5', 'Anthropic', true),
  availability('custom-1', 'kimi-k2', 'Kimi CN', false, AvailabilityState.AVAILABLE, [
    EffortLevel.LOW,
    EffortLevel.HIGH,
  ]),
]);

const CURRENT_MODEL: ModelRefValue = { providerId: 'anthropic', modelId: 'default' };

function renderPicker(
  overrides: Partial<ModelTreePickerProps> = {},
): {
  onSelectProvider: ReturnType<typeof vi.fn>;
  onSelectModel: ReturnType<typeof vi.fn>;
  onSelectEffort: ReturnType<typeof vi.fn>;
} {
  const onSelectProvider = vi.fn();
  const onSelectModel = vi.fn();
  const onSelectEffort = vi.fn();
  render(
    <ModelTreePicker
      groups={GROUPS}
      providerId="anthropic"
      model={CURRENT_MODEL}
      effort={EffortLevel.MEDIUM}
      modelDisabled={false}
      effortDisabled={false}
      onSelectProvider={onSelectProvider}
      onSelectModel={onSelectModel}
      onSelectEffort={onSelectEffort}
      {...overrides}
    />,
  );
  return { onSelectProvider, onSelectModel, onSelectEffort };
}

function openPicker(): HTMLElement {
  fireEvent.click(screen.getByTestId('model-tree-trigger'));
  return screen.getByTestId('model-tree-popover');
}

function StatefulPicker({
  groups,
  initialProviderId,
  initialModel,
  initialEffort,
}: {
  groups: readonly ModelProviderGroup[];
  initialProviderId: string;
  initialModel: ModelRefValue | null;
  initialEffort: EffortLevel;
}): ReactElement {
  const [providerId, setProviderId] = useState(initialProviderId);
  const [model, setModel] = useState(initialModel);
  const [effort, setEffort] = useState(initialEffort);
  return (
    <ModelTreePicker
      groups={groups}
      providerId={providerId}
      model={model}
      effort={effort}
      modelDisabled={false}
      effortDisabled={false}
      onSelectProvider={(id) => {
        setProviderId(id);
        const group = groups.find((item) => item.providerId === id);
        const next = pickSelectableModel(group?.models ?? []);
        setModel(next?.model ?? null);
      }}
      onSelectModel={(ref) => setModel(ref)}
      onSelectEffort={(level) => setEffort(level)}
    />
  );
}

describe('[desktop-chat/model-tree-open] 打开即三级全展开', () => {
  it('同时显示供应商、模型与思考强度列并高亮当前路径', () => {
    renderPicker();
    const trigger = screen.getByTestId('model-tree-trigger');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');

    const popover = openPicker();
    expect(popover.getAttribute('role')).toBe('dialog');
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByTestId('model-tree-providers').getAttribute('role')).toBe('listbox');
    expect(screen.getByTestId('model-tree-models').getAttribute('role')).toBe('listbox');
    expect(screen.getByTestId('model-tree-efforts').getAttribute('role')).toBe('listbox');

    expect(screen.getByTestId('model-tree-provider-anthropic').textContent).toContain(
      'Anthropic（官方）',
    );
    expect(screen.getByTestId('model-tree-provider-custom-1').textContent).toContain(
      'Kimi CN（已添加）',
    );
    expect(screen.getByTestId('model-tree-provider-anthropic').getAttribute('aria-selected')).toBe(
      'true',
    );
    expect(screen.getByTestId('model-tree-model-anthropic/default').getAttribute('aria-selected')).toBe(
      'true',
    );
    expect(screen.getByTestId('model-tree-effort-medium').getAttribute('aria-selected')).toBe(
      'true',
    );
    expect(screen.queryByTestId('model-tree-model-custom-1/kimi-k2')).toBeNull();
  });

  it('触发按钮显示供应商、模型与思考强度摘要', () => {
    renderPicker();
    expect(screen.getByTestId('model-tree-trigger-label').textContent).toBe(
      'Anthropic · default · medium',
    );
  });

  it('打开后焦点落在当前供应商选项', () => {
    renderPicker();
    openPicker();
    expect(document.activeElement).toBe(screen.getByTestId('model-tree-provider-anthropic'));
  });
});

describe('[desktop-chat/model-tree-extended-effort] 扩展思考强度', () => {
  it('显示模型声明的 xhigh/max/ultra/persistent 并可选择', () => {
    const levels = [
      EffortLevel.LOW,
      EffortLevel.MEDIUM,
      EffortLevel.HIGH,
      EffortLevel.XHIGH,
      EffortLevel.MAX,
      EffortLevel.ULTRA,
      EffortLevel.PERSISTENT,
    ];
    const groups = groupModelsByProvider([
      availability(
        'openai',
        'gpt-6.3-astra',
        'OpenAI',
        true,
        AvailabilityState.AVAILABLE,
        levels,
      ),
    ]);
    const { onSelectEffort } = renderPicker({
      groups,
      providerId: 'openai',
      model: { providerId: 'openai', modelId: 'gpt-6.3-astra' },
      effort: EffortLevel.ULTRA,
    });
    openPicker();
    for (const slug of ['xhigh', 'max', 'ultra', 'persistent']) {
      expect(screen.getByTestId(`model-tree-effort-${slug}`)).toBeTruthy();
    }
    expect(screen.getByTestId('model-tree-effort-ultra').getAttribute('aria-selected')).toBe(
      'true',
    );
    fireEvent.click(screen.getByTestId('model-tree-effort-persistent'));
    expect(onSelectEffort).toHaveBeenCalledWith(EffortLevel.PERSISTENT);
  });
});

describe('[desktop-chat/model-tree-apply] 点击即生效', () => {
  it('点击供应商刷新模型与强度列并保持展开', () => {
    render(
      <StatefulPicker
        groups={GROUPS}
        initialProviderId="anthropic"
        initialModel={CURRENT_MODEL}
        initialEffort={EffortLevel.MEDIUM}
      />,
    );
    openPicker();

    fireEvent.click(screen.getByTestId('model-tree-provider-custom-1'));

    expect(screen.getByTestId('model-tree-popover')).toBeTruthy();
    expect(screen.getByTestId('model-tree-model-custom-1/kimi-k2')).toBeTruthy();
    expect(screen.queryByTestId('model-tree-model-anthropic/default')).toBeNull();
    expect(screen.getByTestId('model-tree-effort-low')).toBeTruthy();
    expect(screen.queryByTestId('model-tree-effort-medium')).toBeNull();
    expect(screen.getByTestId('model-tree-trigger-label').textContent).toContain(
      'Kimi CN · kimi-k2',
    );
  });

  it('点击模型刷新强度列并保持展开', () => {
    render(
      <StatefulPicker
        groups={GROUPS}
        initialProviderId="anthropic"
        initialModel={CURRENT_MODEL}
        initialEffort={EffortLevel.MEDIUM}
      />,
    );
    openPicker();

    fireEvent.click(screen.getByTestId('model-tree-model-anthropic/claude-sonnet-5'));

    expect(screen.getByTestId('model-tree-popover')).toBeTruthy();
    expect(screen.getByTestId('model-tree-model-anthropic/claude-sonnet-5').getAttribute(
      'aria-selected',
    )).toBe('true');
    expect(screen.getByTestId('model-tree-trigger-label').textContent).toContain(
      'claude-sonnet-5',
    );
  });

  it('点击强度提交、关闭弹层并归还焦点', () => {
    const { onSelectEffort } = renderPicker();
    openPicker();

    fireEvent.click(screen.getByTestId('model-tree-effort-high'));

    expect(onSelectEffort).toHaveBeenCalledWith(EffortLevel.HIGH);
    expect(screen.queryByTestId('model-tree-popover')).toBeNull();
    expect(document.activeElement).toBe(screen.getByTestId('model-tree-trigger'));
  });

  it('点击已选中的供应商/模型/强度不重复提交，强度点击只关闭', () => {
    const { onSelectProvider, onSelectModel, onSelectEffort } = renderPicker();
    openPicker();

    fireEvent.click(screen.getByTestId('model-tree-provider-anthropic'));
    expect(onSelectProvider).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('model-tree-model-anthropic/default'));
    expect(onSelectModel).not.toHaveBeenCalled();
    expect(screen.getByTestId('model-tree-popover')).toBeTruthy();

    fireEvent.click(screen.getByTestId('model-tree-effort-medium'));
    expect(onSelectEffort).not.toHaveBeenCalled();
    expect(screen.queryByTestId('model-tree-popover')).toBeNull();
  });
});

describe('[desktop-chat/model-tree-keyboard] 键盘与关闭', () => {
  it('方向键在列内与列间移动，Esc 关闭并归还焦点', () => {
    renderPicker();
    const trigger = screen.getByTestId('model-tree-trigger');
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    expect(screen.getByTestId('model-tree-popover')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByTestId('model-tree-provider-anthropic'));

    fireEvent.keyDown(screen.getByTestId('model-tree-provider-anthropic'), {
      key: 'ArrowDown',
    });
    expect(document.activeElement).toBe(screen.getByTestId('model-tree-provider-custom-1'));

    fireEvent.keyDown(screen.getByTestId('model-tree-provider-custom-1'), {
      key: 'ArrowRight',
    });
    expect(document.activeElement).toBe(screen.getByTestId('model-tree-model-anthropic/default'));

    fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'Escape' });
    expect(screen.queryByTestId('model-tree-popover')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('点击外部关闭，不归还焦点', () => {
    renderPicker();
    openPicker();
    fireEvent.pointerDown(document.body);
    expect(screen.queryByTestId('model-tree-popover')).toBeNull();
  });
});

describe('[desktop-chat/model-provider-unavailable] 不可用模型禁用', () => {
  it('不可用模型显示标记且不可点击', () => {
    const groups = groupModelsByProvider([
      availability('fake', 'one', 'Fake', true, AvailabilityState.UNAVAILABLE),
    ]);
    const onSelectModel = vi.fn();
    render(
      <ModelTreePicker
        groups={groups}
        providerId="fake"
        model={null}
        effort={EffortLevel.MEDIUM}
        modelDisabled={false}
        effortDisabled={false}
        onSelectProvider={vi.fn()}
        onSelectModel={onSelectModel}
        onSelectEffort={vi.fn()}
      />,
    );
    openPicker();

    const option = screen.getByTestId('model-tree-model-fake/one');
    expect(option.textContent).toContain('one（不可用）');
    expect((option as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(option);
    expect(onSelectModel).not.toHaveBeenCalled();
  });
});

describe('[desktop-chat/model-provider-empty] 无模型空态', () => {
  it('无供应商/模型时仍可打开并调整思考强度', () => {
    const onSelectEffort = vi.fn();
    render(
      <ModelTreePicker
        groups={[]}
        providerId=""
        model={null}
        effort={EffortLevel.MEDIUM}
        modelDisabled={false}
        effortDisabled={false}
        onSelectProvider={vi.fn()}
        onSelectModel={vi.fn()}
        onSelectEffort={onSelectEffort}
      />,
    );
    expect((screen.getByTestId('model-tree-trigger') as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getByTestId('model-tree-trigger-label').textContent).toBe(
      '无可选供应商 · 无可选模型 · medium',
    );

    openPicker();
    expect(screen.getByTestId('model-tree-providers-empty').textContent).toContain(
      '无可选供应商',
    );
    expect(screen.getByTestId('model-tree-models-empty').textContent).toContain('无可选模型');

    fireEvent.click(screen.getByTestId('model-tree-effort-low'));
    expect(onSelectEffort).toHaveBeenCalledWith(EffortLevel.LOW);
    expect(screen.queryByTestId('model-tree-popover')).toBeNull();
  });
});

describe('[desktop-chat/model-provider-auth-empty] 未登录空态', () => {
  it('隐藏未登录官方模型后显示未登录空态并保留强度调整', () => {
    const onSelectEffort = vi.fn();
    render(
      <ModelTreePicker
        groups={[]}
        hiddenUnauthenticatedCount={2}
        providerId="anthropic"
        model={{ providerId: 'anthropic', modelId: 'opus' }}
        effort={EffortLevel.MEDIUM}
        modelDisabled={false}
        effortDisabled={false}
        onSelectProvider={vi.fn()}
        onSelectModel={vi.fn()}
        onSelectEffort={onSelectEffort}
      />,
    );
    const trigger = screen.getByTestId('model-tree-trigger') as HTMLButtonElement;
    expect(trigger.disabled).toBe(false);
    expect(screen.getByTestId('model-tree-trigger-label').textContent).toBe(
      '官方模型未登录 · 无可选模型 · medium',
    );

    openPicker();
    expect(screen.getByTestId('model-tree-providers-empty').textContent).toContain(
      '官方模型未登录',
    );
    expect(screen.getByTestId('model-tree-models-empty').textContent).toContain(
      '官方模型未登录',
    );

    fireEvent.click(screen.getByTestId('model-tree-effort-low'));
    expect(onSelectEffort).toHaveBeenCalledWith(EffortLevel.LOW);
    expect(screen.queryByTestId('model-tree-popover')).toBeNull();
  });
});

describe('[desktop-chat/toolbar-ended] 结束后禁用切换', () => {
  it('ended 时整个模型选择器禁用', () => {
    renderPicker({ modelDisabled: true, effortDisabled: true });
    expect((screen.getByTestId('model-tree-trigger') as HTMLButtonElement).disabled).toBe(true);
  });
});
