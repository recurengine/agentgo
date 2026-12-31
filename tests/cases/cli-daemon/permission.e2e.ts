import { afterEach, describe, expect, it, onTestFailed } from 'vitest';
import { SessionStatus } from '@agentgo/proto/daemon';
import type { DaemonClient } from '@agentgo/client/daemon';
import {
  assistantText,
  payloadOf,
  startDaemon,
  toTestEvent,
  waitFor,
  type DaemonProcess,
  type TestEvent,
} from '../../harness/index.js';

const daemons: DaemonProcess[] = [];

afterEach(async () => {
  await Promise.all(daemons.splice(0).map((daemon) => daemon.cleanup()));
});

async function setup(): Promise<DaemonProcess> {
  const daemon = await startDaemon({ scenario: 'permission' });
  daemons.push(daemon);
  onTestFailed(async () => {
    await daemon.capture();
  });
  return daemon;
}

function openStream(client: DaemonClient, sessionId: string) {
  const events: TestEvent[] = [];
  let resolveDone: () => void = () => undefined;
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve;
  });
  const run = (async () => {
    try {
      for await (const response of client.subscribeEvents({ sessionId, afterSeq: 0n })) {
        if (response.event === undefined) continue;
        const event = toTestEvent(response.event);
        events.push(event);
        if (
          event.type === 'turn.completed' ||
          event.type === 'turn.failed' ||
          event.type === 'turn.canceled'
        ) {
          break;
        }
      }
    } finally {
      resolveDone();
    }
  })();
  return { events, done, run };
}

async function waitForPermission(events: TestEvent[]) {
  return waitFor(() => events.find((event) => event.type === 'permission.requested'));
}

describe('[session-chat/permission-*] 权限待处理与恢复', () => {
  it('允许后 turn 恢复并完成', async () => {
    const daemon = await setup();
    const created = await daemon.client.createSession({ agentId: 'fake-agent' });
    const sessionId = created.session?.id;
    expect(sessionId).toBeDefined();
    if (sessionId === undefined) return;
    const stream = openStream(daemon.client, sessionId);
    const started = await daemon.client.startTurn({
      sessionId,
      clientTurnId: 'permission-allow',
      input: 'need permission',
    });
    expect(started.turn).toBeDefined();

    const requested = await waitForPermission(stream.events);
    const permission = payloadOf(requested);
    expect(permission.kind).toBe('tool');
    const pending = await daemon.client.getSession({ sessionId });
    expect(pending.session?.status).toBe(SessionStatus.PENDING);

    await daemon.client.respondPermission({
      sessionId,
      permissionId: String(permission.permissionId),
      allow: true,
    });
    await stream.done;
    await stream.run;

    const types = stream.events.map((event) => event.type);
    expect(types).toContain('permission.resolved');
    expect(types).toContain('turn.completed');
    expect(types).not.toContain('turn.failed');
    expect(assistantText(stream.events)).toBe('need permission allowed');
    const loaded = await daemon.client.getSession({ sessionId });
    expect(loaded.session?.status).toBe(SessionStatus.COMPLETED);
  });

  it('拒绝后 turn 失败且会话回到 completed', async () => {
    const daemon = await setup();
    const created = await daemon.client.createSession({ agentId: 'fake-agent' });
    const sessionId = created.session?.id;
    expect(sessionId).toBeDefined();
    if (sessionId === undefined) return;
    const stream = openStream(daemon.client, sessionId);
    await daemon.client.startTurn({
      sessionId,
      clientTurnId: 'permission-deny',
      input: 'need permission',
    });
    const requested = await waitForPermission(stream.events);
    const permission = payloadOf(requested);
    await daemon.client.respondPermission({
      sessionId,
      permissionId: String(permission.permissionId),
      allow: false,
    });
    await stream.done;
    await stream.run;

    expect(stream.events.some((event) => event.type === 'turn.failed')).toBe(true);
    const failed = stream.events.find((event) => event.type === 'turn.failed');
    expect(payloadOf(failed ?? stream.events[0]!)).toMatchObject({ code: 'permission_denied' });
    const loaded = await daemon.client.getSession({ sessionId });
    expect(loaded.session?.status).toBe(SessionStatus.COMPLETED);
  });
});
