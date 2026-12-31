export type EventRowKind = 'line' | 'daemon';

/**
 * Durable event envelope. Line rows mirror one Agent transcript JSONL line and
 * carry line metadata; daemon rows are lifecycle events with no transcript
 * content.
 */
export interface EventEnvelope<T = unknown> {
  seq: number;
  sessionId: string;
  turnId?: string;
  type: string;
  payload: T;
  createdAt: number;
  rowKind: EventRowKind;
  uuid?: string;
  parentUuid?: string;
  subpath?: string;
  isSidechain?: boolean;
  timestamp?: string;
  nativeSessionId?: string;
  provider?: string;
}

/** Transient live-stream event; never persisted and has no cursor. */
export interface LiveEventEnvelope<T = unknown> {
  sessionId: string;
  turnId?: string;
  type: string;
  payload: T;
  createdAt: number;
}

export interface EventSink {
  append<T>(event: Omit<EventEnvelope<T>, 'seq' | 'createdAt'>): EventEnvelope<T>;
  readAfter(sessionId: string, cursor: number): EventEnvelope[];
  lastSeq(sessionId: string): number;
}
