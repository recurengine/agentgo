import { describe, expect, it, vi } from 'vitest';
import type { ToolCallItem, TranscriptItem } from './types.js';
import { toolKind, type TranscriptRow } from './lines.js';
import {
  buildTurnSummaries,
  contextUsageLevel,
  contextUsagePercent,
  diffContent,
  displayPath,
  displayToolName,
  estimateDiffLines,
  fillTemplate,
  formatDuration,
  formatTokenCount,
  groupTranscriptEntries,
  mergeTranscriptItem,
  parseUnifiedDiff,
  stabilizeTranscriptGroupIds,
  summaryText,
  toolCallPreviewView,
  toolCallView,
  type ToolFormatLabels,
} from './format.js';

const labels: ToolFormatLabels = {
  readLines: '已读取 {n} 行',
  wroteLines: '已写入 {n} 行',
  updatedFile: '已更新 {path}（+{add} −{del}）',
  updatedFileNoStats: '已更新 {path}',
  searchFiles: '找到 {n} 个文件',
  taskDone: '完成 {toolUses} 次工具调用',
  taskDoneTokens: '完成 {toolUses} 次工具调用 · {tokens} tokens',
  taskDoneDuration: '完成 {toolUses} 次工具调用 · {duration}',
  taskDoneTokensDuration: '完成 {toolUses} 次工具调用 · {tokens} tokens · {duration}',
};

function tool(overrides: Partial<ToolCallItem> = {}): ToolCallItem {
  return {
    type: 'toolCall',
    id: 'tool-1',
    name: 'Read',
    kind: 'other',
    ...overrides,
  };
}

function reasoningItem(id: string, turnId?: string): TranscriptItem {
  return {
    type: 'reasoning',
    id,
    summary: [],
    content: [],
    ...(turnId === undefined ? {} : { turnId }),
  };
}

function rawItem(id: string, turnId?: string): TranscriptItem {
  return {
    type: 'raw',
    id,
    item: { type: 'agentgo_raw' },
    ...(turnId === undefined ? {} : { turnId }),
  };
}

function userItem(id: string, turnId?: string): TranscriptItem {
  return {
    type: 'user',
    id,
    text: 'hi',
    ...(turnId === undefined ? {} : { turnId }),
  };
}

function agentMessageItem(id: string, turnId?: string): TranscriptItem {
  return {
    type: 'agentMessage',
    id,
    text: 'hello',
    ...(turnId === undefined ? {} : { turnId }),
  };
}

function agentSwitchItem(id: string, turnId?: string): TranscriptItem {
  return {
    type: 'agentSwitch',
    id,
    agentId: 'agent-b',
    ...(turnId === undefined ? {} : { turnId }),
  };
}

function row(overrides: Partial<TranscriptRow>): TranscriptRow {
  return {
    type: 'turn.completed',
    rowKind: 'daemon',
    payload: {},
    ...overrides,
  };
}

