import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App.js';
import type { Session } from '@agentgo/client/daemon';
import {
  MemoryStorage,
  createFakeDaemon,
  createSessionViaNewChat,
  desktopSettings,
  fakeSession,
} from './test-utils.js';

beforeAll(() => {
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    value: vi.fn(() => 'blob:test-image'),
  });
  Object.defineProperty(URL, 'revokeObjectURL', {
    configurable: true,
    value: vi.fn(),
  });
});

const NEW_FILE_DIFF = [
  'diff --git a/hello_world.py b/hello_world.py',
  'new file mode 100644',
  '--- /dev/null',
  '+++ b/hello_world.py',
  '@@ -0,0 +1,3 @@',
  '+print(1)',
  '+print(2)',
  '+print(3)',
  '',
].join('\n');

const MODIFIED_DIFF = [
  'diff --git a/src/a.ts b/src/a.ts',
  '--- a/src/a.ts',
  '+++ b/src/a.ts',
  '@@ -1,2 +1,2 @@',
  '-old',
  '+new',
  ' context',
  '',
].join('\n');

function mockChanges(
  daemon: ReturnType<typeof createFakeDaemon>,
  changes: readonly Record<string, unknown>[],
): void {
  (
    daemon.client.getSessionChanges as unknown as { mockResolvedValue(value: unknown): void }
  ).mockResolvedValue({ changes, error: '' });
}

function mockFiles(
  daemon: ReturnType<typeof createFakeDaemon>,
  files: readonly Record<string, unknown>[],
): void {
  (
    daemon.client.listSessionFiles as unknown as { mockResolvedValue(value: unknown): void }
  ).mockResolvedValue({ files, error: '' });
}

function visibleRows(): Array<string | null> {
  return Array.from(
    screen.getByTestId('files-list').querySelectorAll('.file-row'),
  ).map((row) => row.getAttribute('data-testid'));
}

async function renderSession(daemon: ReturnType<typeof createFakeDaemon>): Promise<void> {
  render(
    <App
      daemonClient={daemon.client}
      initialSettings={desktopSettings()}
      storage={new MemoryStorage()}
    />,
  );
  await screen.findByTestId('app');
  await createSessionViaNewChat();
  await screen.findByTestId('session-session-1');
}

describe('[desktop-chat/changes-files-empty] 变更与文件空态', () => {
  it('没有数据时显示空态而非假内容', async () => {
    const daemon = createFakeDaemon();
    render(
      <App
        daemonClient={daemon.client}
        initialSettings={desktopSettings()}
        storage={new MemoryStorage()}
      />,
    );
    await screen.findByTestId('app');
    await createSessionViaNewChat();
    await screen.findByTestId('session-session-1');
    fireEvent.click(screen.getByRole('button', { name: '变更' }));
    expect(screen.getByText('没有可展示的变更')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '文件' }));
    expect(screen.getByText('没有可展示的文件')).toBeTruthy();
  });
});

describe('[desktop-chat/tab-counts-eager] 未选中标签也显示数量', () => {
  it('进入会话后无需切换标签即可看到变更与文件数量', async () => {
    const daemon = createFakeDaemon();
    (daemon.client.getSessionChanges as unknown as { mockResolvedValue(value: unknown): void }).mockResolvedValue({
      changes: [
        {
          path: 'src/a.ts',
          status: 'M',
          diff: MODIFIED_DIFF,
          binary: false,
          truncated: false,
        },
      ],
      error: '',
    });
    (daemon.client.listSessionFiles as unknown as { mockResolvedValue(value: unknown): void }).mockResolvedValue({
      files: [
        { path: 'src/a.ts', size: BigInt(12), updatedAt: BigInt(1_700_000_000_000) },
        { path: 'src/b.ts', size: BigInt(34), updatedAt: BigInt(1_700_000_000_100) },
      ],
      error: '',
    });
    render(
      <App
        daemonClient={daemon.client}
        initialSettings={desktopSettings()}
        storage={new MemoryStorage()}
      />,
    );
    await screen.findByTestId('app');
    await createSessionViaNewChat();
    await screen.findByTestId('session-session-1');

    const changesTab = screen.getByRole('button', { name: '变更' });
    const filesTab = screen.getByRole('button', { name: '文件' });
    await waitFor(() => {
      expect(changesTab.textContent).toContain('1');
      expect(filesTab.textContent).toContain('2');
    });
  });
});

describe('[desktop-chat/changes-real] 变更与文件真实数据', () => {
  it('展示 diff 与文件清单，错误显示但不阻塞聊天', async () => {
    const daemon = createFakeDaemon();
    (daemon.client.getSessionChanges as unknown as { mockResolvedValue(value: unknown): void }).mockResolvedValue({
      changes: [
        {
          path: 'src/a.ts',
          status: 'M',
          diff: MODIFIED_DIFF,
          binary: false,
          truncated: false,
        },
      ],
      error: '',
    });
    (daemon.client.listSessionFiles as unknown as { mockResolvedValue(value: unknown): void }).mockResolvedValue({
      files: [{ path: 'src/a.ts', size: BigInt(12), updatedAt: BigInt(1_700_000_000_000) }],
      error: '',
    });
    render(
      <App
        daemonClient={daemon.client}
        initialSettings={desktopSettings()}
        storage={new MemoryStorage()}
      />,
    );
    await screen.findByTestId('app');
    await createSessionViaNewChat();
    await screen.findByTestId('session-session-1');
    fireEvent.click(screen.getByRole('button', { name: '变更' }));
    expect(await screen.findByText('src/a.ts')).toBeTruthy();
    expect(screen.getByText('+new')).toBeTruthy();
    expect(screen.queryByText('diff --git a/src/a.ts b/src/a.ts')).toBeNull();
    expect(screen.queryByText('@@ -1,2 +1,2 @@')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '文件' }));
    fireEvent.click(await screen.findByTestId('folder-src'));
    expect(await screen.findByTestId('file-src/a.ts')).toBeTruthy();
  });
});

describe('[desktop-chat/changes-line-counts] 变更行数来自真实 diff', () => {
  it('未跟踪文件与修改文件显示真实增删行数，不显示 0', async () => {
    const daemon = createFakeDaemon();
    mockChanges(daemon, [
      {
        path: 'hello_world.py',
        status: 'untracked',
        diff: NEW_FILE_DIFF,
        binary: false,
        truncated: false,
      },
      { path: 'src/a.ts', status: 'M', diff: MODIFIED_DIFF, binary: false, truncated: false },
    ]);
    await renderSession(daemon);
    fireEvent.click(screen.getByRole('button', { name: '变更' }));

    const untrackedRow = (await screen.findByTestId('change-hello_world.py')).querySelector(
      'summary',
    );
    expect(untrackedRow?.textContent).toContain('+3');
    expect(untrackedRow?.textContent).not.toContain('-0');
    expect(untrackedRow?.textContent).not.toContain('+0');

    const modifiedRow = screen.getByTestId('change-src/a.ts').querySelector('summary');
    expect(modifiedRow?.textContent).toContain('+1');
    expect(modifiedRow?.textContent).toContain('-1');
  });
});

