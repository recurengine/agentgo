import { join } from 'node:path';
import { afterEach, describe, expect, it, onTestFailed } from 'vitest';
import { SessionStatus } from '@agentgo/proto/daemon';
import {
  startDesktop,
  startDesktopWithoutDaemon,
  startProjectSession,
  waitFor,
  type DesktopProcess,
} from '../../harness/index.js';

const desktops: DesktopProcess[] = [];

afterEach(async () => {
  await Promise.all(desktops.splice(0).map((desktop) => desktop.close()));
});

describe('[desktop-shell/app-protocol] Electron 启动', () => {
  it('app:// 加载、Origin 非 null、一次性端点引导与渲染进程直连 Daemon', async () => {
    const desktop = await startDesktop();
    desktops.push(desktop);
    onTestFailed(async () => {
      await desktop.capture();
      await desktop.daemon.capture();
    });
    const { page, daemon } = desktop;

    expect(page.url().startsWith('app://agentgo/')).toBe(true);
    const origin = await page.evaluate(() => window.location.origin);
    expect(origin).toBe('app://agentgo');
    const bridgeKeys = await page.evaluate(() => Object.keys(window.agentgo));
    expect(bridgeKeys).toEqual([
      'platform',
      'updates',
      'getPathForFile',
      'resolveWorkspaceFilePath',
      'showFileContextMenu',
      'onFileContextMenuAction',
      'shareWorkspaceFile',
      'openWorkspaceFile',
      'revealWorkspaceFile',
      'getDaemonEndpoint',
      'writeClipboardText',
      'openDirectory',
      'pickDirectory',
      'setKeepAwake',
      'openPowerSettings',
      'diagnostics',
      'setLanguage',
      'onNavigate',
      'reportTrayStatus',
      'windowControl',
    ]);

    const labels = await page.locator('[data-testid^="nav-"]').allTextContents();
    expect(labels).toEqual([
      '会话',
      '项目',
      'Agent',
      '模型供应商',
      '统计',
      '设置',
    ]);

    await startProjectSession(page);
    const session = await waitFor(async () => {
      const response = await daemon.client.listSessions({});
      return response.sessions[0] ?? null;
    });
    expect(session.agentId).toBe('fake-agent');
    await page.getByTestId(`session-${session.id}`).waitFor();

    const content = await page.content();
    expect(content).not.toContain(daemon.endpoint.token);
  });

  it('[desktop-chat/files-drawer-drop] 项目内打开会话、拖入文件再返回项目', async () => {
    const desktop = await startDesktop();
    desktops.push(desktop);
    onTestFailed(() => desktop.capture());
    const { page, daemon } = desktop;
    await startProjectSession(page);
    const [session] = (await daemon.client.listSessions({})).sessions;
    if (!session) throw new Error('missing project session');

    await page.getByTestId('nav-projects').click();
    const row = page.getByTestId(`project-session-${session.id}`);
    await row.click();
    const chat = page.getByTestId('session-chat-pane');
    const fullChatWidth = (await chat.boundingBox())!.width;
    await page.getByTestId('session-tab-files').click();
    const file = page.getByTestId('file-README.md');
    await file.click();
    await page.getByTestId('file-preview-markdown').waitFor();
    const files = page.getByTestId('files-list');
    const chatBox = await chat.boundingBox();
    const fileBox = await files.boundingBox();
    expect(Math.abs(chatBox!.width - fileBox!.width)).toBeLessThanOrEqual(2);

    const input = page.getByTestId('chat-input');
    await file.dragTo(input);
    const path = join(session.projectPath, 'README.md');
    expect(await input.inputValue()).toBe(/\s/.test(path) ? `\`${path}\`` : path);
    expect(await files.isVisible()).toBe(true);

    // [desktop-chat/files-preview-dismiss] Each close path restores the chat width.
    const draft = await input.inputValue();
    for (const control of ['session-tab-files', 'files-layout-drawer', 'files-preview-close']) {
      await page.getByTestId(control).click();
      await files.waitFor({ state: 'detached' });
      expect((await chat.boundingBox())!.width).toBe(fullChatWidth);
      expect(await input.inputValue()).toBe(draft);
      await page.getByTestId('session-tab-files').click();
      await page.getByTestId('file-preview-markdown').waitFor();
    }
    await page.getByTestId('files-layout-full').click();
    expect(await chat.evaluate((element) => element.hasAttribute('inert'))).toBe(true);
    await page.getByTestId('project-session-back').click();
    await row.waitFor();
    expect(await input.count()).toBe(0);
  });

  it('[desktop-chat/files-share-drag] 分享菜单不可用时按原件路径交给系统拖放', async () => {
    const desktop = await startDesktop();
    desktops.push(desktop);
    onTestFailed(() => desktop.capture());
    const { app, page, daemon } = desktop;
    await startProjectSession(page);
    const [session] = (await daemon.client.listSessions({})).sessions;
    if (!session) throw new Error('missing project session');

    // Intercept both OS handoffs inside this isolated Electron process.
    await app.evaluate(({ ShareMenu, BrowserWindow }) => {
      if (ShareMenu) {
        ShareMenu.prototype.popup = () => { throw new Error('share unavailable'); };
      }
      const window = BrowserWindow.getAllWindows()[0]!;
      window.webContents.startDrag = ({ file }) => {
        Object.assign(globalThis, { testDraggedFile: file });
      };
    });
    const target = {
      sessionId: String(session.id),
      projectPath: session.projectPath,
      relativePath: '.git/config',
    };
    const result = await page.evaluate(
      (file) => window.agentgo.shareWorkspaceFile?.(file, 'share'),
      target,
    );
    expect(result).toBe('failed');

    const input = page.getByTestId('chat-input');
    await input.fill('继续编辑');
    await page.getByTestId('session-tab-files').click();
    await page.getByTestId('file-README.md').click();
    await page.getByTestId('file-preview-share').click();
    const card = page.getByTestId('file-share-drag');
    await card.dispatchEvent('dragstart');
    const file = await waitFor(() => app.evaluate(() =>
      (globalThis as typeof globalThis & { testDraggedFile?: string }).testDraggedFile,
    ));
    expect(file).toBe(join(session.projectPath, 'README.md'));
    await page.keyboard.press('Escape');
    await card.waitFor({ state: 'detached' });
    expect(await input.inputValue()).toBe('继续编辑');
    expect(await page.getByTestId('file-preview-markdown').isVisible()).toBe(true);
  });

  it('[usage-statistics/page] 统计页展示真实 turn 用量', async () => {
    const desktop = await startDesktop();
    desktops.push(desktop);
    onTestFailed(async () => {
      await desktop.capture();
      await desktop.daemon.capture();
    });
    const { page, daemon } = desktop;
    await startProjectSession(page);
    const session = await waitFor(async () => {
      const response = await daemon.client.listSessions({});
      return response.sessions[0] ?? null;
    });
    await daemon.client.startTurn({
      sessionId: session.id,
      clientTurnId: 'stats-e2e-1',
      input: 'hello',
    });
    await waitFor(async () => {
      const response = await daemon.client.getSession({ sessionId: session.id });
      return response.session?.status === SessionStatus.COMPLETED ? true : null;
    });

    await page.getByTestId('nav-statistics').click();
    await page.getByTestId('statistics-page').waitFor();
    await page.getByTestId('stats-kpi-turns').waitFor();
    expect(await page.getByTestId('stats-kpi-turns').textContent()).toContain('1');
    expect(await page.getByTestId('stats-kpi-output').textContent()).toContain('2');
    expect(await page.getByTestId('stats-kpi-requests').textContent()).toContain('1');
    expect(await page.getByTestId('list-pane').count()).toBe(0);
    expect(await page.getByTestId('pane-resizer').count()).toBe(0);

    const rangeTrigger = page.getByTestId('stats-range-trigger');
    await rangeTrigger.click();
    const rangeDialog = page.getByRole('dialog', { name: '时间范围' });
    await rangeDialog.waitFor();
    await rangeDialog.getByRole('button', { name: /近 7 天/ }).click();
    await rangeDialog.waitFor({ state: 'hidden' });
    expect(await rangeTrigger.textContent()).toContain('近 7 天');

    await page.locator('[data-testid="usage-chart"] .recharts-surface').first().waitFor();
    const row = page.locator('table.stats-table tbody tr').first();
    await row.waitFor();
    expect(await row.textContent()).toContain('2');
  });

  it('Daemon 无法启动时显示可诊断错误', async () => {
    const broken = await startDesktopWithoutDaemon();
    try {
      await broken.launched.page.waitForSelector('[data-testid="daemon-error"]', {
        timeout: 30_000,
      });
      const text = await broken.launched.page.getByTestId('daemon-error').textContent();
      expect(text).toContain('Daemon failed to start');
    } finally {
      await broken.close();
    }
  });
});
