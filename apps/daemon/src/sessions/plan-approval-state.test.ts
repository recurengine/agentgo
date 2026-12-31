import { describe, expect, it } from 'vitest';
import type { EventEnvelope } from '@agentgo/core/events';
import { PlanApprovalTracker } from './plan-approval-tracker.js';
import { foldPlanApprovalEvents, type PlanApprovalRecord } from './plan-approval-state.js';

function daemonEvent(
  seq: number,
  type: string,
  payload: Record<string, unknown>,
  turnId = 'turn-1',
  sessionId = 's1',
): EventEnvelope {
  return {
    seq,
    sessionId,
    turnId,
    type,
    payload,
    createdAt: 1_000 + seq,
    rowKind: 'daemon',
  };
}

const requested = daemonEvent(1, 'plan.approval.requested', {
  approvalId: 'approval-1',
  placement: 'post_turn',
  plan: '1. change code',
  options: [
    { id: 'implement', kind: 'approve', targetMode: 'default' },
    { id: 'stay', kind: 'reject' },
  ],
  contextUsage: { usedTokens: 10, windowTokens: 100 },
});

const resolved = daemonEvent(2, 'plan.approval.resolved', {
  approvalId: 'approval-1',
  optionId: 'implement',
  status: 'approved',
  mode: 'default',
  turnId: 'turn-impl',
});

describe('[plan-approval/event-sourced-state] 审批事件折叠', () => {
  it('requested 事件重建 pending 记录', () => {
    const records = foldPlanApprovalEvents([requested]);
    expect(records.get('approval-1')).toMatchObject({
      id: 'approval-1',
      sessionId: 's1',
      turnId: 'turn-1',
      placement: 'post_turn',
      status: 'pending',
      plan: '1. change code',
      contextUsage: { usedTokens: 10, windowTokens: 100 },
    });
  });

  it('resolved 事件写入终态与实现轮', () => {
    const record = foldPlanApprovalEvents([requested, resolved]).get('approval-1');
    expect(record).toMatchObject({
      status: 'approved',
      selectedOptionId: 'implement',
      targetMode: 'default',
      resultTurnId: 'turn-impl',
      resolvedAt: 1_002,
    });
  });

  it('重复 requested 与重复 resolved 幂等', () => {
    const duplicateRequested = daemonEvent(3, 'plan.approval.requested', {
      approvalId: 'approval-1',
      placement: 'post_turn',
      plan: 'different',
      options: [],
    });
    const duplicateResolved = daemonEvent(4, 'plan.approval.resolved', {
      approvalId: 'approval-1',
      optionId: 'stay',
      status: 'rejected',
    });
    const record = foldPlanApprovalEvents([
      requested,
      resolved,
      duplicateRequested,
      duplicateResolved,
    ]).get('approval-1');
    expect(record).toMatchObject({
      status: 'approved',
      selectedOptionId: 'implement',
      plan: '1. change code',
    });
  });

  it('resolved 先于 requested 时不伪造记录', () => {
    const records = foldPlanApprovalEvents([
      daemonEvent(1, 'plan.approval.resolved', {
        approvalId: 'approval-1',
        optionId: 'implement',
        status: 'approved',
      }),
      daemonEvent(2, 'plan.approval.requested', {
        approvalId: 'approval-1',
        placement: 'post_turn',
        plan: '1. change code',
        options: [],
      }),
    ]);
    expect(records.get('approval-1')?.status).toBe('pending');
  });
});

describe('[plan-approval/restart-recovery] 重启后的内存索引', () => {
  function trackerWith(events: EventEnvelope[]): PlanApprovalTracker {
    return new PlanApprovalTracker({
      listPlanApprovalEvents: (sessionId?: string) =>
        sessionId === undefined
          ? events
          : events.filter((event) => event.sessionId === sessionId),
    });
  }

  it('缓存未命中时从事件重建已处理审批', () => {
    const tracker = trackerWith([requested, resolved]);
    expect(tracker.get('s1', 'approval-1')).toMatchObject({
      status: 'approved',
      selectedOptionId: 'implement',
      resultTurnId: 'turn-impl',
    });
    expect(tracker.listPending('s1')).toEqual([]);
  });

  it('重建的 pending 审批没有 live 句柄，不计入 pending', () => {
    const tracker = trackerWith([requested]);
    const record = tracker.get('s1', 'approval-1');
    expect(record?.status).toBe('pending');
    expect(tracker.listPending('s1')).toEqual([]);
    expect(tracker.pendingFromEvents().map((item) => item.id)).toEqual(['approval-1']);
  });

  it('本进程创建的审批可更新、按会话清理', () => {
    const tracker = trackerWith([]);
    const record: PlanApprovalRecord = {
      id: 'approval-live',
      sessionId: 's1',
      turnId: 'turn-1',
      placement: 'in_turn',
      status: 'pending',
      plan: '1. change code',
      options: [{ id: 'implement', kind: 'approve', targetMode: 'default' }],
      contextUsage: null,
      selectedOptionId: null,
      feedback: null,
      targetMode: null,
      resultTurnId: null,
      error: null,
      createdAt: 1_000,
      resolvedAt: null,
    };
    tracker.create(record);
    expect(tracker.listPendingAll().map((item) => item.id)).toEqual(['approval-live']);
    expect(tracker.resolve('approval-live', { status: 'approved' }, 2_000)).toMatchObject({
      status: 'approved',
      resolvedAt: 2_000,
    });
    expect(tracker.resolve('approval-live', { status: 'rejected' }, 3_000)).toBeNull();
    tracker.deleteForSession('s1');
    expect(tracker.get('s1', 'approval-live')).toBeNull();
  });
});