describe('[desktop-chat/changes-summary] 标题显示文件数与合计', () => {
  it('标题显示文件总数与合计增删行数，且无描述性副标题', async () => {
    const daemon = createFakeDaemon();
    mockChanges(daemon, [
      {
        path: 'hello_world.py',
        status: 'untracked',
        diff: NEW_FILE_DIFF,
        binary: false,
        truncated: false,
      },
      { path: 'src/a.ts', status: 'M', diff: MODIFIED_DIFF, binary: false, truncated: false },
    ]);
    await renderSession(daemon);
    fireEvent.click(screen.getByRole('button', { name: '变更' }));

    const summary = await screen.findByTestId('changes-summary');
    expect(summary.textContent).toContain('2 个文件');
    expect(summary.textContent).toContain('+4');
    expect(summary.textContent).toContain('-1');
    expect(screen.queryByText('当前工作区的文件改动')).toBeNull();
  });
});

describe('[desktop-chat/files-tree-collapsed] 文件树默认折叠', () => {
  it('只显示顶层条目，目录在文件之前，展开不读取内容', async () => {
    const daemon = createFakeDaemon();
    mockFiles(daemon, [
      { path: 'src/lib/b.ts', size: BigInt(1), updatedAt: BigInt(1) },
      { path: 'src/a.ts', size: BigInt(1), updatedAt: BigInt(1) },
      { path: 'README.md', size: BigInt(1), updatedAt: BigInt(1) },
    ]);
    await renderSession(daemon);
    fireEvent.click(screen.getByRole('button', { name: '文件' }));

    expect(await screen.findByTestId('folder-src')).toBeTruthy();
    expect(visibleRows()).toEqual(['folder-src', 'file-README.md']);
    expect(screen.queryByTestId('file-src/a.ts')).toBeNull();

    fireEvent.click(screen.getByTestId('folder-src'));
    expect(visibleRows()).toEqual([
      'folder-src',
      'folder-src/lib',
      'file-src/a.ts',
      'file-README.md',
    ]);
    expect(screen.queryByTestId('file-src/lib/b.ts')).toBeNull();

    fireEvent.click(screen.getByTestId('folder-src/lib'));
    expect(visibleRows()).toEqual([
      'folder-src',
      'folder-src/lib',
      'file-src/lib/b.ts',
      'file-src/a.ts',
      'file-README.md',
    ]);

    fireEvent.click(screen.getByTestId('folder-src'));
    expect(screen.queryByTestId('file-src/a.ts')).toBeNull();
    const readMock = daemon.client.readSessionFile as unknown as { mock: { calls: unknown[][] } };
    expect(readMock.mock.calls).toEqual([]);
  });
});

describe('[desktop-chat/file-preview-content] 点击文件预览全文', () => {
  it('按需读取并展示文本，再次点击使用缓存', async () => {
    const daemon = createFakeDaemon();
    mockFiles(daemon, [{ path: 'src/a.ts', size: BigInt(10), updatedAt: BigInt(7) }]);
    const readMock = daemon.client.readSessionFile as unknown as {
      mockResolvedValue(value: unknown): void;
      mock: { calls: unknown[][] };
    };
    readMock.mockResolvedValue({
      path: 'src/a.ts',
      content: 'hello file',
      size: BigInt(10),
      binary: false,
      truncated: false,
      error: '',
    });
    await renderSession(daemon);
    fireEvent.click(screen.getByRole('button', { name: '文件' }));
    fireEvent.click(await screen.findByTestId('folder-src'));
    fireEvent.click(screen.getByTestId('file-src/a.ts'));

    expect((await screen.findByTestId('file-preview-content')).textContent).toBe('hello file');
    expect(screen.getByText('src/a.ts')).toBeTruthy();
    expect(readMock.mock.calls).toEqual([[{ sessionId: 'session-1', path: 'src/a.ts' }]]);

    fireEvent.click(screen.getByTestId('file-src/a.ts'));
    expect(readMock.mock.calls).toHaveLength(1);
  });

  it('二进制、空文件与超限文件有明确提示', async () => {
    const daemon = createFakeDaemon();
    mockFiles(daemon, [
      { path: 'blob.bin', size: BigInt(4), updatedAt: BigInt(1) },
      { path: 'empty.txt', size: BigInt(0), updatedAt: BigInt(2) },
      { path: 'large.txt', size: BigInt(300000), updatedAt: BigInt(3) },
    ]);
    const readMock = daemon.client.readSessionFile as unknown as {
      mockImplementation(
        handler: (request: { sessionId: string; path: string }) => Promise<unknown>,
      ): void;
    };
    readMock.mockImplementation(async (request) => {
      if (request.path === 'blob.bin') {
        return {
          path: request.path,
          content: '',
          size: BigInt(4),
          binary: true,
          truncated: false,
          error: '',
        };
      }
      if (request.path === 'empty.txt') {
        return {
          path: request.path,
          content: '',
          size: BigInt(0),
          binary: false,
          truncated: false,
          error: '',
        };
      }
      return {
        path: request.path,
        content: 'x',
        size: BigInt(300000),
        binary: false,
        truncated: true,
        error: '',
      };
    });
    await renderSession(daemon);
    fireEvent.click(screen.getByRole('button', { name: '文件' }));

    fireEvent.click(await screen.findByTestId('file-blob.bin'));
    expect(await screen.findByTestId('file-preview-binary')).toBeTruthy();

    fireEvent.click(screen.getByTestId('file-empty.txt'));
    expect(await screen.findByTestId('file-preview-empty-content')).toBeTruthy();

    fireEvent.click(screen.getByTestId('file-large.txt'));
    expect(await screen.findByTestId('file-preview-truncated')).toBeTruthy();
    expect(screen.getByTestId('file-preview-content').textContent).toBe('x');
  });
});

describe('[desktop-chat/files-size-format] 文件大小按量级显示', () => {
  it('文件树与预览头部使用 B/KB/MB 自适应单位', async () => {
    const daemon = createFakeDaemon();
    mockFiles(daemon, [
      { path: 'tiny.txt', size: BigInt(3), updatedAt: BigInt(1) },
      { path: 'half.txt', size: BigInt(1536), updatedAt: BigInt(2) },
      { path: 'big.mp4', size: BigInt(123107516), updatedAt: BigInt(3) },
      { path: 'empty.txt', size: BigInt(0), updatedAt: BigInt(4) },
    ]);
    const readMock = daemon.client.readSessionFile as unknown as {
      mockResolvedValue(value: unknown): void;
    };
    readMock.mockResolvedValue({
      path: 'tiny.txt',
      content: 'abc',
      size: BigInt(3),
      binary: false,
      truncated: false,
      error: '',
    });
    await renderSession(daemon);
    fireEvent.click(screen.getByRole('button', { name: '文件' }));
    await screen.findByTestId('file-tiny.txt');

    expect(screen.getByTestId('file-tiny.txt').textContent).toContain('3 B');
    expect(screen.getByTestId('file-half.txt').textContent).toContain('1.5 KB');
    expect(screen.getByTestId('file-big.mp4').textContent).toContain('117 MB');
    expect(screen.getByTestId('file-empty.txt').textContent).toContain('0 B');

    fireEvent.click(screen.getByTestId('file-tiny.txt'));
    await screen.findByTestId('file-preview-content');
    expect(document.querySelector('.file-preview-meta')?.textContent).toBe('3 B');
  });
});

