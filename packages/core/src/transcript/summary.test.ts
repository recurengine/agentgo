import { describe, expect, it } from 'vitest';
import type { ProcessGroup, ToolCallGroup } from './format.js';
import { planApprovalOptionLabel, planApprovalStatusText } from './plan-approval.js';
import {
  itemStatusLabel,
  processGroupSummary,
  sameItemReferences,
  toolGroupSummary,
  transcriptEntryKey,
} from './summary.js';
import { todoStatusLabel, todoStatusSymbol } from './todo.js';
import { appendOptimisticUser, removeOptimisticUser } from './view.js';
import type { TranscriptItem } from './types.js';

const projectLabels = {
  groupProcess: '过程 · {n} 项',
  groupProcessCommand: '命令 {n}',
  groupProcessSearch: '搜索 {n}',
  groupProcessRead: '读取 {n}',
  groupProcessEdit: '修改 {n}',
  groupProcessMcp: 'MCP {n}',
  groupProcessThinking: '思考 {n}',
  groupProcessOther: '其他 {n}',
  groupProcessFailed: '{n} 失败',
};

const toolLabels = {
  groupMcp: 'MCP {server} · {n}',
  groupReadSearch: '{patterns} 搜索 · {files} 读取',
  groupSearchOnly: '{patterns} 搜索',
  groupReadOnly: '{files} 读取',
};

const planLabels = {
  planCanceled: '已取消',
  planSuperseded: '已被取代',
  planError: '出错',
  planResolved: '已处理',
  planResolvedWith: '已选择：{option}',
  planOptionAuto: '自动',
  planOptionAcceptEdits: '接受编辑',
  planOptionManual: '手动',
  planOptionImplement: '实施',
  planOptionImplementFresh: '清空后实施',
  planOptionStay: '留在计划模式',
  planOptionFeedback: '反馈',
};

describe('shared transcript view helpers', () => {
  it('compose process and tool group summaries', () => {
    const group: ProcessGroup = {
      id: 'p1',
      items: [
        { type: 'toolCall', id: 'a', name: 'Bash', kind: 'other' },
        { type: 'reasoning', id: 'b', summary: [], content: [] },
      ],
      counts: { command: 1, search: 0, read: 0, edit: 0, mcp: 0, thinking: 1, other: 0 },
      failedCount: 0,
      runningCount: 0,
    };
    expect(processGroupSummary(group, projectLabels)).toBe('过程 · 2 项 · 命令 1 · 思考 1');

    const toolGroup: ToolCallGroup = {
      type: 'readSearch',
      id: 't1',
      items: [],
      searchCount: 2,
      readCount: 3,
    };
    expect(toolGroupSummary(toolGroup, toolLabels)).toBe('2 搜索 · 3 读取');
  });

  it('resolve plan approval labels and status text', () => {
    const approval = {
      approvalId: 'a1',
      placement: 'post_turn' as const,
      plan: '',
      options: [{ id: 'auto', kind: 'approve' as const }],
      contextUsage: null,
      status: 'approved' as const,
      selectedOptionId: 'auto',
    };
    expect(planApprovalOptionLabel(approval.options[0]!, planLabels)).toBe('自动');
    expect(planApprovalStatusText(approval, planLabels)).toBe('已选择：自动');
  });

  it('share todo status, item status and entry keys', () => {
    expect(todoStatusSymbol('completed')).toBe('✓');
    expect(todoStatusLabel('in_progress', { todoPending: '待处理', todoInProgress: '进行中', todoCompleted: '完成' })).toBe('进行中');
    expect(itemStatusLabel('failed', { running: '运行中', failed: '失败', canceled: '取消' })).toBe('失败');
    const item: TranscriptItem = { type: 'user', id: 'u1', text: 'hi' };
    expect(transcriptEntryKey({ kind: 'item', item })).toBe('item:u1');
    expect(transcriptEntryKey({ kind: 'turnSummary', summary: { turnId: 't1', status: 'completed' } })).toBe('summary:t1');
  });

  it('compares item references and updates optimistic users', () => {
    const a = { id: 'a' };
    const b = { id: 'b' };
    expect(sameItemReferences([a], [a])).toBe(true);
    expect(sameItemReferences([a], [b])).toBe(false);

    const initial = {
      sessionId: 's1',
      status: 'completed' as const,
      items: [] as TranscriptItem[],
      permission: null,
      planApproval: null,
      streamingId: null,
      activeTurnId: null,
      activeTurnStartedAt: null,
      notice: null,
      lastSeq: 0,
      contextUsage: null,
      liveUsage: null,
      durableRows: [],
      optimisticUsers: [],
      liveByTurn: {},
      terminalTurns: [],
    };
    const next = appendOptimisticUser(initial, 'hello', 'c1');
    expect(next.status).toBe('running');
    expect(next.optimisticUsers).toHaveLength(1);
    expect(next.items.at(-1)).toMatchObject({ type: 'user', text: 'hello', optimistic: true });
    const rolledBack = removeOptimisticUser(next, 'c1');
    expect(rolledBack.optimisticUsers).toHaveLength(0);
    expect(rolledBack.status).toBe('completed');
  });
});
