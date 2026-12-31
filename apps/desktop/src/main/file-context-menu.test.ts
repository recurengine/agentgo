import { join, resolve } from 'node:path';
import { assert, describe, expect, it, vi } from 'vitest';
import {
  isFileContextMenuActionPayload,
  resolveWorkspaceFilePath,
  type ShowFileContextMenuPayload,
} from '../shared/file-context-menu.js';
import { buildFileContextMenuTemplate, resolveFileContextMenu } from './file-context-menu.js';

const projectPath = resolve('project');
const payload: ShowFileContextMenuPayload = {
  sessionId: 'session-1',
  projectPath,
  relativePath: 'docs/a b.md',
  kind: 'file',
  label: '在访达中显示',
  openInBrowserLabel: '在浏览器中打开',
  copyAddressLabel: '复制地址',
  sendToSessionLabel: '发送到当前会话',
};

function menuFor(overrides: Partial<ShowFileContextMenuPayload> = {}) {
  const options = resolveFileContextMenu({ ...payload, ...overrides });
  assert.isNotNull(options);
  const actions = {
    reveal: vi.fn(),
    openInBrowser: vi.fn(),
    copyAddress: vi.fn(),
    onAction: vi.fn(),
  };
  const menu = buildFileContextMenuTemplate(options, actions);
  return {
    actions,
    labels: menu.map((item) => item.label ?? item.type),
    click: (label: string) => menu.find((item) => item.label === label)?.click?.(),
  };
}

describe('工作区文件菜单', () => {
  it.each([
    { kind: 'file', relativePath: 'docs/a b.md' },
    { kind: 'folder', relativePath: 'docs' },
  ] as const)('[desktop-chat/files-context-copy-address] 复制 $kind 的本地绝对路径', (target) => {
    const { labels, click, actions } = menuFor(target);
    expect(labels).toEqual(['在访达中显示', 'separator', '复制地址', '发送到当前会话']);
    click('复制地址');
    expect(actions.copyAddress).toHaveBeenCalledExactlyOnceWith(
      join(projectPath, target.relativePath),
    );
    expect(actions.onAction).not.toHaveBeenCalled();
    expect(actions.reveal).not.toHaveBeenCalled();
  });

  it('[desktop-chat/files-context-send-to-session] 回传原会话与解析后的路径', () => {
    const { click, actions } = menuFor();
    click('发送到当前会话');
    const action = {
      action: 'send-to-session',
      sessionId: payload.sessionId,
      projectPath,
      relativePath: payload.relativePath,
      resolvedPath: join(projectPath, payload.relativePath),
      kind: 'file',
    };
    expect(actions.onAction).toHaveBeenCalledExactlyOnceWith(action);
    expect(isFileContextMenuActionPayload(action)).toBe(true);
    expect(isFileContextMenuActionPayload({ ...action, sessionId: '' })).toBe(false);
    expect(isFileContextMenuActionPayload({ ...action, resolvedPath: resolve('other') })).toBe(
      false,
    );
    expect(actions.copyAddress).not.toHaveBeenCalled();
  });

  it('[desktop-chat/files-share-external] 仅文件可发起外部分享，回传会话和文件路径', () => {
    const shareLabel = '分享到外部应用';
    const { labels, click, actions } = menuFor({ shareLabel });
    expect(labels.slice(-2)).toEqual(['发送到当前会话', shareLabel]);
    expect(menuFor({ kind: 'folder', shareLabel }).labels).not.toContain(shareLabel);
    click(shareLabel);
    const action = {
      action: 'share-file',
      sessionId: payload.sessionId,
      projectPath,
      relativePath: payload.relativePath,
      resolvedPath: join(projectPath, payload.relativePath),
      kind: 'file',
    };
    expect(actions.onAction).toHaveBeenCalledExactlyOnceWith(action);
    expect(isFileContextMenuActionPayload(action)).toBe(true);
    expect(isFileContextMenuActionPayload({ ...action, kind: 'folder' })).toBe(false);
    expect(actions.copyAddress).not.toHaveBeenCalled();
    expect(actions.openInBrowser).not.toHaveBeenCalled();
  });

  it('[desktop-chat/files-html-open-browser] 保留 HTML 文件浏览器入口并排除同名目录', () => {
    const relativePath = 'report.HTM';
    const { click, actions } = menuFor({ relativePath });
    click('在浏览器中打开');
    expect(actions.openInBrowser).toHaveBeenCalledExactlyOnceWith(join(projectPath, relativePath));
    expect(menuFor({ kind: 'folder', relativePath }).labels).not.toContain('在浏览器中打开');
  });

  it('菜单和拖放均拒绝工作区根、越界和绝对路径，主进程自行解析目标', () => {
    for (const relativePath of ['', '.', '../project-2/a.md', resolve('other')]) {
      expect(resolveWorkspaceFilePath(projectPath, relativePath)).toBeNull();
      expect(resolveFileContextMenu({ ...payload, relativePath })).toBeNull();
    }
    expect(resolveFileContextMenu({ ...payload, sessionId: '' })).toBeNull();
    expect(
      resolveFileContextMenu({ ...payload, resolvedPath: resolve('other') })?.resolvedPath,
    ).toBe(join(projectPath, payload.relativePath));
  });
});