describe('[desktop-chat/file-preview-error] 预览失败可重试', () => {
  it('错误显示在预览区，重试后展示内容，文件列表保持可用', async () => {
    const daemon = createFakeDaemon();
    mockFiles(daemon, [{ path: 'a.txt', size: BigInt(1), updatedAt: BigInt(1) }]);
    const readMock = daemon.client.readSessionFile as unknown as {
      mockRejectedValueOnce(value: unknown): void;
      mockResolvedValueOnce(value: unknown): void;
    };
    readMock.mockRejectedValueOnce(new Error('读取失败'));
    readMock.mockResolvedValueOnce({
      path: 'a.txt',
      content: 'ok',
      size: BigInt(2),
      binary: false,
      truncated: false,
      error: '',
    });
    await renderSession(daemon);
    fireEvent.click(screen.getByRole('button', { name: '文件' }));
    fireEvent.click(await screen.findByTestId('file-a.txt'));

    expect((await screen.findByTestId('file-preview-error')).textContent).toContain('读取失败');
    expect(screen.getByTestId('file-a.txt')).toBeTruthy();

    fireEvent.click(screen.getByTestId('file-preview-retry'));
    expect((await screen.findByTestId('file-preview-content')).textContent).toBe('ok');
  });
});

describe('[desktop-chat/files-no-subtitle] 文件标题无副标题', () => {
  it('只显示文件标题，不显示描述性小字', async () => {
    const daemon = createFakeDaemon();
    mockFiles(daemon, [{ path: 'README.md', size: BigInt(10), updatedAt: BigInt(1) }]);
    await renderSession(daemon);
    fireEvent.click(screen.getByRole('button', { name: '文件' }));
    await screen.findByTestId('file-README.md');

    expect(screen.queryByText('会话工作区中的文件')).toBeNull();
  });
});

describe('[desktop-chat/files-preview-layout] 文件预览布局', () => {
  it('默认半屏，切全屏后仅禁用聊天，已展开目录、选中项和预览跨布局与标签保留', async () => {
    const daemon = createFakeDaemon({
      session: { ...fakeSession, projectPath: '/Users/a/proj' },
    });
    mockFiles(daemon, [{ path: 'src/a.ts', size: 5n, updatedAt: 1n }]);
    vi.mocked(daemon.client.readSessionFile, { partial: true }).mockResolvedValue({
      path: 'src/a.ts',
      content: 'hello',
      size: 5n,
      binary: false,
      truncated: false,
      error: '',
    });
    await renderSession(daemon);
    fireEvent.click(screen.getByTestId('session-tab-files'));
    const chat = screen.getByTestId('session-chat-pane');
    const input = screen.getByTestId('chat-input') as HTMLTextAreaElement;
    const pane = screen.getByTestId('files-list').closest('.session-pane-overlay');
    expect(pane?.classList.contains('is-drawer')).toBe(true);
    expect(screen.getByTestId('files-layout-drawer').getAttribute('aria-pressed')).toBe('true');
    expect(chat.hasAttribute('inert')).toBe(false);
    fireEvent.change(input, { target: { value: '保留草稿' } });
    fireEvent.click(await screen.findByTestId('folder-src'));
    fireEvent.click(screen.getByTestId('file-src/a.ts'));
    const preview = await screen.findByTestId('file-preview-content');

    fireEvent.click(screen.getByTestId('files-layout-full'));
    expect(pane?.classList.contains('is-drawer')).toBe(false);
    expect(chat.hasAttribute('inert')).toBe(true);
    expect(screen.getByTestId('file-preview-content')).toBe(preview);
    expect(screen.getByTestId('file-src/a.ts').classList.contains('is-active')).toBe(true);

    fireEvent.click(screen.getByTestId('session-tab-chat'));
    expect(chat.hasAttribute('inert')).toBe(false);
    fireEvent.click(screen.getByTestId('session-tab-files'));
    expect(screen.getByTestId('files-layout-full').getAttribute('aria-pressed')).toBe('true');
    expect(chat.hasAttribute('inert')).toBe(true);
    fireEvent.click(screen.getByTestId('files-layout-drawer'));
    expect(screen.getByTestId('files-layout-drawer').getAttribute('aria-pressed')).toBe('true');
    expect(chat.hasAttribute('inert')).toBe(false);
    expect(screen.getByTestId('chat-input')).toBe(input);
    expect(input.value).toBe('保留草稿');
    expect(screen.getByTestId('file-src/a.ts').classList.contains('is-active')).toBe(true);
    expect(screen.getByTestId('file-preview-content').textContent).toBe('hello');
    expect(daemon.client.readSessionFile).toHaveBeenCalledTimes(1);
  });
});

describe('[desktop-chat/files-preview-dismiss] 收起并重新展开文件预览', () => {
  it.each(['session-tab-files', 'files-layout-drawer', 'files-preview-close'])(
    '点击 %s 恢复完整聊天，重新打开保留草稿、目录与文件选择',
    async (trigger) => {
      const daemon = createFakeDaemon();
      mockFiles(daemon, [{ path: 'src/a.ts', size: 5n, updatedAt: 1n }]);
      vi.mocked(daemon.client.readSessionFile, { partial: true }).mockResolvedValue({
        path: 'src/a.ts', content: 'hello', size: 5n, binary: false, truncated: false, error: '',
      });
      await renderSession(daemon);
      const chat = screen.getByTestId('session-chat-pane');
      const input = screen.getByTestId('chat-input') as HTMLTextAreaElement;
      fireEvent.click(screen.getByTestId('session-tab-files'));
      fireEvent.click(await screen.findByTestId('folder-src'));
      fireEvent.click(screen.getByTestId('file-src/a.ts'));
      await screen.findByTestId('file-preview-content');
      expect(chat.closest('.has-drawer')).toBeTruthy();
      fireEvent.change(input, { target: { value: '草稿' } });

      fireEvent.click(screen.getByTestId(trigger));
      expect(screen.queryByTestId('files-list')).toBeNull();
      expect(screen.getByTestId('session-tab-chat').classList.contains('is-active')).toBe(true);
      expect(chat.closest('.has-drawer')).toBeNull();
      expect(chat.hasAttribute('inert')).toBe(false);

      fireEvent.click(screen.getByTestId('session-tab-files'));
      expect(screen.getByTestId('chat-input')).toBe(input);
      expect(input.value).toBe('草稿');
      expect(screen.getByTestId('folder-src').getAttribute('aria-expanded')).toBe('true');
      expect(screen.getByTestId('file-src/a.ts').classList.contains('is-active')).toBe(true);
      expect(screen.getByTestId('file-preview-content').textContent).toBe('hello');
      expect(daemon.client.readSessionFile).toHaveBeenCalledTimes(1);
    },
  );

  it('空文件列表也提供带可访问名称的收起按钮', async () => {
    await renderSession(createFakeDaemon());
    fireEvent.click(screen.getByTestId('session-tab-files'));
    expect(screen.getByText('没有可展示的文件')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '收起文件预览' }));
    expect(screen.queryByTestId('files-list')).toBeNull();
    expect(screen.getByTestId('session-tab-chat').classList.contains('is-active')).toBe(true);
  });
});