describe('toolCallView', () => {
  it('解析 Claude Edit 的 structuredPatch 与增删计数', () => {
    const item = tool({
      name: 'Edit',
      kind: 'fileChange',
      status: 'completed',
      input: { file_path: 'src/a.ts' },
      result: {
        content: [{ type: 'text', text: 'The file has been updated' }],
        structured: {
          filePath: 'src/a.ts',
          oldString: 'old',
          newString: 'new',
          structuredPatch: [
            { oldStart: 10, oldLines: 1, newStart: 10, newLines: 1, lines: ['-old', '+new'] },
          ],
        },
      },
    });
    const view = toolCallView(item);
    expect(view.name).toBe('Edit');
    expect(view.detail).toBe('src/a.ts');
    expect(view.additions).toBe(1);
    expect(view.removals).toBe(1);
    expect(view.diffFiles[0]?.path).toBe('src/a.ts');
    expect(view.previewLines.some((line) => line.kind === 'add' && line.text === 'new')).toBe(true);
    expect(view.summary).toMatchObject({ kind: 'edit', additions: 1, removals: 1 });
    expect(summaryText(view.summary, labels)).toBe('已更新 src/a.ts（+1 −1）');
  });

  it('解析 Claude Bash 输出与退出码并截断预览', () => {
    const item = tool({
      name: 'Bash',
      kind: 'command',
      status: 'completed',
      input: { command: 'npm test' },
      result: { content: 'line 1\nline 2\nline 3\nline 4\nline 5', structured: { exitCode: 0 } },
    });
    const view = toolCallView(item);
    expect(view.detail).toBe('npm test');
    expect(view.exitCode).toBe(0);
    expect(view.fullText).toContain('line 5');
    expect(view.previewLines.map((line) => line.text)).toEqual(['line 1', 'line 2', 'line 3']);
    expect(view.hiddenLineCount).toBe(2);
    expect(view.summary?.kind).toBe('command');
  });

  it('解析 Codex commandExecution 的 aggregatedOutput/exitCode', () => {
    const item = tool({
      name: 'exec_command',
      kind: 'command',
      status: 'completed',
      input: { command: ['npm', 'test'], cwd: '/tmp' },
      result: { aggregatedOutput: 'PASS\nok\nmore', exitCode: 0, command: ['npm', 'test'] },
    });
    const view = toolCallView(item);
    expect(view.displayKind).toBe('command');
    expect(view.detail).toBe('npm test');
    expect(view.exitCode).toBe(0);
    expect(view.previewLines.map((line) => line.text)).toEqual(['PASS', 'ok', 'more']);
    expect(view.hiddenLineCount).toBe(0);
  });

  it('解析 Codex fileChange changes[].diff', () => {
    const item = tool({
      name: 'apply_patch',
      kind: 'fileChange',
      status: 'completed',
      input: { changes: [{ path: 'a.ts', diff: '@@ -1 +1 @@\n-old\n+new' }] },
      result: { changes: [{ path: 'a.ts', diff: '@@ -1 +1 @@\n-old\n+new' }] },
    });
    const view = toolCallView(item);
    expect(view.additions).toBe(1);
    expect(view.removals).toBe(1);
    expect(view.diffFiles[0]?.path).toBe('a.ts');
    expect(view.summary?.kind).toBe('edit');
  });

  it('解析 ACP content[] 的 diff 块', () => {
    const item = tool({
      name: 'edit',
      kind: 'fileChange',
      status: 'completed',
      input: { path: 'x.ts' },
      result: {
        content: [
          { type: 'diff', path: 'x.ts', oldText: 'before', newText: 'after' },
          { type: 'text', text: 'done' },
        ],
      },
    });
    const view = toolCallView(item);
    expect(view.fullText).toBe('done');
    expect(view.additions).toBe(1);
    expect(view.removals).toBe(1);
    expect(view.diffFiles[0]?.path).toBe('x.ts');
  });

  it('Read 只给行数摘要，不展示内容预览', () => {
    const item = tool({
      name: 'Read',
      kind: 'other',
      status: 'completed',
      input: { file_path: 'f.ts' },
      result: { content: 'l1\nl2\nl3\nl4\nl5', structured: { filePath: 'f.ts' } },
    });
    const view = toolCallView(item);
    expect(view.displayKind).toBe('read');
    expect(view.previewLines).toHaveLength(0);
    expect(view.hiddenLineCount).toBe(5);
    expect(view.summary).toMatchObject({ kind: 'read', lines: 5 });
    expect(summaryText(view.summary, labels)).toBe('已读取 5 行');
  });

  it('普通文本的 +/- 行不当作 diff', () => {
    const item = tool({
      name: 'Bash',
      kind: 'command',
      status: 'completed',
      result: '+added\n-removed',
    });
    const view = toolCallView(item);
    expect(view.diffFiles).toHaveLength(0);
    expect(view.additions).toBeUndefined();
    expect(view.removals).toBeUndefined();
    expect(view.previewLines.map((line) => line.text)).toEqual(['+added', '-removed']);
  });

  it('diff 预览优先展示变更行', () => {
    const item = tool({
      name: 'Edit',
      kind: 'fileChange',
      status: 'completed',
      input: { file_path: '/private/tmp/agentgo/workspaces/abc/demo.txt' },
      result: {
        content: 'updated',
        structured: {
          filePath: '/private/tmp/agentgo/workspaces/abc/demo.txt',
          structuredPatch: [
            {
              oldStart: 1,
              oldLines: 1,
              newStart: 1,
              newLines: 1,
              lines: ['-hello', '+world', '\\ No newline at end of file'],
            },
          ],
        },
      },
    });
    const view = toolCallView(item);
    const texts = view.previewLines.map((line) => line.text);
    expect(texts).toContain('hello');
    expect(texts).toContain('world');
    expect(texts).not.toContain(' No newline at end of file');
    expect(view.detail).toBe('demo.txt');
    expect(view.summary?.path).toBe('/private/tmp/agentgo/workspaces/abc/demo.txt');
    expect(summaryText(view.summary, labels)).toContain('demo.txt');
  });

  it('malformed result 不崩溃且不伪造', () => {
    const item = tool({
      name: 'tool',
      kind: 'other',
      status: 'completed',
      result: { content: { nested: { deep: true } } },
    });
    const view = toolCallView(item);
    expect(view.fullText).toBeUndefined();
    expect(view.diffFiles).toHaveLength(0);
    expect(view.previewLines).toHaveLength(0);
    expect(view.summary?.kind).toBe('other');
  });

  it('inProgress 但有结果时按完成显示；最终回合无结果按取消显示', () => {
    const completed = toolCallView(
      tool({ name: 'Bash', kind: 'command', status: 'inProgress', result: 'done' }),
    );
    expect(completed.status).toBe('completed');
    const canceled = toolCallView(
      tool({ name: 'Bash', kind: 'command', status: 'inProgress' }),
      'canceled',
    );
    expect(canceled.status).toBe('canceled');
  });

  it('格式化 MCP 名称与参数摘要', () => {
    expect(displayToolName('mcp__server__tool')).toBe('server.tool');
    const view = toolCallView(
      tool({
        name: 'mcp__server__tool',
        kind: 'mcp',
        status: 'completed',
        input: { query: 'hello', arguments: { x: 1 } },
        result: { content: 'mcp result' },
      }),
    );
    expect(view.name).toBe('server.tool');
    expect(view.detail).toBe('hello');
    expect(view.displayKind).toBe('mcp');
    expect(view.fullText).toBe('mcp result');
  });

  it('长工作区路径在摘要中缩短', () => {
    expect(displayPath('/private/tmp/agentgo/workspaces/abc/src/a.ts')).toBe('src/a.ts');
    expect(displayPath('/var/log/agentgo/out.txt')).toBe('…/agentgo/out.txt');
    expect(displayPath('src/a.ts')).toBe('src/a.ts');
  });

  it('TodoWrite 不归类为文件写入并解析清单', () => {
    expect(toolKind('TodoWrite')).toBe('other');
    const item = tool({
      name: 'TodoWrite',
      kind: 'other',
      status: 'completed',
      input: {
        todos: [
          { content: 'done', status: 'completed' },
          { content: 'next', status: 'in_progress' },
        ],
      },
    });
    const view = toolCallView(item);
    expect(view.displayKind).toBe('todo');
    expect(view.summary?.kind).toBe('todo');
    expect(view.todo?.completed).toBe(1);
    expect(view.todo?.total).toBe(2);
    expect(view.previewLines).toHaveLength(0);
  });

  it('Write 预览写入内容前 10 行', () => {
    const content = Array.from({ length: 12 }, (_, index) => `line ${index + 1}`).join('\n');
    const item = tool({
      name: 'Write',
      kind: 'fileChange',
      status: 'completed',
      input: { file_path: 'a.txt', content },
      result: { content: 'created' },
    });
    const view = toolCallView(item);
    expect(view.displayKind).toBe('write');
    expect(view.previewLines).toHaveLength(10);
    expect(view.previewLines[0]?.text).toBe('line 1');
    expect(view.previewLines[9]?.text).toBe('line 10');
    expect(view.hiddenLineCount).toBe(2);
  });

  it('错误结果预览 10 视觉行', () => {
    const text = Array.from({ length: 15 }, (_, index) => `error ${index + 1}`).join('\n');
    const item = tool({
      name: 'Bash',
      kind: 'command',
      status: 'completed',
      isError: true,
      result: { content: text },
    });
    const view = toolCallView(item);
    expect(view.status).toBe('failed');
    expect(view.previewLines).toHaveLength(10);
    expect(view.hiddenLineCount).toBe(5);
  });

  it('超大 diff 只显示统计 gate', () => {
    const lines = Array.from({ length: 4_001 }, () => '+x');
    const item = tool({
      name: 'Edit',
      kind: 'fileChange',
      status: 'completed',
      input: { file_path: 'a.ts' },
      result: {
        content: 'updated',
        structured: {
          filePath: 'a.ts',
          structuredPatch: [{ oldStart: 1, oldLines: 0, newStart: 1, newLines: 4_001, lines }],
        },
      },
    });
    const view = toolCallView(item);
    expect(view.diffOversized).toBe(true);
    expect(view.previewLines).toHaveLength(0);
    expect(view.diffEstimatedLines).toBeGreaterThan(4_000);
    expect(estimateDiffLines(view.diffFiles, 60)).toBe(view.diffEstimatedLines);
  });

  it('Task 摘要包含耗时并生成子代理视图', () => {
    const item = tool({
      name: 'Task',
      kind: 'other',
      status: 'completed',
      startedAt: 1_000,
      completedAt: 6_000,
      input: { description: 'Explore', prompt: 'Find the code' },
      result: {
        content: 'report',
        structured: { totalToolUseCount: 3, totalTokens: 1_200 },
      },
      subagentItems: [{ type: 'agentMessage', id: 'sub-1', text: 'working' }],
    });
    const view = toolCallView(item);
    expect(view.displayKind).toBe('task');
    expect(view.subagent?.prompt).toBe('Find the code');
    expect(view.subagent?.messages[0]?.text).toBe('working');
    expect(summaryText(view.summary, labels)).toContain('5s');
  });
});

