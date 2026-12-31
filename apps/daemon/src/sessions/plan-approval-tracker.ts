import type { EventRepository } from '../store/event-repository.js';
import {
  applyPlanApprovalError,
  applyPlanApprovalResolution,
  applyPlanApprovalResultTurn,
  foldPlanApprovalEvents,
  type PlanApprovalRecord,
  type PlanApprovalResolution,
} from './plan-approval-state.js';

type PlanApprovalEventSource = Pick<EventRepository, 'listPlanApprovalEvents'>;

interface PlanApprovalState {
  record: PlanApprovalRecord;
}

/**
 * Runtime index over event-sourced plan approvals. Pending approvals created
 * by this process stay here for fast validation and idempotent replies; a
 * cache miss (after a restart) is rebuilt from the session's durable events.
 */
export class PlanApprovalTracker {
  private readonly states = new Map<string, PlanApprovalState>();

  constructor(private readonly events: PlanApprovalEventSource) {}

  create(record: PlanApprovalRecord): void {
    this.states.set(record.id, { record });
  }

  delete(id: string): void {
    this.states.delete(id);
  }

  get(sessionId: string, approvalId: string): PlanApprovalRecord | null {
    const state = this.states.get(approvalId);
    if (state !== undefined) {
      return state.record.sessionId === sessionId ? state.record : null;
    }
    const reconstructed =
      foldPlanApprovalEvents(this.events.listPlanApprovalEvents(sessionId)).get(approvalId) ??
      null;
    // Resolved approvals are safe to cache; a reconstructed pending approval
    // has no live wait handle and must stay uncached so it is rejected.
    if (reconstructed !== null && reconstructed.status !== 'pending') {
      this.states.set(reconstructed.id, { record: reconstructed });
    }
    return reconstructed;
  }

  listPending(sessionId: string): PlanApprovalRecord[] {
    return this.pendingRecords().filter((record) => record.sessionId === sessionId);
  }

  listPendingAll(): PlanApprovalRecord[] {
    return this.pendingRecords();
  }

  /** Pending approvals reconstructed from durable events, newest last. */
  pendingFromEvents(): PlanApprovalRecord[] {
    return [...foldPlanApprovalEvents(this.events.listPlanApprovalEvents()).values()]
      .filter((record) => record.status === 'pending')
      .sort((left, right) => left.createdAt - right.createdAt);
  }

  resolve(
    id: string,
    resolution: PlanApprovalResolution,
    resolvedAt: number,
  ): PlanApprovalRecord | null {
    const state = this.states.get(id);
    if (state === undefined) return null;
    const next = applyPlanApprovalResolution(state.record, resolution, resolvedAt);
    if (next === null) return null;
    state.record = next;
    return next;
  }

  setResultTurn(
    id: string,
    resultTurnId: string,
    resolvedAt: number,
  ): PlanApprovalRecord | null {
    const state = this.states.get(id);
    if (state === undefined) return null;
    state.record = applyPlanApprovalResultTurn(state.record, resultTurnId, resolvedAt);
    return state.record;
  }

  markError(id: string, error: string, resolvedAt: number): PlanApprovalRecord | null {
    const state = this.states.get(id);
    if (state === undefined) return null;
    state.record = applyPlanApprovalError(state.record, error, resolvedAt);
    return state.record;
  }

  deleteForSession(sessionId: string): void {
    for (const [id, state] of this.states) {
      if (state.record.sessionId === sessionId) this.states.delete(id);
    }
  }

  private pendingRecords(): PlanApprovalRecord[] {
    const pending: PlanApprovalRecord[] = [];
    for (const state of this.states.values()) {
      if (state.record.status === 'pending') pending.push(state.record);
    }
    return pending;
  }
}