describe('[desktop-chat/files-drawer-drop] 半屏文件拖入会话输入框', () => {
  const originalAgentgo = window.agentgo;

  afterAll(() => {
    window.agentgo = originalAgentgo;
  });

  function dragToComposer(source: HTMLElement): void {
    const data = new Map<string, string>();
    const dataTransfer = {
      files: [],
      get types() { return [...data.keys()]; },
      setData: (type: string, value: string) => data.set(type, value),
      getData: (type: string) => data.get(type) ?? '',
    };
    const composer = screen.getByTestId('composer');
    expect(source.draggable).toBe(true);
    fireEvent.dragStart(source, { dataTransfer });
    expect(fireEvent.dragOver(composer, { dataTransfer })).toBe(false);
    expect(composer.classList.contains('is-dragging')).toBe(true);
    fireEvent.drop(composer, { dataTransfer });
    fireEvent.dragEnd(source, { dataTransfer });
    expect(composer.classList.contains('is-dragging')).toBe(false);
  }

  it('文件行和收起目录后的预览路径均可插入绝对路径，保留抽屉且不发送或上传', async () => {
    const projectPath = '/Users/a/proj';
    const path = 'src/My Notes.txt';
    window.agentgo = {
      ...originalAgentgo,
      resolveWorkspaceFilePath: (root, relative) => root + '/' + relative,
    };
    const daemon = createFakeDaemon({ session: { ...fakeSession, projectPath } });
    mockFiles(daemon, [{ path, size: 0n, updatedAt: 1n }]);
    await renderSession(daemon);
    fireEvent.click(screen.getByTestId('session-tab-files'));
    fireEvent.click(await screen.findByTestId('folder-src'));
    const file = screen.getByTestId('file-src/My Notes.txt');
    const input = screen.getByTestId('chat-input') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: '阅读这份文档' } });
    input.setSelectionRange(2, 4);
    dragToComposer(file);
    await waitFor(() => expect(document.activeElement).toBe(input));
    expect(input.value).toBe('阅读 `/Users/a/proj/src/My Notes.txt` 文档');
    expect(input.selectionStart).toBe(input.value.length - 3);

    fireEvent.click(file);
    await screen.findByTestId('file-preview-empty-content');
    fireEvent.click(screen.getByTestId('files-tree-toggle'));
    input.select();
    dragToComposer(screen.getByText(path));
    expect(input.value).toBe('`/Users/a/proj/src/My Notes.txt`');
    expect(screen.getByTestId('files-layout-drawer').getAttribute('aria-pressed')).toBe('true');
    expect(daemon.calls.startTurn).not.toHaveBeenCalled();
    expect(daemon.client.beginAttachment).not.toHaveBeenCalled();
  });
});

describe('[desktop-chat/files-share-external] 预览文件分享到外部应用', () => {
  const originalAgentgo = window.agentgo;
  const target = {
    sessionId: fakeSession.id,
    projectPath: '/Users/a/proj',
    relativePath: 'docs/My Notes.txt',
  };

  afterAll(() => {
    window.agentgo = originalAgentgo;
  });

  async function openPreview(result: 'opened' | 'drag' | 'failed') {
    const share = vi.fn().mockResolvedValueOnce(result).mockResolvedValue('opened');
    const reveal = vi.fn();
    window.agentgo = {
      ...originalAgentgo,
      platform: result === 'drag' ? 'win32' : 'darwin',
      shareWorkspaceFile: share,
      revealWorkspaceFile: reveal,
    };
    const daemon = createFakeDaemon({ session: { ...fakeSession, projectPath: target.projectPath } });
    mockFiles(daemon, [{ path: target.relativePath, size: 0n, updatedAt: 1n }]);
    await renderSession(daemon);
    const input = screen.getByTestId('chat-input') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: '继续编辑' } });
    fireEvent.click(screen.getByTestId('session-tab-files'));
    expect(screen.queryByTestId('file-preview-share')).toBeNull();
    fireEvent.click(await screen.findByTestId('folder-docs'));
    fireEvent.click(screen.getByTestId('file-docs/My Notes.txt'));
    await screen.findByTestId('file-preview-empty-content');
    return { share, reveal, daemon, input };
  }

  it('预览头部分享当前文件，保留预览、草稿与全屏布局', async () => {
    const { share, daemon, input } = await openPreview('opened');
    fireEvent.click(screen.getByTestId('files-layout-full'));
    fireEvent.click(screen.getByTestId('file-preview-share'));
    await waitFor(() => expect(share).toHaveBeenCalledWith(target, 'share'));
    expect(share).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('files-layout-full').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('file-preview-empty-content')).toBeTruthy();
    expect(screen.queryByTestId('file-share-drag')).toBeNull();
    expect(screen.queryByTestId('file-share-error')).toBeNull();
    expect(input.value).toBe('继续编辑');
    expect(daemon.client.beginAttachment).not.toHaveBeenCalled();
    expect(daemon.calls.startTurn).not.toHaveBeenCalled();
  });

  it('[desktop-chat/files-share-drag] 外部拖放卡片仅在用户开始拖动时交给系统', async () => {
    const { share, daemon, input } = await openPreview('drag');
    fireEvent.click(screen.getByTestId('file-preview-share'));
    const card = await screen.findByTestId('file-share-drag');
    expect(card.draggable).toBe(true);
    expect(share).toHaveBeenCalledTimes(1);
    expect(share).toHaveBeenCalledWith(target, 'share');
    fireEvent.dragStart(card, { dataTransfer: { files: [], types: [] } });
    await waitFor(() => expect(share).toHaveBeenNthCalledWith(2, target, 'drag'));
    expect(screen.getByTestId('file-preview-empty-content')).toBeTruthy();
    expect(input.value).toBe('继续编辑');
    expect(daemon.client.beginAttachment).not.toHaveBeenCalled();
    expect(daemon.calls.startTurn).not.toHaveBeenCalled();
  });

  it('[desktop-chat/files-share-drag] 可在文件管理器中定位原件，并手动关闭卡片继续预览', async () => {
    const { share, reveal, input } = await openPreview('drag');
    fireEvent.click(screen.getByTestId('file-preview-share'));
    fireEvent.click(await screen.findByTestId('file-share-reveal'));
    expect(reveal).toHaveBeenCalledWith(target.projectPath, target.relativePath);
    expect(screen.getByTestId('file-share-drag')).toBeTruthy();
    fireEvent.click(screen.getByTestId('file-share-close'));
    expect(screen.queryByTestId('file-share-drag')).toBeNull();
    expect(screen.getByTestId('file-preview-empty-content')).toBeTruthy();
    expect(input.value).toBe('继续编辑');
    expect(share).toHaveBeenCalledTimes(1);
  });

  it('无法分享时提供可读提示，已有预览和草稿保持不变', async () => {
    const { input } = await openPreview('failed');
    fireEvent.click(screen.getByTestId('file-preview-share'));
    expect((await screen.findByTestId('file-share-error')).textContent).toBeTruthy();
    expect(screen.queryByTestId('file-share-drag')).toBeNull();
    expect(screen.getByTestId('file-preview-empty-content')).toBeTruthy();
    expect(input.value).toBe('继续编辑');
  });
});

