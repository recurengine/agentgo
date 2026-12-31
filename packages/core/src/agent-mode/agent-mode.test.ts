import { describe, expect, it } from 'vitest';
import { defaultAgentMode, nextAgentMode, supportedAgentMode } from './index.js';

describe('[agent-modes/default] 默认模式与回退', () => {
  const modes = [{ id: 'default' }, { id: 'plan' }, { id: 'auto' }];

  it('首项为默认模式，无模式时为空', () => {
    expect(defaultAgentMode(modes)).toBe('default');
    expect(defaultAgentMode([])).toBe('');
    expect(defaultAgentMode(undefined)).toBe('');
  });

  it('支持的模式保留，不支持或空值回退到默认', () => {
    expect(supportedAgentMode('plan', modes)).toBe('plan');
    expect(supportedAgentMode('readOnly', modes)).toBe('default');
    expect(supportedAgentMode('', modes)).toBe('default');
    expect(supportedAgentMode(undefined, modes)).toBe('default');
    expect(supportedAgentMode('plan', [])).toBe('');
  });
});

describe('[desktop-chat/mode-shortcut-cycle] 模式循环', () => {
  const modes = [
    { id: 'default' },
    { id: 'plan' },
    { id: 'auto' },
    { id: 'acceptEdits' },
  ];

  it('按声明顺序前进并在末项回首项', () => {
    expect(nextAgentMode('default', modes)).toBe('plan');
    expect(nextAgentMode('plan', modes)).toBe('auto');
    expect(nextAgentMode('auto', modes)).toBe('acceptEdits');
    expect(nextAgentMode('acceptEdits', modes)).toBe('default');
  });

  it('未知或空当前值返回默认模式', () => {
    expect(nextAgentMode('readOnly', modes)).toBe('default');
    expect(nextAgentMode('', modes)).toBe('default');
    expect(nextAgentMode(undefined, modes)).toBe('default');
  });

  it('无模式返回空串，单模式返回自身', () => {
    expect(nextAgentMode('default', [])).toBe('');
    expect(nextAgentMode('default', undefined)).toBe('');
    expect(nextAgentMode('default', [{ id: 'default' }])).toBe('default');
  });
});
