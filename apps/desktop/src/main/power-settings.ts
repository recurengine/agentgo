const DARWIN_TARGETS = [
  'x-apple.systempreferences:com.apple.Battery-Settings.extension',
  'x-apple.systempreferences:com.apple.preference.battery',
  'x-apple.systempreferences:',
] as const;

const WIN32_TARGETS = ['ms-settings:powersleep'] as const;

/**
 * 固定平台电源设置目标。main 只使用这里的结果，不接受渲染进程传入的
 * URL 或命令；不支持平台返回空数组。
 */
export function powerSettingsTargets(
  platform: NodeJS.Platform | string,
): readonly string[] {
  if (platform === 'darwin') return DARWIN_TARGETS;
  if (platform === 'win32') return WIN32_TARGETS;
  return [];
}