describe('[desktop-chat/files-pane-collapse] 目录栏收起为窄栏与展开', () => {
  it('入口固定在目录栏顶部，收起后保留窄栏且预览与标签切换保持', async () => {
    const daemon = createFakeDaemon();
    mockFiles(daemon, [{ path: 'notes.txt', size: BigInt(5), updatedAt: BigInt(1) }]);
    (
      daemon.client.readSessionFile as unknown as { mockResolvedValue(value: unknown): void }
    ).mockResolvedValue({
      path: 'notes.txt',
      content: 'hello',
      size: BigInt(5),
      binary: false,
      truncated: false,
      error: '',
    });
    await renderSession(daemon);
    fireEvent.click(screen.getByRole('button', { name: '文件' }));
    fireEvent.click(await screen.findByTestId('file-notes.txt'));
    await screen.findByTestId('file-preview-content');

    const pane = screen.getByTestId('file-tree-pane');
    const toggle = screen.getByTestId('files-tree-toggle');
    expect(pane.contains(toggle)).toBe(true);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(toggle.getAttribute('aria-controls')).toBe('session-files-tree-rows');
    expect(
      document
        .getElementById('session-files-tree-rows')
        ?.contains(screen.getByTestId('file-notes.txt')),
    ).toBe(true);

    fireEvent.click(toggle);

    expect(screen.getByTestId('file-tree-pane')).toBeTruthy();
    const collapsed = screen.getByTestId('files-tree-toggle');
    expect(collapsed).toBe(toggle);
    expect(collapsed.closest('[data-testid="file-tree-pane"]')).toBeTruthy();
    expect(collapsed.getAttribute('aria-expanded')).toBe('false');
    expect(collapsed.getAttribute('aria-controls')).toBeNull();
    expect(collapsed.getAttribute('aria-label')).toBe('展开目录');
    expect(collapsed.getAttribute('title')).toBe('展开目录');
    expect(screen.getByRole('button', { name: '展开目录' })).toBe(collapsed);
    expect(screen.queryByTestId('file-notes.txt')).toBeNull();
    expect(screen.getByTestId('file-preview-content').textContent).toBe('hello');

    fireEvent.click(screen.getByRole('button', { name: '变更' }));
    fireEvent.click(await screen.findByRole('button', { name: '文件' }));
    const restored = await screen.findByTestId('files-tree-toggle');
    expect(restored.closest('[data-testid="file-tree-pane"]')).toBeTruthy();
    expect(restored.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByTestId('file-notes.txt')).toBeNull();
    expect(screen.getByTestId('file-preview-content').textContent).toBe('hello');

    fireEvent.click(restored);
    expect(await screen.findByTestId('file-notes.txt')).toBeTruthy();
    expect(screen.getByTestId('files-tree-toggle').getAttribute('aria-expanded')).toBe('true');
  });
});

