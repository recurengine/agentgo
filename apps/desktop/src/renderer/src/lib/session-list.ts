import { isRecord } from '@agentgo/core/json';
import { SessionStatus } from '@agentgo/proto/daemon';
import type { Event, Session } from '@agentgo/client/daemon';

export {
  compareSessionsByLastUserMessage,
  sortSessionsByLastUserMessage,
} from '@agentgo/core/presentation';

function statusFromSnapshot(value: unknown): SessionStatus | null {
  switch (value) {
    case SessionStatus.COMPLETED:
      return SessionStatus.COMPLETED;
    case SessionStatus.RUNNING:
      return SessionStatus.RUNNING;
    case SessionStatus.PENDING:
      return SessionStatus.PENDING;
    case SessionStatus.ENDED:
      return SessionStatus.ENDED;
    default:
      return null;
  }
}

/**
 * Parse a durable `session.updated` event into the canonical Session snapshot.
 * Returns null for other events or malformed payloads.
 */
export function sessionUpdateFromEvent(event: Event): Session | null {
  if (event.type !== 'session.updated') return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(event.payloadJson);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  const snapshot = parsed.session;
  if (!isRecord(snapshot)) return null;
  if (snapshot.id !== event.sessionId) return null;
  if (typeof snapshot.agentId !== 'string' || snapshot.agentId.length === 0) return null;
  if (typeof snapshot.title !== 'string') return null;
  const status = statusFromSnapshot(snapshot.status);
  if (status === null) return null;
  if (
    typeof snapshot.createdAt !== 'number' ||
    !Number.isInteger(snapshot.createdAt) ||
    typeof snapshot.updatedAt !== 'number' ||
    !Number.isInteger(snapshot.updatedAt) ||
    typeof snapshot.lastUserMessageAt !== 'number' ||
    !Number.isInteger(snapshot.lastUserMessageAt)
  ) {
    return null;
  }
  return {
    ...(snapshot as unknown as Session),
    status,
    createdAt: BigInt(snapshot.createdAt),
    updatedAt: BigInt(snapshot.updatedAt),
    lastUserMessageAt: BigInt(snapshot.lastUserMessageAt),
  };
}

/**
 * Replace an existing session by id or append a new one. Snapshots that omit
 * the runtime-only git status (durable events, action replies) keep the last
 * value fetched by a list read.
 */
export function upsertSession(list: readonly Session[], session: Session): Session[] {
  const index = list.findIndex((item) => item.id === session.id);
  if (index < 0) return [...list, session];
  const next = [...list];
  const previous = next[index];
  const gitStatus =
    session.gitStatus === undefined && previous?.gitStatus !== undefined
      ? previous.gitStatus
      : session.gitStatus;
  const gitBranch =
    session.gitBranch === undefined && previous?.gitBranch !== undefined
      ? previous.gitBranch
      : session.gitBranch;
  next[index] =
    gitStatus === session.gitStatus && gitBranch === session.gitBranch
      ? session
      : {
          ...session,
          ...(gitStatus === undefined ? {} : { gitStatus }),
          ...(gitBranch === undefined ? {} : { gitBranch }),
        };
  return next;
}

function sameModel(prev: Session['desiredModel'], next: Session['desiredModel']): boolean {
  if (prev === next) return true;
  if (prev === undefined || next === undefined) return false;
  return prev.providerId === next.providerId && prev.modelId === next.modelId;
}

function sameNativeContext(
  prev: Session['nativeContext'],
  next: Session['nativeContext'],
): boolean {
  if (prev === next) return true;
  if (prev === undefined || next === undefined) return false;
  return (
    prev.agentId === next.agentId &&
    prev.route === next.route &&
    prev.state === next.state &&
    prev.coveredThroughSeq === next.coveredThroughSeq
  );
}

function sameGitStatus(prev: Session['gitStatus'], next: Session['gitStatus']): boolean {
  if (prev === next) return true;
  if (prev === undefined || next === undefined) return false;
  return (
    prev.state === next.state &&
    prev.branch === next.branch &&
    prev.changeCount === next.changeCount &&
    prev.commitCount === next.commitCount
  );
}

function sameSession(prev: Session | undefined, next: Session): boolean {
  if (prev === undefined) return false;
  if (prev === next) return true;
  return (
    prev.id === next.id &&
    prev.agentId === next.agentId &&
    prev.status === next.status &&
    prev.createdAt === next.createdAt &&
    prev.updatedAt === next.updatedAt &&
    prev.projectId === next.projectId &&
    prev.projectPath === next.projectPath &&
    prev.title === next.title &&
    prev.desiredMode === next.desiredMode &&
    prev.desiredEffort === next.desiredEffort &&
    prev.lastUserMessageAt === next.lastUserMessageAt &&
    sameModel(prev.desiredModel, next.desiredModel) &&
    sameNativeContext(prev.nativeContext, next.nativeContext) &&
    prev.gitBranch === next.gitBranch &&
    sameGitStatus(prev.gitStatus, next.gitStatus)
  );
}

/**
 * Keeps object identity for sessions whose fields did not change between list
 * refreshes so memoized rows and virtualization do not re-render everything
 * every polling interval.
 */
export function reconcileSessions(
  previous: readonly Session[],
  next: readonly Session[],
): Session[] {
  const byId = new Map(previous.map((session) => [session.id, session]));
  let changed = previous.length !== next.length;
  const merged = next.map((session, index) => {
    const old = byId.get(session.id);
    const keep = sameSession(old, session);
    if (!keep) changed = true;
    const value = keep && old !== undefined ? old : session;
    if (previous[index] !== value) changed = true;
    return value;
  });
  return changed ? merged : (previous as Session[]);
}
