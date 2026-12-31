import { render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Session } from '@agentgo/client/daemon';
import { App } from './App.js';
import {
  MemoryStorage,
  createFakeDaemon,
  desktopSettings,
  fakeSession,
} from './test-utils.js';

function session(status: number, id: string): Session {
  return { ...fakeSession, id, status } as Session;
}

function renderWithTray(daemon: ReturnType<typeof createFakeDaemon>, language: 'zh-CN' | 'en' = 'zh-CN') {
  const reportTrayStatus = vi.fn();
  vi.stubGlobal('agentgo', {
    platform: 'darwin',
    getDaemonEndpoint: vi.fn(),
    pickDirectory: vi.fn(),
    reportTrayStatus,
  });
  render(
    <App
      daemonClient={daemon.client}
      initialSettings={desktopSettings({ language })}
      storage={new MemoryStorage()}
    />,
  );
  return reportTrayStatus;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('[desktop-shell/tray-status] 渲染进程上报托盘状态', () => {
  it('首份汇总立即上报运行中与计数', async () => {
    const reportTrayStatus = renderWithTray(
      createFakeDaemon({ sessions: [session(2, 'running-1')] }),
    );
    await waitFor(() =>
      expect(reportTrayStatus).toHaveBeenCalledWith({
        status: { state: 'running', running: 1, blocked: 0, language: 'zh-CN' },
      }),
    );
  });

  it('等待确认优先于运行中，并携带语言', async () => {
    const reportTrayStatus = renderWithTray(
      createFakeDaemon({
        sessions: [session(2, 'running-1'), session(3, 'blocked-1')],
      }),
      'en',
    );
    await waitFor(() =>
      expect(reportTrayStatus).toHaveBeenCalledWith({
        status: { state: 'blocked', running: 1, blocked: 1, language: 'en' },
      }),
    );
  });

  it('Daemon 推送计数变化时立即上报，无需等待轮询或聚焦', async () => {
    const daemon = createFakeDaemon({ sessions: [] });
    const reportTrayStatus = renderWithTray(daemon);
    await waitFor(() =>
      expect(reportTrayStatus).toHaveBeenCalledWith({
        status: { state: 'idle', running: 0, blocked: 0, language: 'zh-CN' },
      }),
    );

    daemon.pushTraySummary({ running: 2, pending: 1 });
    await waitFor(() =>
      expect(reportTrayStatus).toHaveBeenCalledWith({
        status: { state: 'blocked', running: 2, blocked: 1, language: 'zh-CN' },
      }),
    );
  });

  it('汇总流断开立即离线清零，重连后恢复实时计数', async () => {
    const daemon = createFakeDaemon({ sessions: [session(2, 'running-1')] });
    const reportTrayStatus = renderWithTray(daemon);
    await waitFor(() =>
      expect(reportTrayStatus).toHaveBeenCalledWith({
        status: { state: 'running', running: 1, blocked: 0, language: 'zh-CN' },
      }),
    );

    daemon.disconnectTraySummary();
    await waitFor(() =>
      expect(reportTrayStatus).toHaveBeenCalledWith({
        status: { state: 'offline', running: 0, blocked: 0, language: 'zh-CN' },
      }),
    );

    daemon.pushTraySummary({ running: 0, pending: 2 });
    await waitFor(
      () =>
        expect(reportTrayStatus).toHaveBeenCalledWith({
          status: { state: 'blocked', running: 0, blocked: 2, language: 'zh-CN' },
        }),
      { timeout: 2_000 },
    );
  });
});