describe('[desktop-chat/files-markdown-preview] Markdown 默认渲染', () => {
  it('Markdown 文件默认渲染，非 Markdown 仍为纯文本，切换文件重置', async () => {
    const daemon = createFakeDaemon();
    mockFiles(daemon, [
      { path: 'README.md', size: BigInt(20), updatedAt: BigInt(1) },
      { path: 'notes.txt', size: BigInt(5), updatedAt: BigInt(2) },
    ]);
    (
      daemon.client.readSessionFile as unknown as {
        mockImplementation(
          handler: (request: { sessionId: string; path: string }) => Promise<unknown>,
        ): void;
      }
    ).mockImplementation(async (request) => ({
      path: request.path,
      content:
        request.path === 'README.md' ? '# Title\n\n- item' : 'plain text',
      size: BigInt(10),
      binary: false,
      truncated: false,
      error: '',
    }));
    await renderSession(daemon);
    fireEvent.click(screen.getByRole('button', { name: '文件' }));
    fireEvent.click(await screen.findByTestId('file-README.md'));

    expect(await screen.findByTestId('file-preview-markdown')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Title' })).toBeTruthy();
    expect(screen.getByText('item')).toBeTruthy();
    expect(screen.queryByTestId('file-preview-content')).toBeNull();

    fireEvent.click(screen.getByTestId('file-notes.txt'));
    expect((await screen.findByTestId('file-preview-content')).textContent).toBe('plain text');
    expect(screen.queryByTestId('file-preview-markdown')).toBeNull();

    fireEvent.click(screen.getByTestId('file-README.md'));
    expect(await screen.findByTestId('file-preview-markdown')).toBeTruthy();
    expect(screen.getByTestId('file-preview-mode-preview').getAttribute('aria-pressed')).toBe(
      'true',
    );
    expect(screen.queryByTestId('file-preview-content')).toBeNull();
  });
});

describe('[desktop-chat/files-markdown-source-toggle] 预览与源码切换', () => {
  it('源码显示原始文本，切回预览不重新读取', async () => {
    const daemon = createFakeDaemon();
    mockFiles(daemon, [{ path: 'README.md', size: BigInt(20), updatedAt: BigInt(1) }]);
    const readMock = daemon.client.readSessionFile as unknown as {
      mockResolvedValue(value: unknown): void;
      mock: { calls: unknown[][] };
    };
    readMock.mockResolvedValue({
      path: 'README.md',
      content: '# Title\n\nBody',
      size: BigInt(14),
      binary: false,
      truncated: false,
      error: '',
    });
    await renderSession(daemon);
    fireEvent.click(screen.getByRole('button', { name: '文件' }));
    fireEvent.click(await screen.findByTestId('file-README.md'));
    await screen.findByTestId('file-preview-markdown');

    fireEvent.click(screen.getByTestId('file-preview-mode-source'));
    const source = await screen.findByTestId('file-preview-content');
    expect(source.textContent).toBe('# Title\n\nBody');
    expect(screen.queryByTestId('file-preview-markdown')).toBeNull();

    fireEvent.click(screen.getByTestId('file-preview-mode-preview'));
    expect(await screen.findByTestId('file-preview-markdown')).toBeTruthy();
    expect(readMock.mock.calls).toHaveLength(1);
  });
});

describe('[desktop-chat/files-preview-scroll] 长文档在预览区内滚动', () => {
  it('长 Markdown、源码与纯文本渲染在各自滚动容器内，预览头保持', async () => {
    const daemon = createFakeDaemon();
    const longMarkdown = ['# Title', ...Array.from({ length: 120 }, (_, index) => `段落 ${index}`)].join(
      '\n\n',
    );
    mockFiles(daemon, [
      { path: 'README.md', size: BigInt(longMarkdown.length), updatedAt: BigInt(1) },
      { path: 'notes.txt', size: BigInt(10), updatedAt: BigInt(2) },
    ]);
    (
      daemon.client.readSessionFile as unknown as {
        mockImplementation(
          handler: (request: { sessionId: string; path: string }) => Promise<unknown>,
        ): void;
      }
    ).mockImplementation(async (request) => ({
      path: request.path,
      content: request.path === 'README.md' ? longMarkdown : 'plain text',
      size: BigInt(10),
      binary: false,
      truncated: false,
      error: '',
    }));
    await renderSession(daemon);
    fireEvent.click(screen.getByRole('button', { name: '文件' }));
    fireEvent.click(await screen.findByTestId('file-README.md'));

    // 实际滚动由手动桌面验证覆盖；jsdom 无布局且不加载 styles.css。
    const markdown = await screen.findByTestId('file-preview-markdown');
    expect(markdown.querySelector('[data-testid="file-preview-markdown-body"]')).toBeTruthy();
    expect(markdown.closest('.file-preview-body')).not.toBeNull();
    expect(document.querySelector('.file-preview-head')?.textContent).toContain('README.md');

    fireEvent.click(screen.getByTestId('file-preview-mode-source'));
    const source = await screen.findByTestId('file-preview-content');
    expect(source.textContent).toBe(longMarkdown);
    expect(source.classList.contains('file-preview-content')).toBe(true);
    expect(document.querySelector('.file-preview-head')?.textContent).toContain('README.md');

    fireEvent.click(screen.getByTestId('file-notes.txt'));
    const plain = await screen.findByTestId('file-preview-content');
    expect(plain.textContent).toBe('plain text');
    expect(plain.closest('.file-preview-body')).not.toBeNull();
  });
});

describe('[desktop-chat/files-markdown-image] 工作区图片内嵌', () => {
  it('相对图片内嵌，远程、越界、不支持与读取失败回退替代文本', async () => {
    const daemon = createFakeDaemon();
    mockFiles(daemon, [{ path: 'README.md', size: BigInt(100), updatedAt: BigInt(1) }]);
    (
      daemon.client.readSessionFile as unknown as { mockResolvedValue(value: unknown): void }
    ).mockResolvedValue({
      path: 'README.md',
      content: [
        '# Docs',
        '![diagram](./assets/a.png)',
        '![missing](./assets/missing.png)',
        '![remote](https://example.com/a.png)',
        '![escape](../../secret.png)',
        '![svg](./assets/a.svg)',
      ].join('\n\n'),
      size: BigInt(100),
      binary: false,
      truncated: false,
      error: '',
    });
    const imageMock = daemon.client.readSessionFileImage as unknown as {
      mockImplementation(
        handler: (request: { sessionId: string; path: string }) => Promise<unknown>,
      ): void;
      mock: { calls: Array<[{ sessionId: string; path: string }]> };
    };
    imageMock.mockImplementation(async (request) => {
      if (request.path === 'assets/a.png') {
        return {
          path: request.path,
          data: new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
          mimeType: 'image/png',
          size: BigInt(4),
          error: '',
        };
      }
      return {
        path: request.path,
        data: new Uint8Array(),
        mimeType: '',
        size: BigInt(0),
        error: 'image exceeds size limit',
      };
    });
    await renderSession(daemon);
    fireEvent.click(screen.getByRole('button', { name: '文件' }));
    fireEvent.click(await screen.findByTestId('file-README.md'));

    const image = await screen.findByTestId('file-markdown-image-assets/a.png');
    expect(image.getAttribute('src')).toBe('blob:test-image');
    expect(image.getAttribute('alt')).toBe('diagram');
    expect(await screen.findByText('[missing]')).toBeTruthy();
    expect(screen.getByText('[remote]')).toBeTruthy();
    expect(screen.getByText('[escape]')).toBeTruthy();
    expect(screen.getByText('[svg]')).toBeTruthy();
    expect(imageMock.mock.calls.map(([request]) => request.path).sort()).toEqual([
      'assets/a.png',
      'assets/missing.png',
    ]);
  });
});

describe('[desktop-chat/file-preview-binary-image] 图片二进制预览', () => {
  it('点击图片文件经工作区图片读取展示图片，非图片仍为占位', async () => {
    const daemon = createFakeDaemon();
    mockFiles(daemon, [
      { path: 'photo.png', size: BigInt(1000), updatedAt: BigInt(1) },
      { path: 'blob.bin', size: BigInt(4), updatedAt: BigInt(2) },
    ]);
    (
      daemon.client.readSessionFile as unknown as { mockResolvedValue(value: unknown): void }
    ).mockResolvedValue({
      path: 'photo.png',
      content: '',
      size: BigInt(1000),
      binary: true,
      truncated: false,
      error: '',
    });
    const imageMock = daemon.client.readSessionFileImage as unknown as {
      mockResolvedValue(value: unknown): void;
      mock: { calls: Array<[{ sessionId: string; path: string }]> };
    };
    imageMock.mockResolvedValue({
      path: 'photo.png',
      data: new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
      mimeType: 'image/png',
      size: BigInt(1000),
      error: '',
    });
    await renderSession(daemon);
    fireEvent.click(screen.getByRole('button', { name: '文件' }));

    fireEvent.click(await screen.findByTestId('file-photo.png'));
    const image = await screen.findByTestId('file-preview-image');
    expect(image.getAttribute('src')).toBe('blob:test-image');
    expect(image.getAttribute('alt')).toBe('photo.png');
    expect(screen.queryByTestId('file-preview-binary')).toBeNull();
    expect(imageMock.mock.calls).toEqual([
      [{ sessionId: 'session-1', path: 'photo.png' }],
    ]);

    fireEvent.click(screen.getByTestId('file-blob.bin'));
    expect(await screen.findByTestId('file-preview-binary')).toBeTruthy();
    expect(imageMock.mock.calls).toHaveLength(1);
  });

  it('图片读取失败显示可重试错误，重试成功后展示图片', async () => {
    const daemon = createFakeDaemon();
    mockFiles(daemon, [
      { path: 'big.png', size: BigInt(30 * 1024 * 1024), updatedAt: BigInt(1) },
    ]);
    (
      daemon.client.readSessionFile as unknown as { mockResolvedValue(value: unknown): void }
    ).mockResolvedValue({
      path: 'big.png',
      content: '',
      size: BigInt(30 * 1024 * 1024),
      binary: true,
      truncated: true,
      error: '',
    });
    const imageMock = daemon.client.readSessionFileImage as unknown as {
      mockResolvedValueOnce(value: unknown): void;
      mock: { calls: unknown[] };
    };
    const failure = {
      path: 'big.png',
      data: new Uint8Array(),
      mimeType: '',
      size: BigInt(0),
      error: 'image exceeds size limit',
    };
    imageMock.mockResolvedValueOnce(failure);
    imageMock.mockResolvedValueOnce({
      path: 'big.png',
      data: new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
      mimeType: 'image/png',
      size: BigInt(4),
      error: '',
    });
    await renderSession(daemon);
    fireEvent.click(screen.getByRole('button', { name: '文件' }));
    fireEvent.click(await screen.findByTestId('file-big.png'));

    expect(await screen.findByTestId('file-preview-media-error')).toBeTruthy();
    fireEvent.click(screen.getByTestId('file-preview-media-retry'));
    expect(await screen.findByTestId('file-preview-image')).toBeTruthy();
    expect(imageMock.mock.calls).toHaveLength(2);
  });
});

describe('[desktop-chat/changes-binary-image] 变更图片二进制预览', () => {
  it('点击图片变更打开对话框才读取图片', async () => {
    const daemon = createFakeDaemon();
    mockChanges(daemon, [
      { path: 'assets/photo.png', status: 'M', diff: '', binary: true, truncated: false },
      { path: 'assets/other.png', status: 'M', diff: '', binary: true, truncated: false },
    ]);
    mockFiles(daemon, [
      { path: 'assets/photo.png', size: BigInt(1000), updatedAt: BigInt(1) },
      { path: 'assets/other.png', size: BigInt(1000), updatedAt: BigInt(2) },
    ]);
    const imageMock = daemon.client.readSessionFileImage as unknown as {
      mockResolvedValue(value: unknown): void;
      mock: { calls: Array<[{ sessionId: string; path: string }]> };
    };
    imageMock.mockResolvedValue({
      path: 'assets/photo.png',
      data: new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
      mimeType: 'image/png',
      size: BigInt(1000),
      error: '',
    });
    await renderSession(daemon);
    fireEvent.click(screen.getByRole('button', { name: '变更' }));

    const row = await screen.findByTestId('change-assets/photo.png');
    const open = row.querySelector('button');
    if (open === null) throw new Error('missing change button');
    expect(imageMock.mock.calls).toHaveLength(0);
    expect(screen.queryByTestId('change-preview-dialog')).toBeNull();

    fireEvent.click(open);
    expect(await screen.findByTestId('change-preview-dialog')).toBeTruthy();
    const image = await screen.findByTestId('change-preview-image-assets/photo.png');
    expect(image.getAttribute('src')).toBe('blob:test-image');
    expect(imageMock.mock.calls).toEqual([
      [{ sessionId: 'session-1', path: 'assets/photo.png' }],
    ]);
    expect(screen.queryByTestId('change-binary-assets/photo.png')).toBeNull();

    fireEvent.click(screen.getByTestId('close-change-preview'));
    expect(screen.queryByTestId('change-preview-dialog')).toBeNull();

    fireEvent.click(open);
    await screen.findByTestId('change-preview-dialog');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('change-preview-dialog')).toBeNull();

    fireEvent.click(open);
    const layer = await screen.findByTestId('change-preview-dialog');
    fireEvent.click(layer);
    expect(screen.queryByTestId('change-preview-dialog')).toBeNull();
  });

  it('删除的图片变更不请求图片，其他二进制在对话框中显示占位', async () => {
    const daemon = createFakeDaemon();
    mockChanges(daemon, [
      { path: 'assets/gone.png', status: 'D', diff: '', binary: true, truncated: false },
      { path: 'blob.bin', status: 'M', diff: '', binary: true, truncated: false },
    ]);
    mockFiles(daemon, []);
    const imageMock = daemon.client.readSessionFileImage as unknown as {
      mock: { calls: unknown[] };
    };
    await renderSession(daemon);
    fireEvent.click(screen.getByRole('button', { name: '变更' }));

    const deleted = await screen.findByTestId('change-assets/gone.png');
    const deletedButton = deleted.querySelector('button');
    if (deletedButton === null) throw new Error('missing change button');
    fireEvent.click(deletedButton);
    expect(await screen.findByTestId('change-preview-dialog')).toBeTruthy();
    expect(await screen.findByTestId('change-binary-deleted-assets/gone.png')).toBeTruthy();
    fireEvent.click(screen.getByTestId('close-change-preview'));

    const binary = screen.getByTestId('change-blob.bin');
    const binaryButton = binary.querySelector('button');
    if (binaryButton === null) throw new Error('missing change button');
    fireEvent.click(binaryButton);
    expect(await screen.findByTestId('change-preview-dialog')).toBeTruthy();
    expect(await screen.findByTestId('change-binary-blob.bin')).toBeTruthy();
    expect(imageMock.mock.calls).toHaveLength(0);
  });
});

