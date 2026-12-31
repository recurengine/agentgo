import { describe, expect, it, vi } from 'vitest';
import { mergePathValues, resolveUserPath, type ShellOutput } from './user-path.js';

describe('user PATH resolution', () => {
  it('合并并去重 PATH，保持先出现的目录优先', () => {
    expect(mergePathValues('/usr/bin:/bin', '/Users/me/.local/bin:/usr/bin:/opt/homebrew/bin')).toBe(
      '/usr/bin:/bin:/Users/me/.local/bin:/opt/homebrew/bin',
    );
    expect(mergePathValues('', undefined)).toBe('');
  });

  it('从登录 shell 输出中提取 PATH，并忽略启动横幅', async () => {
    const run = vi.fn<ShellOutput>(async () => {
      return 'welcome\n__AGENTGO_PATH__/usr/bin:/bin:/Users/me/.local/bin:/opt/homebrew/bin\n';
    });
    const path = await resolveUserPath(
      { PATH: '/usr/bin:/bin', SHELL: '/bin/zsh' },
      'darwin',
      run,
    );
    expect(path).toBe('/usr/bin:/bin:/Users/me/.local/bin:/opt/homebrew/bin');
    expect(run).toHaveBeenCalledWith('/bin/zsh', [
      '-ilc',
      `printf '__AGENTGO_PATH__%s' "$PATH"`,
    ]);
  });

  it('登录 shell 失败或无标记时保留原 PATH', async () => {
    expect(
      await resolveUserPath(
        { PATH: '/usr/bin:/bin' },
        'darwin',
        async () => {
          throw new Error('shell failed');
        },
      ),
    ).toBe('/usr/bin:/bin');
    expect(
      await resolveUserPath({ PATH: '/usr/bin:/bin' }, 'darwin', async () => 'no marker here'),
    ).toBe('/usr/bin:/bin');
  });

  it('Windows 不做 shell 解析', async () => {
    const run = vi.fn<ShellOutput>();
    const path = await resolveUserPath({ PATH: 'C:\\Windows' }, 'win32', run);
    expect(path).toBe('C:\\Windows');
    expect(run).not.toHaveBeenCalled();
  });
});
