import { afterEach, describe, expect, it, onTestFailed } from 'vitest';
import { endpointPath } from '@agentgo/config/paths';
import { readEndpoint } from '@agentgo/config/endpoint';
import { createDaemonClient } from '@agentgo/client/daemon';
import { SessionStatus } from '@agentgo/proto/daemon';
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

describe('[desktop-chat/daemon-restart-resubscribe] Daemon 重启恢复', () => {
  it('kill Daemon 后渲染层恢复 endpoint、中断 turn 收敛、下一 turn 完成', async () => {
    const desktop = await startDesktop({ scenario: 'slow' });
    desktops.push(desktop);
    onTestFailed(async () => {
      await desktop.capture();
      await desktop.daemon.capture();
    });
    const { page, daemon, home } = desktop;
    await startProjectSession(page);
    const session = await waitFor(async () => {
      const response = await daemon.client.listSessions({});
      return response.sessions[0] ?? null;
    });
    await daemon.client.startTurn({
      sessionId: session.id,
      clientTurnId: 'desktop-restart-1',
      input: 'slow',
    });
    await waitFor(async () => {
      const response = await daemon.client.getSession({ sessionId: session.id });
      return response.session?.status === SessionStatus.RUNNING ? true : null;
    });

    process.kill(daemon.endpoint.pid, 'SIGKILL');
    const recovered = await waitFor(
      async () => {
        const endpoint = await readEndpoint(endpointPath(home));
        return endpoint !== null && endpoint.pid !== daemon.endpoint.pid ? endpoint : null;
      },
      { timeout: 30_000, description: 'daemon restart' },
    );
    const client = createDaemonClient({
      baseUrl: `http://127.0.0.1:${recovered.port}`,
      token: recovered.token,
    });
    await waitFor(
      async () => {
        const response = await client.getSession({ sessionId: session.id });
        return response.session?.status === SessionStatus.COMPLETED ? true : null;
      },
      { timeout: 30_000, description: 'recovered session completed' },
    );

    await client.startTurn({
      sessionId: session.id,
      clientTurnId: 'desktop-restart-2',
      input: 'hello',
    });
    await waitFor(
      async () => {
        const response = await client.getSession({ sessionId: session.id });
        return response.session?.status === SessionStatus.COMPLETED ? true : null;
      },
      { timeout: 30_000, description: 'next turn complete' },
    );

    await page.getByTestId('session-status').waitFor();
    expect(await page.getByTestId('session-status').textContent()).toBe('completed');
  }, 120_000);
});
