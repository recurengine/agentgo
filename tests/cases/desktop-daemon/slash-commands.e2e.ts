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

async function openSession(page: Page): Promise<void> {
  await startProjectSession(page);
  await waitStatus(page, 'completed');
}

describe('[desktop-chat/slash-commands] 桌面斜杠命令', () => {
  it('发现、过滤、插入并原样发送当前 Agent 的命令', async () => {
    const desktop = await startDesktop({ scenario: 'commands' });
    desktops.push(desktop);
    onTestFailed(async () => {
      await desktop.capture();
      await desktop.daemon.capture();
    });
    const { page } = desktop;
    await openSession(page);

    await page.getByTestId('chat-input').fill('/');
    await page.getByTestId('command-menu').waitFor();
    await page.getByTestId('command-item-fake-agent-review').waitFor();
    await page.getByTestId('command-item-fake-agent-test').waitFor();

    await page.getByTestId('chat-input').fill('/fake-agent-r');
    expect(await page.getByTestId('command-item-fake-agent-test').count()).toBe(0);
    await page.getByTestId('command-item-fake-agent-review').click();

    await page.waitForFunction(
      () =>
        (document.querySelector('[data-testid="chat-input"]') as HTMLTextAreaElement | null)
          ?.value === '/fake-agent-review ',
    );

    await page.getByTestId('chat-input').fill('/fake-agent-review main');
    await page.getByTestId('send').click();
    await page.getByText('command:/fake-agent-review main').waitFor();
    await waitStatus(page, 'completed');
  });

  it('does not open the menu for ordinary absolute paths', async () => {
    const desktop = await startDesktop({ scenario: 'commands' });
    desktops.push(desktop);
    const { page } = desktop;
    await openSession(page);
    await page.getByTestId('chat-input').fill('/usr/bin is missing');
    expect(await page.getByTestId('command-menu').count()).toBe(0);
  });
});
