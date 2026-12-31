import type { DaemonClient } from '@agentgo/client/daemon';
import type { TranscriptItem, TranscriptRow } from '@agentgo/core/transcript';
import { buildDurableTranscript } from '@agentgo/core/transcript';
import type { Event as ProtoEvent } from '@agentgo/client/daemon';

export interface TestEvent {
  seq: number;
  sessionId: string;
  turnId: string;
  type: string;
  payload: unknown;
  rowKind?: 'line' | 'daemon';
  uuid?: string;
  parentUuid?: string;
  subpath?: string;
  isSidechain?: boolean;
  timestamp?: string;
  provider?: string;
}

export function toTestEvent(event: ProtoEvent): TestEvent {
  return {
    seq: Number(event.seq),
    sessionId: event.sessionId,
    turnId: event.turnId ?? '',
    type: event.type,
    payload: JSON.parse(event.payloadJson) as unknown,
    ...(event.rowKind === '' ? {} : { rowKind: event.rowKind as 'line' | 'daemon' }),
    ...(event.uuid === '' ? {} : { uuid: event.uuid }),
    ...(event.parentUuid === '' ? {} : { parentUuid: event.parentUuid }),
    ...(event.subpath === '' ? {} : { subpath: event.subpath }),
    ...(event.isSidechain ? { isSidechain: true } : {}),
    ...(event.timestamp === '' ? {} : { timestamp: event.timestamp }),
    ...(event.provider === '' ? {} : { provider: event.provider }),
  };
}

export async function collectEventsUntil(
  client: DaemonClient,
  sessionId: string,
  afterSeq: number,
  predicate: (event: TestEvent) => boolean,
  timeout = 15_000,
): Promise<TestEvent[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  timer.unref?.();
  const events: TestEvent[] = [];
  try {
    for await (const response of client.subscribeEvents(
      { sessionId, afterSeq: BigInt(afterSeq) },
      { signal: controller.signal },
    )) {
      if (response.event === undefined) continue;
      const event = toTestEvent(response.event);
      events.push(event);
      if (predicate(event)) break;
    }
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
  return events;
}

export async function readSessionEvents(
  client: DaemonClient,
  sessionId: string,
  pageSize = 500,
): Promise<TestEvent[]> {
  const events: TestEvent[] = [];
  let afterSeq = 0n;
  while (true) {
    const page = await client.listSessionEvents({ sessionId, afterSeq, limit: pageSize });
    events.push(...page.events.map(toTestEvent));
    if (page.events.length === 0 || page.events.at(-1)?.seq === afterSeq) break;
    afterSeq = page.events.at(-1)?.seq ?? afterSeq;
    if (afterSeq >= page.lastSeq) break;
  }
  return events;
}

export async function waitForSessionEvent(
  client: DaemonClient,
  sessionId: string,
  type: string,
  timeout = 15_000,
): Promise<TestEvent[]> {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const events = await readSessionEvents(client, sessionId);
    if (events.some((event) => event.type === type)) return events;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`waitForSessionEvent timeout: ${type}`);
}

/** Project durable events (line + daemon rows) into the visible transcript. */
export function projectedTranscript(events: readonly TestEvent[]): TranscriptItem[] {
  return buildDurableTranscript(events.map(toTranscriptRow));
}

export function toTranscriptRow(event: TestEvent): TranscriptRow {
  return {
    type: event.type,
    payload: event.payload,
    seq: event.seq,
    rowKind: event.rowKind ?? 'daemon',
    ...(event.turnId.length === 0 ? {} : { turnId: event.turnId }),
    ...(event.uuid === undefined ? {} : { uuid: event.uuid }),
    ...(event.parentUuid === undefined ? {} : { parentUuid: event.parentUuid }),
    ...(event.subpath === undefined ? {} : { subpath: event.subpath }),
    ...(event.isSidechain === true ? { isSidechain: true } : {}),
    ...(event.timestamp === undefined ? {} : { timestamp: event.timestamp }),
    ...(event.provider === undefined ? {} : { provider: event.provider }),
  };
}

export function userTexts(events: readonly TestEvent[]): string[] {
  return projectedTranscript(events).flatMap((item) =>
    item.type === 'user' ? [item.text] : [],
  );
}

export function assistantText(events: readonly TestEvent[]): string {
  return projectedTranscript(events)
    .flatMap((item) => (item.type === 'agentMessage' ? [item.text] : []))
    .join('');
}

export function payloadOf(event: TestEvent): Record<string, unknown> {
  return typeof event.payload === 'object' && event.payload !== null
    ? (event.payload as Record<string, unknown>)
    : {};
}

export interface OpenEventStream {
  events: TestEvent[];
  done: Promise<void>;
  run: Promise<void>;
}

export function openEventStream(
  client: DaemonClient,
  sessionId: string,
  afterSeq = 0,
): OpenEventStream {
  const events: TestEvent[] = [];
  let resolveDone: () => void = () => undefined;
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve;
  });
  const run = (async () => {
    try {
      for await (const response of client.subscribeEvents({
        sessionId,
        afterSeq: BigInt(afterSeq),
      })) {
        if (response.event === undefined) continue;
        const event = toTestEvent(response.event);
        events.push(event);
        if (
          event.type === 'turn.completed' ||
          event.type === 'turn.failed' ||
          event.type === 'turn.canceled' ||
          event.type === 'session.ended'
        ) {
          break;
        }
      }
    } finally {
      resolveDone();
    }
  })();
  // Tests that intentionally leave a stream open while the daemon shuts down
  // must not surface the transport teardown as an unhandled rejection. The
  // original promise still rejects for tests that await it.
  void run.catch(() => undefined);
  return { events, done, run };
}
