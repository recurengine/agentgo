import { describe, expect, it } from 'vitest';
import {
  CODEX_MODES,
  codexApprovalsReviewer,
  codexCollaborationMode,
  codexModeId,
  codexModeKind,
} from './modes.js';

describe('[codex-adapter/mode-plan] 协作模式声明与映射', () => {
  it('声明默认、计划与自动三个模式', () => {
    expect(CODEX_MODES.map((mode) => mode.id)).toEqual(['default', 'plan', 'auto']);
  });

  it('缺失、空值与 default 映射为 default', () => {
    expect(codexModeKind(undefined)).toBe('default');
    expect(codexModeKind('')).toBe('default');
    expect(codexModeKind('default')).toBe('default');
  });

  it('plan 映射为 plan', () => {
    expect(codexModeKind('plan')).toBe('plan');
  });

  it('[codex-adapter/mode-invalid] 权限档与未知模式返回 null', () => {
    expect(codexModeKind('readOnly')).toBeNull();
    expect(codexModeKind('bypassPermissions')).toBeNull();
    expect(codexModeKind('acceptEdits')).toBeNull();
  });

  it('构造 collaborationMode 载荷', () => {
    expect(codexCollaborationMode('plan', 'gpt-5.1-codex', 'medium')).toEqual({
      mode: 'plan',
      settings: {
        model: 'gpt-5.1-codex',
        reasoning_effort: 'medium',
        developer_instructions: null,
      },
    });
    expect(codexCollaborationMode('plan', 'gpt-6.3-astra', 'ultra')).toEqual({
      mode: 'plan',
      settings: {
        model: 'gpt-6.3-astra',
        reasoning_effort: 'ultra',
        developer_instructions: null,
      },
    });
  });
});

describe('[codex-adapter/mode-auto] auto 使用自动审批审查', () => {
  it('auto 保持 default 协作模式', () => {
    expect(codexModeKind('auto')).toBe('default');
  });

  it('auto 映射 auto_review，其余模式映射 user', () => {
    expect(codexApprovalsReviewer('auto')).toBe('auto_review');
    expect(codexApprovalsReviewer('plan')).toBe('user');
    expect(codexApprovalsReviewer('default')).toBe('user');
    expect(codexApprovalsReviewer(undefined)).toBe('user');
    expect(codexApprovalsReviewer('')).toBe('user');
  });

  it('状态显示保留 auto', () => {
    expect(codexModeId('auto')).toBe('auto');
    expect(codexModeId('plan')).toBe('plan');
    expect(codexModeId('default')).toBe('default');
    expect(codexModeId(undefined)).toBe('default');
  });
});