describe('[desktop-chat/file-preview-binary-video] 视频二进制预览', () => {
  it('点击视频文件加载媒体并渲染原生视频控件', async () => {
    const daemon = createFakeDaemon();
    mockFiles(daemon, [{ path: 'clip.mp4', size: BigInt(8), updatedAt: BigInt(1) }]);
    (
      daemon.client.readSessionFile as unknown as { mockResolvedValue(value: unknown): void }
    ).mockResolvedValue({
      path: 'clip.mp4',
      content: '',
      size: BigInt(8),
      binary: true,
      truncated: false,
      error: '',
    });
    const imageMock = daemon.client.readSessionFileImage as unknown as {
      mock: { calls: unknown[] };
    };
    await renderSession(daemon);
    fireEvent.click(screen.getByRole('button', { name: '文件' }));
    fireEvent.click(await screen.findByTestId('file-clip.mp4'));

    const video = await screen.findByTestId('file-preview-video');
    const src = video.getAttribute('src') ?? '';
    expect(src).toContain('/session-media?');
    expect(src).toContain('sessionId=session-1');
    expect(src).toContain('path=clip.mp4');
    expect(video.hasAttribute('controls')).toBe(true);
    expect(screen.queryByTestId('file-preview-binary')).toBeNull();
    expect(screen.queryByTestId('file-preview-truncated')).toBeNull();
    expect(imageMock.mock.calls).toHaveLength(0);
  });
});

describe('[desktop-chat/changes-binary-video] 变更视频二进制对话框', () => {
  it('点击视频变更在对话框中渲染原生视频控件', async () => {
    const daemon = createFakeDaemon();
    mockChanges(daemon, [
      { path: 'clip.mp4', status: 'M', diff: '', binary: true, truncated: false },
    ]);
    mockFiles(daemon, [{ path: 'clip.mp4', size: BigInt(8), updatedAt: BigInt(1) }]);
    const imageMock = daemon.client.readSessionFileImage as unknown as {
      mock: { calls: unknown[] };
    };
    await renderSession(daemon);
    fireEvent.click(screen.getByRole('button', { name: '变更' }));

    const row = await screen.findByTestId('change-clip.mp4');
    const open = row.querySelector('button');
    if (open === null) throw new Error('missing change button');
    expect(screen.queryByTestId('change-preview-dialog')).toBeNull();
    fireEvent.click(open);

    expect(await screen.findByTestId('change-preview-dialog')).toBeTruthy();
    const video = await screen.findByTestId('change-preview-video-clip.mp4');
    const src = video.getAttribute('src') ?? '';
    expect(src).toContain('/session-media?');
    expect(src).toContain('path=clip.mp4');
    expect(video.hasAttribute('controls')).toBe(true);
    expect(imageMock.mock.calls).toHaveLength(0);
  });
});

describe('[desktop-chat/files-html-browser] HTML 在浏览器中打开', () => {
  const originalAgentgo = window.agentgo;
  const openWorkspaceFile = vi.fn();

  beforeAll(() => {
    window.agentgo = {
      ...(originalAgentgo ?? {}),
      openWorkspaceFile,
    } as unknown as typeof window.agentgo;
  });

  afterAll(() => {
    window.agentgo = originalAgentgo;
  });

  it('HTML 预览头部按钮交给桌面浏览器打开', async () => {
    const daemon = createFakeDaemon({
      session: { ...fakeSession, projectPath: '/Users/a/proj' } as Session,
    });
    mockFiles(daemon, [
      { path: 'index.html', size: BigInt(13), updatedAt: BigInt(1) },
    ]);
    (
      daemon.client.readSessionFile as unknown as {
        mockResolvedValue(value: unknown): void;
      }
    ).mockResolvedValue({
      path: 'index.html',
      content: '<html></html>',
      size: BigInt(13),
      binary: false,
      truncated: false,
      error: '',
    });
    await renderSession(daemon);
    fireEvent.click(screen.getByRole('button', { name: '文件' }));
    fireEvent.click(await screen.findByTestId('file-index.html'));

    fireEvent.click(await screen.findByTestId('file-preview-open-browser'));

    expect(openWorkspaceFile).toHaveBeenCalledWith('/Users/a/proj', 'index.html');
  });
});