describe('tool grouping', () => {
  it('[desktop-chat/tool-group-read-search][mobile-workspace/tool-group-read-search] 连续 Read/Search 合并，单次也折叠', () => {
    const items: TranscriptItem[] = [
      tool({ id: 'r1', name: 'Read', turnId: 't1', input: { file_path: 'a.ts' }, result: 'a' }),
      tool({ id: 'r2', name: 'Grep', turnId: 't1', input: { pattern: 'foo' }, result: 'x' }),
      tool({ id: 'r3', name: 'Read', turnId: 't1', input: { file_path: 'b.ts' }, result: 'b' }),
    ];
    const entries = groupTranscriptEntries(items, new Map());
    expect(entries).toHaveLength(1);
    const entry = entries[0];
    expect(entry?.kind).toBe('toolGroup');
    if (entry?.kind !== 'toolGroup') return;
    expect(entry.group.type).toBe('readSearch');
    expect(entry.group.id).toBe('group-r1');
    expect(entry.group.items).toHaveLength(3);
    expect(entry.group.searchCount).toBe(1);
    expect(entry.group.readCount).toBe(2);

    const single = groupTranscriptEntries(
      [tool({ id: 'solo', name: 'Read', turnId: 't1', input: { file_path: 'a.ts' } })],
      new Map(),
    );
    expect(single[0]?.kind).toBe('toolGroup');
    if (single[0]?.kind !== 'toolGroup') return;
    expect(single[0].group.items).toHaveLength(1);
    expect(single[0].group.readCount).toBe(1);

    const singleOff = groupTranscriptEntries(
      [tool({ id: 'solo-off', name: 'Grep', turnId: 't1', input: { pattern: 'foo' } })],
      new Map(),
      { mergeProcessSteps: true },
    );
    expect(singleOff[0]?.kind).toBe('toolGroup');
    if (singleOff[0]?.kind !== 'toolGroup') return;
    expect(singleOff[0].group.type).toBe('readSearch');
    expect(singleOff[0].group.searchCount).toBe(1);
  });

  it('不跨 turn 合并', () => {
    const entries = groupTranscriptEntries(
      [
        tool({ id: 'r1', name: 'Read', turnId: 't1', input: { file_path: 'a.ts' } }),
        tool({ id: 'r2', name: 'Read', turnId: 't2', input: { file_path: 'b.ts' } }),
      ],
      new Map(),
    );
    expect(entries.map((entry) => entry.kind)).toEqual(['toolGroup', 'toolGroup']);
  });

  it('[desktop-chat/tool-switch-display][mobile-workspace/tool-switch-display] 开关控制命令/编辑为过程摘要或独立工具块', () => {
    const items: TranscriptItem[] = [
      tool({
        id: 'c1',
        name: 'exec_command',
        kind: 'command',
        turnId: 't1',
        input: { command: 'ls' },
      }),
      tool({
        id: 'e1',
        name: 'Edit',
        kind: 'fileChange',
        turnId: 't1',
        input: { file_path: 'a.ts' },
      }),
    ];
    const off = groupTranscriptEntries(items, new Map(), { mergeProcessSteps: false });
    expect(off.map((entry) => entry.kind)).toEqual(['item', 'item']);
    const offSingle = groupTranscriptEntries(
      [tool({ id: 'c2', name: 'exec_command', kind: 'command', turnId: 't1' })],
      new Map(),
      { mergeProcessSteps: false },
    );
    expect(offSingle[0]?.kind).toBe('item');

    const on = groupTranscriptEntries(items, new Map(), { mergeProcessSteps: true });
    expect(on.map((entry) => entry.kind)).toEqual(['processGroup']);
    if (on[0]?.kind !== 'processGroup') return;
    expect(on[0].group.items.map((item) => item.id)).toEqual(['c1', 'e1']);
    const onSingle = groupTranscriptEntries(
      [tool({ id: 'c3', name: 'exec_command', kind: 'command', turnId: 't1' })],
      new Map(),
      { mergeProcessSteps: true },
    );
    expect(onSingle[0]?.kind).toBe('processGroup');
  });

  it('[desktop-chat/tool-switch-display][mobile-workspace/tool-switch-display] 读/搜索摘要不会挂接紧随的运行中工具为子行', () => {
    const entries = groupTranscriptEntries(
      [
        tool({ id: 'r1', name: 'Read', turnId: 't1', input: { file_path: 'a.ts' }, status: 'completed' }),
        tool({
          id: 'c1',
          name: 'Bash',
          kind: 'command',
          turnId: 't1',
          status: 'inProgress',
          input: { command: 'ls', description: 'List files' },
        }),
      ],
      new Map(),
    );
    expect(entries.map((entry) => entry.kind)).toEqual(['toolGroup', 'item']);
    const group = entries[0];
    if (group?.kind !== 'toolGroup') return;
    expect(group.group.items.map((item) => item.id)).toEqual(['r1']);

    const completed = groupTranscriptEntries(
      [
        tool({ id: 'r1', name: 'Read', turnId: 't1', input: { file_path: 'a.ts' }, status: 'completed' }),
        tool({
          id: 'c1',
          name: 'Bash',
          kind: 'command',
          turnId: 't1',
          status: 'completed',
          input: { command: 'ls' },
        }),
      ],
      new Map(),
    );
    expect(completed.map((entry) => entry.kind)).toEqual(['toolGroup', 'item']);
  });

  it('[desktop-chat/tool-group-mcp][mobile-workspace/tool-group-mcp] 同一 MCP server 连续调用合并，不同 server 不合并', () => {
    const items: TranscriptItem[] = [
      tool({ id: 'm1', name: 'mcp__slack__post', kind: 'mcp', turnId: 't1' }),
      tool({ id: 'm2', name: 'mcp__slack__read', kind: 'mcp', turnId: 't1' }),
      tool({ id: 'm3', name: 'mcp__github__read', kind: 'mcp', turnId: 't1' }),
    ];
    const entries = groupTranscriptEntries(items, new Map());
    expect(entries.map((entry) => entry.kind)).toEqual(['toolGroup', 'item']);
    const group = entries[0];
    if (group?.kind !== 'toolGroup') return;
    expect(group.group.server).toBe('slack');
    expect(group.group.count).toBe(2);
  });

  it('[desktop-chat/tool-group-turn-summary][mobile-workspace/tool-group-turn-summary] turn summary 仍插在分组之后', () => {
    const items: TranscriptItem[] = [
      tool({ id: 'r1', name: 'Read', turnId: 't1', input: { file_path: 'a.ts' } }),
      tool({ id: 'r2', name: 'Read', turnId: 't1', input: { file_path: 'b.ts' } }),
    ];
    const summaries = buildTurnSummaries([
      row({ type: 'turn.started', turnId: 't1', createdAt: 1_000, payload: { turnId: 't1' } }),
      row({
        type: 'turn.completed',
        turnId: 't1',
        createdAt: 3_000,
        payload: { turnId: 't1', usage: { inputTokens: 2, outputTokens: 1 } },
      }),
    ]);
    const entries = groupTranscriptEntries(items, summaries);
    expect(entries.map((entry) => entry.kind)).toEqual(['toolGroup', 'turnSummary']);
  });
});

