import { describe, expect, it } from 'vitest';
import { EffortLevel } from '@agentgo/proto/daemon';
import {
  effortOptions,
  effortSlug,
  nextEffort,
  toolbarState,
} from './toolbar.js';

describe('[desktop-chat/toolbar-disabled] 工具栏切换限制', () => {
  it('running/blocked 禁用 Agent，模型/effort 可用', () => {
    for (const status of ['running', 'pending'] as const) {
      expect(toolbarState(status)).toMatchObject({
        agentDisabled: true,
        modeDisabled: false,
        modelDisabled: false,
        effortDisabled: false,
        canInterrupt: true,
      });
    }
  });

  it('idle 全部可用且不能中断', () => {
    expect(toolbarState('completed')).toMatchObject({
      agentDisabled: false,
      canInterrupt: false,
    });
  });

  it('ended 全部禁用', () => {
    expect(toolbarState('ended')).toMatchObject({
      agentDisabled: true,
      modeDisabled: true,
      modelDisabled: true,
      effortDisabled: true,
    });
  });
});

describe('effort 就近向下', () => {
  it('不支持时选择更低级别', () => {
    expect(nextEffort(EffortLevel.HIGH, [EffortLevel.LOW, EffortLevel.MEDIUM])).toBe(
      EffortLevel.MEDIUM,
    );
    expect(nextEffort(EffortLevel.LOW, [EffortLevel.MEDIUM])).toBe(EffortLevel.MEDIUM);
  });
});

describe('effort 选项与标签', () => {
  it('按低/中/高顺序过滤能力支持的等级', () => {
    expect(effortOptions([EffortLevel.HIGH, EffortLevel.LOW])).toEqual([
      EffortLevel.LOW,
      EffortLevel.HIGH,
    ]);
    expect(
      effortOptions([
        EffortLevel.ULTRA,
        EffortLevel.LOW,
        EffortLevel.XHIGH,
        EffortLevel.PERSISTENT,
        EffortLevel.MAX,
      ]),
    ).toEqual([
      EffortLevel.LOW,
      EffortLevel.XHIGH,
      EffortLevel.MAX,
      EffortLevel.ULTRA,
      EffortLevel.PERSISTENT,
    ]);
  });

  it('缺失或为空时回退低/中/高', () => {
    const fallback = [EffortLevel.LOW, EffortLevel.MEDIUM, EffortLevel.HIGH];
    expect(effortOptions()).toEqual(fallback);
    expect(effortOptions([])).toEqual(fallback);
  });

  it('slug 覆盖三档', () => {
    expect(effortSlug(EffortLevel.LOW)).toBe('low');
    expect(effortSlug(EffortLevel.MEDIUM)).toBe('medium');
    expect(effortSlug(EffortLevel.HIGH)).toBe('high');
    expect(effortSlug(EffortLevel.XHIGH)).toBe('xhigh');
    expect(effortSlug(EffortLevel.MAX)).toBe('max');
    expect(effortSlug(EffortLevel.ULTRA)).toBe('ultra');
    expect(effortSlug(EffortLevel.PERSISTENT)).toBe('persistent');
  });
});