describe('[desktop-chat/preview-reveal-in-file-manager] 预览在系统文件管理器中显示', () => {
  const originalAgentgo = window.agentgo;
  const revealWorkspaceFile = vi.fn();

  afterAll(() => {
    window.agentgo = originalAgentgo;
  });

  beforeEach(() => {
    revealWorkspaceFile.mockClear();
  });

  function usePlatform(platform: NodeJS.Platform): void {
    window.agentgo = {
      ...(originalAgentgo ?? {}),
      platform,
      revealWorkspaceFile,
    } as unknown as typeof window.agentgo;
  }

  function projectDaemon(): ReturnType<typeof createFakeDaemon> {
    return createFakeDaemon({
      session: { ...fakeSession, projectPath: '/Users/a/proj' } as Session,
    });
  }

  it('macOS 文件预览按平台文案定位文本、Markdown、图片与视频', async () => {
    usePlatform('darwin');
    const daemon = projectDaemon();
    mockFiles(daemon, [
      { path: 'notes.txt', size: BigInt(5), updatedAt: BigInt(1) },
      { path: 'README.md', size: BigInt(7), updatedAt: BigInt(2) },
      { path: 'photo.png', size: BigInt(4), updatedAt: BigInt(3) },
      { path: 'clip.mp4', size: BigInt(8), updatedAt: BigInt(4) },
    ]);
    const readMock = daemon.client.readSessionFile as unknown as {
      mockImplementation(
        handler: (request: { sessionId: string; path: string }) => Promise<unknown>,
      ): void;
    };
    readMock.mockImplementation(async (request) => {
      if (request.path === 'notes.txt') {
        return {
          path: request.path,
          content: 'plain',
          size: BigInt(5),
          binary: false,
          truncated: false,
          error: '',
        };
      }
      if (request.path === 'README.md') {
        return {
          path: request.path,
          content: '# Title',
          size: BigInt(7),
          binary: false,
          truncated: false,
          error: '',
        };
      }
      return {
        path: request.path,
        content: '',
        size: BigInt(8),
        binary: true,
        truncated: false,
        error: '',
      };
    });
    (
      daemon.client.readSessionFileImage as unknown as {
        mockResolvedValue(value: unknown): void;
      }
    ).mockResolvedValue({
      path: 'photo.png',
      data: new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
      mimeType: 'image/png',
      size: BigInt(4),
      error: '',
    });

    await renderSession(daemon);
    fireEvent.click(screen.getByRole('button', { name: '文件' }));

    fireEvent.click(await screen.findByTestId('file-notes.txt'));
    await screen.findByTestId('file-preview-content');
    const textReveal = await screen.findByTestId('file-preview-reveal');
    expect(textReveal.textContent).toBe('在访达中显示');
    fireEvent.click(textReveal);
    expect(revealWorkspaceFile).toHaveBeenLastCalledWith('/Users/a/proj', 'notes.txt');

    fireEvent.click(await screen.findByTestId('file-README.md'));
    await screen.findByTestId('file-preview-markdown');
    fireEvent.click(screen.getByTestId('file-preview-reveal'));
    expect(revealWorkspaceFile).toHaveBeenLastCalledWith('/Users/a/proj', 'README.md');

    fireEvent.click(await screen.findByTestId('file-photo.png'));
    await screen.findByTestId('file-preview-image');
    fireEvent.click(screen.getByTestId('file-preview-reveal'));
    expect(revealWorkspaceFile).toHaveBeenLastCalledWith('/Users/a/proj', 'photo.png');

    fireEvent.click(await screen.findByTestId('file-clip.mp4'));
    await screen.findByTestId('file-preview-video');
    fireEvent.click(screen.getByTestId('file-preview-reveal'));
    expect(revealWorkspaceFile).toHaveBeenLastCalledWith('/Users/a/proj', 'clip.mp4');
    expect(revealWorkspaceFile).toHaveBeenCalledTimes(4);
  });

  it('Windows 变更二进制预览按平台文案定位，已删除变更无入口', async () => {
    usePlatform('win32');
    const daemon = projectDaemon();
    mockChanges(daemon, [
      { path: 'assets/photo.png', status: 'M', diff: '', binary: true, truncated: false },
      { path: 'assets/gone.png', status: 'D', diff: '', binary: true, truncated: false },
    ]);
    mockFiles(daemon, []);
    (
      daemon.client.readSessionFileImage as unknown as {
        mockResolvedValue(value: unknown): void;
      }
    ).mockResolvedValue({
      path: 'assets/photo.png',
      data: new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
      mimeType: 'image/png',
      size: BigInt(4),
      error: '',
    });

    await renderSession(daemon);
    fireEvent.click(screen.getByRole('button', { name: '变更' }));

    const row = await screen.findByTestId('change-assets/photo.png');
    const open = row.querySelector('button');
    if (open === null) throw new Error('missing change button');
    fireEvent.click(open);
    await screen.findByTestId('change-preview-dialog');
    const reveal = await screen.findByTestId('change-preview-reveal');
    expect(reveal.textContent).toBe('在资源管理器中显示');
    fireEvent.click(reveal);
    expect(revealWorkspaceFile).toHaveBeenLastCalledWith('/Users/a/proj', 'assets/photo.png');
    fireEvent.click(screen.getByTestId('close-change-preview'));

    const deleted = await screen.findByTestId('change-assets/gone.png');
    const deletedButton = deleted.querySelector('button');
    if (deletedButton === null) throw new Error('missing change button');
    fireEvent.click(deletedButton);
    await screen.findByTestId('change-preview-dialog');
    expect(screen.queryByTestId('change-preview-reveal')).toBeNull();
  });

  it('其他平台预览使用文件管理器文案', async () => {
    usePlatform('linux');
    const daemon = projectDaemon();
    mockFiles(daemon, [{ path: 'README.md', size: BigInt(7), updatedAt: BigInt(1) }]);
    (
      daemon.client.readSessionFile as unknown as { mockResolvedValue(value: unknown): void }
    ).mockResolvedValue({
      path: 'README.md',
      content: '# Title',
      size: BigInt(7),
      binary: false,
      truncated: false,
      error: '',
    });

    await renderSession(daemon);
    fireEvent.click(screen.getByRole('button', { name: '文件' }));
    fireEvent.click(await screen.findByTestId('file-README.md'));
    await screen.findByTestId('file-preview-markdown');
    const reveal = await screen.findByTestId('file-preview-reveal');
    expect(reveal.textContent).toBe('在文件管理器中显示');
    fireEvent.click(reveal);
    expect(revealWorkspaceFile).toHaveBeenLastCalledWith('/Users/a/proj', 'README.md');
  });
});