describe('process grouping', () => {
  it('[desktop-chat/process-group-merge][mobile-workspace/process-group-merge] 合并工具、thinking 与 raw', () => {
    const items: TranscriptItem[] = [
      tool({
        id: 'c1',
        name: 'exec_command',
        kind: 'command',
        turnId: 't1',
        input: { command: 'ls' },
        result: 'a',
      }),
      reasoningItem('th1', 't1'),
      tool({
        id: 'w1',
        name: 'web_search',
        kind: 'webSearch',
        turnId: 't1',
        input: { query: 'agentgo' },
        result: 'r',
      }),
      rawItem('raw1', 't1'),
    ];
    const entries = groupTranscriptEntries(items, new Map(), { mergeProcessSteps: true });
    expect(entries).toHaveLength(1);
    const entry = entries[0];
    expect(entry?.kind).toBe('processGroup');
    if (entry?.kind !== 'processGroup') return;
    expect(entry.group.id).toBe('process-c1');
    expect(entry.group.items.map((item) => item.id)).toEqual(['c1', 'th1', 'w1', 'raw1']);
    expect(entry.group.counts).toMatchObject({
      command: 1,
      search: 1,
      thinking: 1,
      other: 1,
    });
  });

  it('[mobile-workspace/process-group-boundaries] 在用户消息、助手文本、agentSwitch 与 turn 处断开', () => {
    const entries = groupTranscriptEntries(
      [
        tool({ id: 'c1', name: 'exec_command', kind: 'command', turnId: 't1' }),
        reasoningItem('th1', 't1'),
        userItem('u1', 't1'),
        tool({ id: 'c2', name: 'exec_command', kind: 'command', turnId: 't2' }),
        agentMessageItem('m1', 't2'),
        tool({ id: 'c3', name: 'exec_command', kind: 'command', turnId: 't2' }),
        reasoningItem('th2', 't2'),
        agentSwitchItem('sw1', 't2'),
        tool({ id: 'c4', name: 'exec_command', kind: 'command', turnId: 't2' }),
        reasoningItem('th3', 't2'),
      ],
      new Map(),
      { mergeProcessSteps: true },
    );
    expect(entries.map((entry) => entry.kind)).toEqual([
      'processGroup',
      'item',
      'processGroup',
      'item',
      'processGroup',
      'item',
      'processGroup',
    ]);
  });

  it('[desktop-chat/process-group-boundaries] Todo 与 Task 保持独立并中断过程组', () => {
    const entries = groupTranscriptEntries(
      [
        tool({ id: 'c1', name: 'exec_command', kind: 'command', turnId: 't1' }),
        reasoningItem('th1', 't1'),
        tool({ id: 'todo1', name: 'TodoWrite', kind: 'fileChange', turnId: 't1' }),
        tool({ id: 'task1', name: 'Task', kind: 'other', turnId: 't1' }),
        tool({ id: 'c2', name: 'exec_command', kind: 'command', turnId: 't1' }),
        reasoningItem('th2', 't1'),
      ],
      new Map(),
      { mergeProcessSteps: true },
    );
    expect(entries.map((entry) => entry.kind)).toEqual([
      'processGroup',
      'item',
      'item',
      'processGroup',
    ]);
    const todo = entries[1];
    const task = entries[2];
    expect(todo?.kind === 'item' && todo.item.id).toBe('todo1');
    expect(task?.kind === 'item' && task.item.id).toBe('task1');
  });

  it('[desktop-chat/process-group-summary] 计数失败与运行中成员', () => {
    const items: TranscriptItem[] = [
      tool({
        id: 'c1',
        name: 'exec_command',
        kind: 'command',
        turnId: 't1',
        status: 'failed',
        isError: true,
        result: 'err',
      }),
      tool({
        id: 'r1',
        name: 'Read',
        kind: 'other',
        turnId: 't1',
        input: { file_path: 'a.ts' },
        result: 'a',
      }),
      tool({
        id: 'e1',
        name: 'Edit',
        kind: 'fileChange',
        turnId: 't1',
        input: { file_path: 'a.ts' },
        result: 'updated',
      }),
      tool({
        id: 'm1',
        name: 'mcp__slack__post',
        kind: 'mcp',
        turnId: 't1',
        status: 'inProgress',
      }),
      reasoningItem('th1', 't1'),
    ];
    const entries = groupTranscriptEntries(items, new Map(), { mergeProcessSteps: true });
    const entry = entries[0];
    expect(entry?.kind).toBe('processGroup');
    if (entry?.kind !== 'processGroup') return;
    expect(entry.group.counts).toMatchObject({
      command: 1,
      read: 1,
      edit: 1,
      mcp: 1,
      thinking: 1,
    });
    expect(entry.group.failedCount).toBe(1);
    expect(entry.group.runningCount).toBe(1);
  });

  it('单个工具折叠进过程组，仅思考不合并', () => {
    const single = groupTranscriptEntries(
      [tool({ id: 'c1', name: 'exec_command', kind: 'command', turnId: 't1' })],
      new Map(),
      { mergeProcessSteps: true },
    );
    expect(single[0]?.kind).toBe('processGroup');

    const paired = groupTranscriptEntries(
      [
        tool({ id: 'c1', name: 'exec_command', kind: 'command', turnId: 't1' }),
        reasoningItem('th1', 't1'),
      ],
      new Map(),
      { mergeProcessSteps: true },
    );
    expect(paired[0]?.kind).toBe('processGroup');

    const reasoningOnly = groupTranscriptEntries(
      [reasoningItem('th1', 't1')],
      new Map(),
      { mergeProcessSteps: true },
    );
    expect(reasoningOnly[0]?.kind).toBe('item');
  });

  it('[mobile-workspace/process-group-stable-key] 前置/追加扩展过程组时保持 group id 稳定', () => {
    const oldItems: TranscriptItem[] = [
      tool({ id: 'c2', name: 'exec_command', kind: 'command', turnId: 't1' }),
      reasoningItem('th2', 't1'),
    ];
    const previous = groupTranscriptEntries(oldItems, new Map(), {
      mergeProcessSteps: true,
    });
    expect(previous[0]?.kind).toBe('processGroup');
    if (previous[0]?.kind !== 'processGroup') return;

    const prepended = groupTranscriptEntries(
      [
        tool({ id: 'c1', name: 'exec_command', kind: 'command', turnId: 't1' }),
        reasoningItem('th1', 't1'),
        ...oldItems,
      ],
      new Map(),
      { mergeProcessSteps: true },
    );
    if (prepended[0]?.kind !== 'processGroup') return;
    expect(prepended[0].group.id).toBe('process-c1');
    const stablePrepend = stabilizeTranscriptGroupIds(previous, prepended);
    if (stablePrepend[0]?.kind !== 'processGroup') return;
    expect(stablePrepend[0].group.id).toBe(previous[0].group.id);
    expect(stablePrepend[0].group.items).toHaveLength(4);

    const appended = groupTranscriptEntries(
      [
        ...oldItems,
        tool({ id: 'c3', name: 'exec_command', kind: 'command', turnId: 't1' }),
        reasoningItem('th3', 't1'),
      ],
      new Map(),
      { mergeProcessSteps: true },
    );
    const stableAppend = stabilizeTranscriptGroupIds(previous, appended);
    if (stableAppend[0]?.kind !== 'processGroup') return;
    expect(stableAppend[0].group.id).toBe(previous[0].group.id);
  });

  it('[mobile-workspace/process-group-stable-key] 前置扩展工具组时保持 group id 稳定，拆分复用不产生重复 id', () => {
    const previous = groupTranscriptEntries(
      [
        tool({ id: 'r2', name: 'Read', turnId: 't1', input: { file_path: 'a.ts' } }),
        tool({ id: 'r3', name: 'Grep', turnId: 't1', input: { pattern: 'x' } }),
      ],
      new Map(),
    );
    if (previous[0]?.kind !== 'toolGroup') return;
    const prepended = groupTranscriptEntries(
      [
        tool({ id: 'r1', name: 'Read', turnId: 't1', input: { file_path: 'z.ts' } }),
        tool({ id: 'r2', name: 'Read', turnId: 't1', input: { file_path: 'a.ts' } }),
        tool({ id: 'r3', name: 'Grep', turnId: 't1', input: { pattern: 'x' } }),
      ],
      new Map(),
    );
    const stable = stabilizeTranscriptGroupIds(previous, prepended);
    if (stable[0]?.kind !== 'toolGroup') return;
    expect(stable[0].group.id).toBe(previous[0].group.id);

    const first = tool({ id: 'r2', name: 'Read', turnId: 't1' });
    const second = tool({ id: 'r3', name: 'Read', turnId: 't1' });
    const split = [
      {
        kind: 'toolGroup' as const,
        group: {
          type: 'readSearch' as const,
          id: 'group-dup-a',
          items: [first, second],
        },
      },
      {
        kind: 'toolGroup' as const,
        group: {
          type: 'readSearch' as const,
          id: 'group-dup-b',
          items: [first, second],
        },
      },
    ];
    const stabilizedSplit = stabilizeTranscriptGroupIds(previous, split);
    const ids = stabilizedSplit.map((entry) =>
      entry.kind === 'toolGroup' ? entry.group.id : 'none',
    );
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('[desktop-chat/tool-group-turn-summary][mobile-workspace/tool-group-turn-summary] turn summary 仍插在过程组之后', () => {
    const items: TranscriptItem[] = [
      tool({ id: 'c1', name: 'exec_command', kind: 'command', turnId: 't1' }),
      reasoningItem('th1', 't1'),
    ];
    const summaries = buildTurnSummaries([
      row({ type: 'turn.started', turnId: 't1', createdAt: 1_000, payload: { turnId: 't1' } }),
      row({
        type: 'turn.completed',
        turnId: 't1',
        createdAt: 3_000,
        payload: { turnId: 't1', usage: { inputTokens: 2, outputTokens: 1 } },
      }),
    ]);
    const entries = groupTranscriptEntries(items, summaries, { mergeProcessSteps: true });
    expect(entries.map((entry) => entry.kind)).toEqual(['processGroup', 'turnSummary']);
  });
});

describe('parseUnifiedDiff', () => {
  it('解析多文件 unified diff 与行号', () => {
    const files = parseUnifiedDiff(
      [
        'diff --git a/one.ts b/one.ts',
        '--- a/one.ts',
        '+++ b/one.ts',
        '@@ -1,2 +1,2 @@',
        '-old',
        '+new',
        ' context',
        'diff --git a/two.ts b/two.ts',
        '--- a/two.ts',
        '+++ b/two.ts',
        '@@ -3,1 +3,1 @@',
        '-a',
        '+b',
      ].join('\n'),
    );
    expect(files).toHaveLength(2);
    expect(files[0]?.path).toBe('one.ts');
    expect(files[0]?.additions).toBe(1);
    expect(files[0]?.removals).toBe(1);
    expect(files[0]?.lines.find((line) => line.kind === 'add')).toMatchObject({
      text: 'new',
      newLine: 1,
    });
    expect(files[1]?.path).toBe('two.ts');
  });

  it('没有 diff 头时不解析', () => {
    expect(parseUnifiedDiff('+just\n+text')).toEqual([]);
  });

  it('hunk 内以 --- / +++ 开头的内容行按增删统计', () => {
    const files = parseUnifiedDiff(
      [
        'diff --git a/query.sql b/query.sql',
        '--- a/query.sql',
        '+++ b/query.sql',
        '@@ -1,2 +1,2 @@',
        '--- an old comment',
        '+++ a new comment',
        ' select 1;',
      ].join('\n'),
    );
    expect(files).toHaveLength(1);
    expect(files[0]?.removals).toBe(1);
    expect(files[0]?.additions).toBe(1);
    expect(files[0]?.lines.find((line) => line.kind === 'del')?.text).toBe('-- an old comment');
    expect(files[0]?.lines.find((line) => line.kind === 'add')?.text).toBe('++ a new comment');
  });
});

describe('diffContent', () => {
  it('累加多文件行数且只返回内容行', () => {
    const content = diffContent(
      [
        'diff --git a/one.ts b/one.ts',
        '--- a/one.ts',
        '+++ b/one.ts',
        '@@ -1,1 +1,2 @@',
        '-old',
        '+new',
        '+more',
        'diff --git a/two.ts b/two.ts',
        '--- a/two.ts',
        '+++ b/two.ts',
        '@@ -1,1 +1,0 @@',
        '-gone',
      ].join('\n'),
    );
    expect(content.additions).toBe(2);
    expect(content.removals).toBe(2);
    expect(content.lines.map((line) => `${line.kind}:${line.text}`)).toEqual([
      'del:old',
      'add:new',
      'add:more',
      'del:gone',
    ]);
  });

  it('新文件 diff 不返回头行', () => {
    const content = diffContent(
      [
        'diff --git a/hello.py b/hello.py',
        'new file mode 100644',
        '--- /dev/null',
        '+++ b/hello.py',
        '@@ -0,0 +1,2 @@',
        '+print(1)',
        '+print(2)',
      ].join('\n'),
    );
    expect(content.additions).toBe(2);
    expect(content.removals).toBe(0);
    expect(content.lines).toEqual([
      { kind: 'add', text: 'print(1)' },
      { kind: 'add', text: 'print(2)' },
    ]);
  });

  it('非统一 diff 返回空内容与零计数', () => {
    expect(diffContent('raw file content')).toEqual({
      lines: [],
      additions: 0,
      removals: 0,
    });
    expect(diffContent('')).toEqual({ lines: [], additions: 0, removals: 0 });
  });
});

describe('mergeTranscriptItem', () => {
  it('tool_result 不覆盖既有 name/kind/input/raw', () => {
    const existing: TranscriptItem = tool({
      name: 'Read',
      kind: 'other',
      status: 'inProgress',
      input: { file_path: 'a.ts' },
      raw: { type: 'tool_use' },
    });
    const incoming: TranscriptItem = tool({
      name: 'tool',
      kind: 'other',
      status: 'completed',
      result: 'file body',
    });
    const merged = mergeTranscriptItem(existing, incoming);
    expect(merged.type).toBe('toolCall');
    if (merged.type !== 'toolCall') return;
    expect(merged.name).toBe('Read');
    expect(merged.input).toEqual({ file_path: 'a.ts' });
    expect(merged.raw).toEqual({ type: 'tool_use' });
    expect(merged.status).toBe('completed');
    expect(merged.result).toBe('file body');
  });

  it('真实名称的完成 item 可以更新身份', () => {
    const existing = tool({ name: 'exec_command', kind: 'command', status: 'inProgress' });
    const incoming = tool({
      name: 'exec_command',
      kind: 'command',
      status: 'completed',
      result: 'ok',
    });
    const merged = mergeTranscriptItem(existing, incoming);
    expect(merged.type).toBe('toolCall');
    if (merged.type !== 'toolCall') return;
    expect(merged.name).toBe('exec_command');
    expect(merged.kind).toBe('command');
    expect(merged.result).toBe('ok');
  });
});

describe('turn summaries', () => {
  it('从 turn.started/completed 计算耗时与 token', () => {
    const summaries = buildTurnSummaries([
      row({ type: 'turn.started', turnId: 't1', createdAt: 1000, payload: { turnId: 't1' } }),
      row({
        type: 'turn.completed',
        turnId: 't1',
        createdAt: 13000,
        payload: { turnId: 't1', usage: { inputTokens: 3, outputTokens: 2 } },
      }),
    ]);
    expect(summaries.get('t1')).toMatchObject({
      status: 'completed',
      duration: 12000,
      totalTokens: 5,
    });
  });

  it('缺少 started 或 usage 时只保留可用字段', () => {
    const summaries = buildTurnSummaries([
      row({
        type: 'turn.completed',
        turnId: 't1',
        createdAt: 13000,
        payload: { turnId: 't1', usage: { inputTokens: 4 } },
      }),
      row({ type: 'turn.started', turnId: 't2', createdAt: 1000, payload: { turnId: 't2' } }),
      row({ type: 'turn.canceled', turnId: 't2', createdAt: 4000, payload: { turnId: 't2' } }),
    ]);
    expect(summaries.get('t1')).toMatchObject({ status: 'completed', inputTokens: 4, totalTokens: 4 });
    expect(summaries.get('t1')?.duration).toBeUndefined();
    expect(summaries.get('t2')).toMatchObject({ status: 'canceled', duration: 3000 });
    expect(summaries.get('t2')?.totalTokens).toBeUndefined();
  });

  it('统计行插在 turn 末尾并在 agentSwitch 前 flush', () => {
    const items: TranscriptItem[] = [
      { type: 'user', id: 'u1', turnId: 't1', text: 'hi' },
      { type: 'agentMessage', id: 'a1', turnId: 't1', text: 'hello' },
      { type: 'agentSwitch', id: 's1', agentId: 'codex' },
      { type: 'user', id: 'u2', turnId: 't2', text: 'again' },
    ];
    const summaries = buildTurnSummaries([
      row({ type: 'turn.started', turnId: 't1', createdAt: 1000, payload: { turnId: 't1' } }),
      row({
        type: 'turn.completed',
        turnId: 't1',
        createdAt: 3000,
        payload: { turnId: 't1', usage: { inputTokens: 2, outputTokens: 1 } },
      }),
      row({ type: 'turn.started', turnId: 't2', createdAt: 4000, payload: { turnId: 't2' } }),
      row({ type: 'turn.completed', turnId: 't2', createdAt: 5000, payload: { turnId: 't2' } }),
    ]);
    const entries = groupTranscriptEntries(items, summaries);
    expect(entries.map((entry) => entry.kind)).toEqual([
      'item',
      'item',
      'turnSummary',
      'item',
      'item',
      'turnSummary',
    ]);
    const summary = entries[2];
    expect(summary?.kind === 'turnSummary' && summary.summary.turnId).toBe('t1');
  });
});

describe('format helpers', () => {
  it('formatDuration', () => {
    expect(formatDuration(800)).toBe('0.8s');
    expect(formatDuration(12000)).toBe('12s');
    expect(formatDuration(60000)).toBe('1m');
    expect(formatDuration(62000)).toBe('1m 2s');
    expect(formatDuration(Number.NaN)).toBe('');
  });

  it('formatTokenCount', () => {
    expect(formatTokenCount(999)).toBe('999');
    expect(formatTokenCount(1200)).toBe('1.2k');
    expect(formatTokenCount(1000000)).toBe('1M');
  });

  it('fillTemplate ignores missing values', () => {
    expect(fillTemplate('a {x} b {y}', { x: 1 })).toBe('a 1 b ');
  });
});

describe('context usage helpers', () => {
  it('clamps percentages and maps thresholds', () => {
    expect(contextUsagePercent({ usedTokens: 1, windowTokens: 0 })).toBe(0);
    expect(contextUsagePercent({ usedTokens: 150, windowTokens: 100 })).toBe(100);
    expect(contextUsagePercent({ usedTokens: 50, windowTokens: 200 })).toBe(25);
    expect(contextUsageLevel(59)).toBe('normal');
    expect(contextUsageLevel(60)).toBe('warning');
    expect(contextUsageLevel(85)).toBe('danger');
  });
});

describe('tool preview view', () => {
  it('does not stringify input or raw and matches the full preview fields', () => {
    const item = tool({
      name: 'Bash',
      kind: 'command',
      input: { command: 'ls', huge: 'x'.repeat(50_000) },
      raw: { payload: 'y'.repeat(50_000) },
      result: { content: [{ type: 'text', text: 'output' }] },
    });
    const stringify = vi.spyOn(JSON, 'stringify');
    const preview = toolCallPreviewView(item);
    expect(stringify).not.toHaveBeenCalled();
    const full = toolCallView(item);
    const sharedKeys = [
      'id',
      'name',
      'detail',
      'kind',
      'displayKind',
      'status',
      'isError',
      'exitCode',
      'additions',
      'removals',
      'summary',
      'previewLines',
      'hiddenLineCount',
      'hasDetails',
      'diffOversized',
      'diffEstimatedLines',
      'diffHiddenLineCount',
    ] as const;
    for (const key of sharedKeys) {
      expect(preview[key]).toEqual(full[key]);
    }
    expect('fullText' in preview).toBe(false);
    expect('inputText' in preview).toBe(false);
    expect('rawText' in preview).toBe(false);
    expect('diffFiles' in preview).toBe(false);
    stringify.mockRestore();
  });
});
