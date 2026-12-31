import { isRecord, parseJsonObject } from '@agentgo/core/json';
import type { MobileEvent, MobileSession } from '@agentgo/core/mobile';

export interface SessionTitleUpdate {
  sessionId: string;
  title: string;
  updatedAt: number;
}

/**
 * Parse the session metadata snapshot carried by a durable `session.updated`
 * event. Malformed payloads and snapshots for another session are ignored.
 */
export function sessionTitleUpdateFromEvent(
  event: MobileEvent,
): SessionTitleUpdate | null {
  if (event.type !== 'session.updated') return null;
  const payload = parseJsonObject(event.payloadJson);
  if (payload === null) return null;
  const session = payload.session;
  if (!isRecord(session)) return null;
  const id = session.id;
  const title = session.title;
  const updatedAt = session.updatedAt;
  if (typeof id !== 'string' || id !== event.sessionId) return null;
  if (typeof title !== 'string') return null;
  if (typeof updatedAt !== 'number' || !Number.isFinite(updatedAt)) return null;
  return { sessionId: id, title, updatedAt };
}

/**
 * Apply a title update to the current session snapshot. Returns the original
 * reference when nothing changes so unrelated metadata updates do not render.
 */
export function mergeSessionTitleUpdate(
  previous: MobileSession | null,
  update: SessionTitleUpdate,
): MobileSession | null {
  if (previous === null || previous.id !== update.sessionId) return previous;
  if (update.updatedAt < previous.updatedAt) return previous;
  if (previous.title === update.title) return previous;
  return { ...previous, title: update.title, updatedAt: update.updatedAt };
}

/**
 * Merge a `get_session` snapshot without letting it clobber a title update
 * that arrived while the request was in flight.
 */
export function mergeFetchedSession(
  previous: MobileSession | null,
  fetched: MobileSession,
): MobileSession {
  if (previous === null || previous.id !== fetched.id) return fetched;
  if (previous.updatedAt <= fetched.updatedAt) return fetched;
  return { ...previous, lastSeq: fetched.lastSeq };
}
