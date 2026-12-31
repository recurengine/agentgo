import { describe, expect, it } from 'vitest';
import { powerSettingsTargets } from './power-settings.js';

describe('[desktop-shell/open-power-settings-ipc] 电源设置目标', () => {
  it('macOS 使用固定电池/节能深链并提供回退', () => {
    expect(powerSettingsTargets('darwin')).toEqual([
      'x-apple.systempreferences:com.apple.Battery-Settings.extension',
      'x-apple.systempreferences:com.apple.preference.battery',
      'x-apple.systempreferences:',
    ]);
  });

  it('Windows 使用固定电源和睡眠设置，其他平台不支持', () => {
    expect(powerSettingsTargets('win32')).toEqual(['ms-settings:powersleep']);
    expect(powerSettingsTargets('linux')).toEqual([]);
    expect(powerSettingsTargets('freebsd')).toEqual([]);
  });
});
