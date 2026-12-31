import type { NativeContextRepository } from '../store/native-context-repository.js';
import type { PermissionRepository } from '../store/permission-repository.js';
import type {
  SessionRecord,
  SessionRepository,
} from '../store/session-repository.js';
import type { TurnRepository } from '../store/turn-repository.js';
import type { PlanApprovalTracker } from './plan-approval-tracker.js';
import type { PlanApprovalRecord } from './plan-approval-state.js';

export interface ReconcileInterruptedTurnsDeps {
  sessions: Pick<SessionRepository, 'list'>;
  save(session: SessionRecord): void;
  turns: Pick<TurnRepository, 'listBySession' | 'updateStatus'>;
  permissions: Pick<PermissionRepository, 'listPending' | 'resolve'>;
  planApprovals: Pick<PlanApprovalTracker, 'pendingFromEvents'>;
  nativeContexts: Pick<NativeContextRepository, 'listForSession' | 'markState'>;
  emit(sessionId: string, type: string, payload: unknown, turnId?: string): void;
  now(): number;
}

/**
 * Converges sessions left running/pending by a crashed Daemon. Idempotent:
 * after the first pass the session is completed, so a second pass emits nothing.
 */
export function reconcileInterruptedTurns(deps: ReconcileInterruptedTurnsDeps): void {
  const now = deps.now();
  const pending = deps.planApprovals.pendingFromEvents();
  const pendingBySession = new Map<string, PlanApprovalRecord[]>();
  for (const approval of pending) {
    const list = pendingBySession.get(approval.sessionId) ?? [];
    list.push(approval);
    pendingBySession.set(approval.sessionId, list);
  }
  for (const session of deps.sessions.list()) {
    // The resolved event is the durable terminal state; a second recovery
    // pass folds it and emits nothing.
    for (const approval of pendingBySession.get(session.id) ?? []) {
      deps.emit(
        session.id,
        'plan.approval.resolved',
        {
          approvalId: approval.id,
          optionId: '',
          status: 'canceled',
          error: 'daemon_restarted',
          turnId: approval.turnId,
        },
        approval.turnId,
      );
    }
    if (session.status !== 'running' && session.status !== 'pending') continue;

    for (const turn of deps.turns.listBySession(session.id)) {
      if (turn.status !== 'running') continue;
      deps.turns.updateStatus(turn.id, 'failed', now, {
        code: 'daemon_restarted',
        message: 'Daemon restarted during turn',
      });
      deps.emit(
        session.id,
        'turn.failed',
        {
          turnId: turn.id,
          code: 'daemon_restarted',
          message: 'Daemon restarted during turn',
        },
        turn.id,
      );
    }

    for (const permission of deps.permissions.listPending(session.id)) {
      deps.permissions.resolve(permission.id, false, now);
      deps.emit(session.id, 'permission.resolved', {
        permissionId: permission.id,
        allow: false,
        canceled: true,
      });
    }

    for (const context of deps.nativeContexts.listForSession(session.id)) {
      deps.nativeContexts.markState(
        {
          sessionId: context.sessionId,
          agentId: context.agentId,
          route: context.route,
        },
        'stale',
        now,
        'daemon_restarted',
      );
    }

    session.status = 'completed';
    session.activeTurnId = null;
    session.updatedAt = now;
    deps.save(session);
    deps.emit(session.id, 'session.status.changed', { status: 'completed' });
  }
}
