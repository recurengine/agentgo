import { describe, expect, it } from 'vitest';
import { CLAUDE_MODES, claudePermissionMode } from './modes.js';

describe('[claude-adapter/permission-mode] 模式映射', () => {
  it('声明四个安全模式', () => {
    expect(CLAUDE_MODES.map((mode) => mode.id)).toEqual([
      'default',
      'plan',
      'auto',
      'acceptEdits',
    ]);
  });

  it('映射已知模式，缺失时使用 default', () => {
    expect(claudePermissionMode('default')).toBe('default');
    expect(claudePermissionMode('plan')).toBe('plan');
    expect(claudePermissionMode('auto')).toBe('auto');
    expect(claudePermissionMode('acceptEdits')).toBe('acceptEdits');
    expect(claudePermissionMode(undefined)).toBe('default');
    expect(claudePermissionMode('')).toBe('default');
  });

  it('危险或未知模式返回 null', () => {
    expect(claudePermissionMode('dontAsk')).toBeNull();
    expect(claudePermissionMode('bypassPermissions')).toBeNull();
    expect(claudePermissionMode('futureMode')).toBeNull();
  });
});
