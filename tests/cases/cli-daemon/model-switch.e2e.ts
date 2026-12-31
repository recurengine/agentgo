import { afterEach, describe, expect, it, onTestFailed } from 'vitest';
import { EffortLevel, SwitchEffectiveAt, SwitchStrategy } from '@agentgo/proto/daemon';
import {
  openEventStream,
  payloadOf,
  startDaemon,
  waitFor,
  type DaemonProcess,
} from '../../harness/index.js';

const daemons: DaemonProcess[] = [];

afterEach(async () => {
  await Promise.all(daemons.splice(0).map((daemon) => daemon.cleanup()));
});

async function setup(): Promise<DaemonProcess> {
  const daemon = await startDaemon({ scenario: 'slow' });
  daemons.push(daemon);
  onTestFailed(async () => {
    await daemon.capture();
  });
  return daemon;
}

describe('[model-switching/set-next-turn] CLI → Daemon 运行中切模型', () => {
  it('当前轮快照不变，下一轮使用新模型并发出快照事件', async () => {
    const daemon = await setup();
    const created = await daemon.client.createSession({ agentId: 'fake-agent' });
    const sessionId = created.session?.id;
    expect(sessionId).toBeDefined();
    if (sessionId === undefined) return;
    expect(created.session?.desiredModel?.modelId).toBe('fake-model-a');

    const first = openEventStream(daemon.client, sessionId);
    const started = await daemon.client.startTurn({
      sessionId,
      clientTurnId: 'e2e-model-turn-1',
      input: 'slow',
    });
    expect(started.snapshot?.model?.modelId).toBe('fake-model-a');
    await waitFor(() => first.events.find((event) => event.type === 'turn.started'));
    const startedEvent = first.events.find((event) => event.type === 'turn.started');
    expect(payloadOf(startedEvent ?? first.events[0]!)).toMatchObject({
      snapshot: { modelRef: { providerId: 'fake', modelId: 'fake-model-a' } },
    });

    const changed = await daemon.client.setSessionModel({
      sessionId,
      model: { providerId: 'fake', modelId: 'fake-model-b' },
      effort: EffortLevel.HIGH,
      clientRequestId: 'e2e-model-request-1',
    });
    expect(changed.effectiveAt).toBe(SwitchEffectiveAt.CURRENT_TURN);
    expect(changed.strategy).toBe(SwitchStrategy.LIVE);
    expect(changed.effortAdjusted).toBe(false);
    const midTurn = await daemon.client.getSession({ sessionId });
    expect(midTurn.session?.desiredModel?.modelId).toBe('fake-model-b');
    expect(started.snapshot?.model?.modelId).toBe('fake-model-a');

    await waitFor(() => first.events.find((event) => event.type === 'turn.completed'));
    await first.done;
    await first.run;
    expect(first.events.some((event) => event.type === 'session.model.changed')).toBe(true);
    const completed = first.events.find((event) => event.type === 'turn.completed');
    expect(payloadOf(completed ?? first.events[0]!)).toMatchObject({
      modelRef: { providerId: 'fake', modelId: 'fake-model-b' },
      route: 'native',
      fallback: false,
    });

    const lastSeq = first.events.at(-1)?.seq ?? 0;
    const second = openEventStream(daemon.client, sessionId, lastSeq);
    const secondStarted = await daemon.client.startTurn({
      sessionId,
      clientTurnId: 'e2e-model-turn-2',
      input: 'slow',
    });
    expect(secondStarted.snapshot?.model?.modelId).toBe('fake-model-b');
    expect(secondStarted.snapshot?.effort).toBe(EffortLevel.HIGH);
    await waitFor(() => second.events.find((event) => event.type === 'turn.completed'));
    await second.done;
    await second.run;
    const secondCompleted = second.events.find((event) => event.type === 'turn.completed');
    expect(payloadOf(secondCompleted ?? second.events[0]!)).toMatchObject({
      modelRef: { providerId: 'fake', modelId: 'fake-model-b' },
    });
  });
});

describe('[model-switching/default-model-new-session] 默认模型', () => {
  it('修改默认模型只影响新会话', async () => {
    const daemon = await setup();
    const existing = await daemon.client.createSession({
      agentId: 'fake-agent',
      model: { providerId: 'fake', modelId: 'fake-model-a' },
      effort: EffortLevel.LOW,
    });
    const existingId = existing.session?.id;
    expect(existingId).toBeDefined();
    if (existingId === undefined) return;
    await daemon.client.setDefaultModel({
      model: { providerId: 'fake', modelId: 'fake-model-b' },
      effort: EffortLevel.HIGH,
    });
    const created = await daemon.client.createSession({ agentId: 'fake-agent' });
    expect(created.session?.desiredModel?.modelId).toBe('fake-model-b');
    expect(created.session?.desiredEffort).toBe(EffortLevel.HIGH);
    const loaded = await daemon.client.getSession({ sessionId: existingId });
    expect(loaded.session?.desiredModel?.modelId).toBe('fake-model-a');
    expect(loaded.session?.desiredEffort).toBe(EffortLevel.LOW);
  });
});
