import { afterEach, describe, expect, it, onTestFailed } from 'vitest';
import type { Page } from 'playwright';
import {
  startDesktop,
  startProjectSession,
  type DesktopProcess,
} from '../../harness/index.js';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nXQAAAAASUVORK5CYII=',
  'base64',
);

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

describe('[desktop-chat/image-only-send] 桌面图片输入', () => {
  it('选择图片发送、重开会话仍显示并可查看大图', async () => {
    const desktop = await startDesktop({ scenario: 'happy' });
    desktops.push(desktop);
    onTestFailed(async () => {
      await desktop.capture();
      await desktop.daemon.capture();
    });
    const { page, daemon } = desktop;
    await startProjectSession(page);
    await waitStatus(page, 'completed');

    await page.getByTestId('image-file-input').setInputFiles({
      name: 'shot.png',
      mimeType: 'image/png',
      buffer: PNG,
    });
    await page.waitForSelector('.pending-image.is-ready');
    expect(await page.getByTestId('send').isEnabled()).toBe(true);
    expect(await page.getByTestId('attachment-hint').textContent()).toContain(
      '可能无法看图',
    );

    await page.getByTestId('send').click();
    await page.waitForSelector('[data-testid="attachment-grid"]');
    await waitStatus(page, 'completed');

    const sessions = await daemon.client.listSessions({});
    const sessionId = sessions.sessions[0]?.id;
    expect(sessionId).toBeTruthy();
    if (sessionId === undefined) return;
    expect(sessions.sessions[0]?.title).toBe('shot.png');

    await page.reload();
    await page.getByTestId(`session-${sessionId}`).waitFor();
    await page.getByTestId(`session-${sessionId}`).click();
    await waitStatus(page, 'completed');
    await page.waitForSelector('[data-testid="attachment-grid"]');
    await page.locator('.attachment-tile').first().click();
    await page.getByTestId('attachment-viewer').waitFor();
  });
});
