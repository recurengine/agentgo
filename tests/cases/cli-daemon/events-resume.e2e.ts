import { afterEach, describe, expect, it, onTestFailed } from 'vitest';
import {
  assistantText,
  collectEventsUntil,
  startDaemon,
  toTestEvent,
  type DaemonProcess,
  type TestEvent,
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

describe('[events/resume-no-gap] 断线后按游标续传', () => {
  it('中途断开后从最后游标继续，不重不漏', async () => {
    const daemon = await setup();
    const created = await daemon.client.createSession({ agentId: 'fake-agent' });
    const sessionId = created.session?.id;
    expect(sessionId).toBeDefined();
    if (sessionId === undefined) return;

    const first: TestEvent[] = [];
    const streaming = (async () => {
      for await (const response of daemon.client.subscribeEvents({
        sessionId,
        afterSeq: 0n,
      })) {
        if (response.event === undefined) continue;
        const event = toTestEvent(response.event);
        first.push(event);
        if (event.rowKind === 'line') break;
      }
    })();
    await daemon.client.startTurn({
      sessionId,
      clientTurnId: 'resume-turn',
      input: 'slow turn',
    });
    await streaming;
    expect(first.some((event) => event.rowKind === 'line')).toBe(true);
    const lastSeq = first.at(-1)?.seq ?? 0;
    expect(lastSeq).toBeGreaterThan(0);

    const resumed = await collectEventsUntil(
      daemon.client,
      sessionId,
      lastSeq,
      (event) => event.type === 'turn.completed',
    );
    expect(resumed.length).toBeGreaterThan(0);
    expect(resumed.every((event) => event.seq > lastSeq)).toBe(true);
    expect(resumed.map((event) => event.seq)).toEqual(
      [...resumed.map((event) => event.seq)].sort((a, b) => a - b),
    );
    expect(new Set(resumed.map((event) => event.seq)).size).toBe(resumed.length);
    expect(resumed.at(-1)?.type).toBe('turn.completed');
    expect(assistantText([...first, ...resumed])).toBe('slow 1slow 2');

    const union = [...first, ...resumed];
    const seqs = union.map((event) => event.seq);
    expect(new Set(seqs).size).toBe(seqs.length);
    const sorted = [...seqs].sort((a, b) => a - b);
    expect(sorted[0]).toBe(1);
    for (let index = 1; index < sorted.length; index += 1) {
      expect(sorted[index]).toBe((sorted[index - 1] ?? 0) + 1);
    }
  });
});
