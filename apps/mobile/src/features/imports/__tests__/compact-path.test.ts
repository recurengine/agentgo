import { compactProjectPath } from '../compact-path';

describe('[mobile-workspace/import-session-path] 导入会话路径压缩', () => {
  it('keeps the last three path segments', () => {
    expect(
      compactProjectPath('/Users/alex/projects/acme/demo-app'),
    ).toBe('…/projects/acme/demo-app');
    expect(compactProjectPath('C:\\Users\\me\\projects\\acme\\demo')).toBe(
      '…/projects/acme/demo',
    );
    expect(
      compactProjectPath('/Users/alex/Downloads/videoplayback.mp4'),
    ).toBe('…/Downloads/videoplayback.mp4');
  });

  it('shortens worktree UUID segments', () => {
    expect(
      compactProjectPath(
        '/Users/alex/.agentgo/worktrees/5cee976a-179a-4e4d-b327-9d089deb8e69/feature-search',
      ),
    ).toBe('…/worktrees/5cee976a…/feature-search');
  });

  it('leaves short and relative paths unchanged', () => {
    expect(compactProjectPath('/demo')).toBe('/demo');
    expect(compactProjectPath('/Users/alex')).toBe('/Users/alex');
    expect(compactProjectPath('relative/path')).toBe('relative/path');
    expect(compactProjectPath('/demo/')).toBe('/demo/');
  });
});
