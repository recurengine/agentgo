import { afterEach, describe, expect, it, onTestFailed } from 'vitest';
import type { Page } from 'playwright';
import {
  startDesktop,
  startProjectSession,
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

describe('[desktop-shell/login-boundary] 免登录本地边界', () => {
  it('本地会话可用，环境/组织入口已移除，移动端访问显示登录引导', async () => {
    const desktop = await startDesktop();
    desktops.push(desktop);
    onTestFailed(async () => {
      await desktop.capture();
      await desktop.daemon.capture();
    });
    const { page } = desktop;

    await startProjectSession(page);
    await page.getByTestId('chat-input').fill('hello');
    await page.getByTestId('send').click();
    await page.getByText('hello world').waitFor();
    await waitStatus(page, 'completed');

    expect(await page.getByTestId('nav-environments').count()).toBe(0);
    expect(await page.getByTestId('nav-organizations').count()).toBe(0);

    await page.getByTestId('nav-settings').click();
    await page.getByTestId('settings-nav-mobile').click();
    await page.getByText('登录后可用').waitFor();
    expect(await page.getByTestId('login-qr').count()).toBe(0);
    expect(await page.getByTestId('login-credential').count()).toBe(0);
  });
});
