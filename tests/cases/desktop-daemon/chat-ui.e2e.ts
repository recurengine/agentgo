import { afterEach, describe, expect, it, onTestFailed } from 'vitest';
import type { Page } from 'playwright';
import {
  startDesktop,
  startProjectSession,
  waitFor,
  type DesktopProcess,
} from '../../harness/index.js';

const desktops: DesktopProcess[] = [];

afterEach(async () => {
  await Promise.all(desktops.splice(0).map((desktop) => desktop.close()));
});

async function waitStatus(page: Page, status: string): Promise<void> {
  await page.waitForFunction(
    (expected) =>
      document.querySelector('[data-testid="session-status"]')?.textContent?.trim() === expected,
    status,
  );
}

async function openSession(page: Page): Promise<void> {
  await startProjectSession(page);
  await waitStatus(page, 'completed');
}

async function send(page: Page, text: string): Promise<void> {
  await page.getByTestId('chat-input').fill(text);
  await page.getByTestId('send').click();
  await page.waitForFunction(() => {
    const status = document
      .querySelector('[data-testid="session-status"]')
      ?.textContent?.trim();
    return status === 'running' || status === 'pending';
  });
}

describe('[desktop-chat/streaming] 桌面会话流式', () => {
  it('创建会话、流式完成、运行中禁用切换、模型下一轮生效与中断', async () => {
    const desktop = await startDesktop({ scenario: 'very-slow' });
    desktops.push(desktop);
    onTestFailed(async () => {
      await desktop.capture();
      await desktop.daemon.capture();
    });
    const { page, daemon } = desktop;
    await openSession(page);
    await send(page, 'hello');

    expect(await page.getByTestId('agent-select').isDisabled()).toBe(true);
    expect(await page.getByTestId('env-select').count()).toBe(0);
    await page.getByTestId('model-tree-trigger').waitFor();
    expect(await page.getByTestId('model-tree-trigger').isEnabled()).toBe(true);
    expect(await page.getByTestId('model-tree-trigger').textContent()).toContain('Fake');
    await page.getByTestId('model-tree-trigger').click();
    expect(await page.getByTestId('model-tree-provider-fake').textContent()).toContain(
      'Fake（官方）',
    );

    await page.waitForFunction(() =>
      document.querySelector('[data-testid="messages"]')?.textContent?.includes('slow 1'),
    );
    await page.getByTestId('model-tree-model-fake/fake-model-b').click();
    await page.keyboard.press('Escape');
    const changed = await waitFor(async () => {
      const response = await daemon.client.listSessions({});
      const session = response.sessions[0];
      return session?.desiredModel?.modelId === 'fake-model-b' ? session : null;
    });
    expect(changed.desiredModel?.modelId).toBe('fake-model-b');

    await waitStatus(page, 'completed');
    await page.waitForFunction(() =>
      document.querySelector('[data-testid="messages"]')?.textContent?.includes('slow 1slow 2'),
    );

    await send(page, 'second');
    await page.locator('[data-testid="composer"] [data-testid="interrupt"]').click();
    await waitStatus(page, 'completed');
    const canceledStatus = page.locator('[data-testid^="turn-status-"]').last();
    await canceledStatus.waitFor();
    expect(await canceledStatus.textContent()).toContain('已取消');
  });
});

describe('[desktop-chat/permission] 桌面权限确认', () => {
  it('待处理显示权限卡片，允许后继续，拒绝后结束', async () => {
    const desktop = await startDesktop({ scenario: 'permission' });
    desktops.push(desktop);
    onTestFailed(async () => {
      await desktop.capture();
      await desktop.daemon.capture();
    });
    const { page } = desktop;
    await openSession(page);
    await send(page, 'go');
    await page.getByTestId('permission-card').waitFor();
    await waitStatus(page, 'pending');
    expect(await page.getByTestId('permission-card').textContent()).toContain('run tests');
    expect(await page.getByTestId('agent-select').isDisabled()).toBe(true);
    expect(await page.getByTestId('model-tree-trigger').isEnabled()).toBe(true);

    await page.getByTestId('perm-allow').click();
    await page.getByText('need permission allowed').waitFor();
    await waitStatus(page, 'completed');

    await send(page, 'again');
    await page.getByTestId('permission-card').waitFor();
    await page.getByTestId('perm-deny').click();
    await page.getByTestId('permission-card').waitFor({ state: 'detached' });
    await waitStatus(page, 'completed');
    const failedStatus = page.locator('[data-testid^="turn-status-"]').last();
    await failedStatus.waitFor();
    expect(await failedStatus.textContent()).toContain('permission denied');
  });
});
