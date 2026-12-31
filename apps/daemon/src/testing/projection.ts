import type { EventEnvelope } from '@agentgo/core/events';
import type { TranscriptItem } from '@agentgo/core/transcript';
import { buildDurableTranscript } from '@agentgo/core/transcript';
import { SessionStatus } from '@agentgo/proto/daemon';
import type { TestDaemon } from './daemon.js';

export async function waitForIdle(daemon: TestDaemon, sessionId: string): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < 5_000) {
    const response = await daemon.client.getSession({ sessionId });
    if (response.session?.status === SessionStatus.COMPLETED) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('waitForIdle timeout');
}

export async function waitForStatus(
  daemon: TestDaemon,
  sessionId: string,
  status: SessionStatus,
  timeout = 5_000,
): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const response = await daemon.client.getSession({ sessionId });
    if (response.session?.status === status) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`waitForStatus timeout (expected ${SessionStatus[status]})`);
}

export function durableEvents(daemon: TestDaemon, sessionId: string): EventEnvelope[] {
  return daemon.handle.manager.listEvents(sessionId, { afterSeq: 0, limit: 10_000 }).events;
}

export function projectedTranscript(events: readonly EventEnvelope[]): TranscriptItem[] {
  return buildDurableTranscript(events);
}

export function projectedTexts(events: readonly EventEnvelope[]): string[] {
  return projectedTranscript(events).flatMap((item) => {
    if (item.type === 'user' || item.type === 'agentMessage') return [item.text];
    return [];
  });
}
