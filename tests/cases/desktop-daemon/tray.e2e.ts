import { afterEach, describe, expect, it } from 'vitest';
import { startDesktop, waitFor, type DesktopProcess } from '../../harness/index.js';

const desktops: DesktopProcess[] = [];

afterEach(async () => {
  await Promise.all(desktops.splice(0).map((desktop) => desktop.close()));
});

describe('[desktop-shell/close-to-tray] 关闭窗口隐藏到托盘', () => {
  it('关窗后窗口隐藏但应用仍运行，关闭应用仍可退出', async () => {
    const desktop = await startDesktop();
    desktops.push(desktop);

    expect(
      await desktop.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length),
    ).toBe(1);

    const snapshot = await waitFor(
      async () => {
        const value = (await desktop.app.evaluate(() => {
          const record = globalThis as unknown as {
            __agentgoTraySnapshot?: () => unknown;
          };
          return record.__agentgoTraySnapshot?.() ?? null;
        })) as {
          status: { state: string };
          tooltip: string;
          iconKey: string;
        } | null;
        return value?.status.state === 'idle' ? value : null;
      },
      { description: 'tray idle state' },
    );
    expect(snapshot.tooltip).toBe('agentgo · 空闲');
    expect(snapshot.iconKey).toBe(process.platform === 'darwin' ? 'mac:normal' : 'colored:brand:-');

    await desktop.page.evaluate(() => {
      window.agentgo.windowControl.close();
    });

    const hidden = await waitFor(
      async () => {
        const visible = await desktop.app.evaluate(({ BrowserWindow }) => {
          const window = BrowserWindow.getAllWindows()[0];
          return window === undefined ? true : window.isVisible();
        });
        return visible ? null : true;
      },
      { description: 'main window hidden' },
    );
    expect(hidden).toBe(true);

    expect(
      await desktop.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length),
    ).toBe(1);
    expect(await desktop.app.evaluate(({ app }) => app.isReady())).toBe(true);
  });
});
