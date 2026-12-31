import { describe, expect, it } from 'vitest';
import {
  currentRunningStatus,
  runningStatusMeta,
  toolActivityState,
  toolActivityTitle,
  type ToolActivityLabels,
  type ToolActivityStateLabels,
} from './activity.js';
import { toolCallPreviewView } from './format.js';
import type { TranscriptItem } from './types.js';

const metaLabels = {
  runningStatusOutputTokens: '↓ {tokens} tokens',
  runningStatusThoughtFor: '思考了 {duration}',
};

const toolLabels: ToolActivityLabels = {
  toolActivityRead: '正在读取',
  toolActivityWrite: '正在写入',
  toolActivityEdit: '正在修改',
  toolActivityCommand: '正在运行命令',
  toolActivitySearch: '正在搜索',
  toolActivityTask: '正在执行子任务',
  toolActivityMcp: '正在调用 {name}',
  toolActivityTool: '正在使用 {name}',
  toolActivityTodo: '正在更新待办',
};

function tool(
  id: string,
  name: string,
  input: unknown,
  overrides: Partial<Extract<TranscriptItem, { type: 'toolCall' }>> = {},
): Extract<TranscriptItem, { type: 'toolCall' }> {
  return {
    type: 'toolCall',
    id,
    turnId: 't1',
    name,
    kind: 'other',
    status: 'inProgress',
    input,
    ...overrides,
  };
}

describe('currentRunningStatus', () => {
  it('reports tool phase and derives thought duration from completed reasoning', () => {
    const items: TranscriptItem[] = [
      {
        type: 'reasoning',
        id: 'th1',
        turnId: 't1',
        summary: [],
        content: [],
        status: 'completed',
        startedAt: 1_000,
        completedAt: 5_400,
      },
      tool('bash-1', 'Bash', { command: 'ls', description: 'List files' }, { kind: 'command' }),
    ];
    expect(currentRunningStatus(items, 't1', null)).toMatchObject({
      phase: 'tool',
      thoughtDuration: 4_400,
    });
  });

  it('reports thinking while reasoning runs and omits duration without timestamps', () => {
    const running: TranscriptItem[] = [
      {
        type: 'reasoning',
        id: 'th1',
        turnId: 't1',
        summary: [],
        content: [],
        status: 'inProgress',
      },
    ];
    expect(currentRunningStatus(running, 't1', null)).toEqual({ phase: 'thinking' });

    const completedNoTimes: TranscriptItem[] = [
      {
        type: 'reasoning',
        id: 'th1',
        turnId: 't1',
        summary: [],
        content: [],
        status: 'completed',
      },
    ];
    const status = currentRunningStatus(completedNoTimes, 't1', null);
    expect(status.phase).toBe('working');
    expect(status.thoughtDuration).toBeUndefined();
  });

  it('ignores non-positive reasoning duration', () => {
    const items: TranscriptItem[] = [
      {
        type: 'reasoning',
        id: 'th1',
        turnId: 't1',
        summary: [],
        content: [],
        status: 'completed',
        startedAt: 5_000,
        completedAt: 5_000,
      },
    ];
    expect(currentRunningStatus(items, 't1', null).thoughtDuration).toBeUndefined();
  });

  it('detects streaming responses and closed messages', () => {
    const streaming: TranscriptItem[] = [
      {
        type: 'agentMessage',
        id: 'm1',
        turnId: 't1',
        text: 'hi',
        status: 'inProgress',
      },
    ];
    expect(currentRunningStatus(streaming, 't1', 'm1')).toEqual({ phase: 'responding' });
    const completed = [
      { ...streaming[0], status: 'completed' } as TranscriptItem,
    ];
    expect(currentRunningStatus(completed, 't1', null)).toEqual({ phase: 'thinking' });
  });

  it('ignores other turns and missing active turn', () => {
    const items: TranscriptItem[] = [tool('r1', 'Read', { file_path: 'a.ts' })];
    expect(currentRunningStatus(items, 't2', null)).toEqual({ phase: 'thinking' });
    expect(currentRunningStatus(items, null, null)).toEqual({ phase: 'working' });
  });
});

describe('runningStatusMeta', () => {
  it('orders elapsed, output tokens, and thought duration', () => {
    expect(
      runningStatusMeta(
        { phase: 'tool', thoughtDuration: 4_000 },
        { elapsed: 5_900, outputTokens: 25 },
        metaLabels,
      ),
    ).toBe('5s · ↓ 25 tokens · 思考了 4s');
  });

  it('omits missing or zero token counts and zero elapsed', () => {
    expect(
      runningStatusMeta(
        { phase: 'thinking' },
        { elapsed: 61_500, outputTokens: 0 },
        metaLabels,
      ),
    ).toBe('1m 1s');
    expect(runningStatusMeta({ phase: 'thinking' }, {}, metaLabels)).toBeUndefined();
  });

  it('[desktop-chat/running-status-tags] hides the thought tag while thinking or streaming but keeps it during tools', () => {
    expect(
      runningStatusMeta(
        { phase: 'thinking', thoughtDuration: 4_000 },
        { elapsed: 5_000, outputTokens: 25 },
        metaLabels,
      ),
    ).toBe('5s · ↓ 25 tokens');
    expect(
      runningStatusMeta(
        { phase: 'responding', thoughtDuration: 4_000 },
        { elapsed: 6_000, outputTokens: 30 },
        metaLabels,
      ),
    ).toBe('6s · ↓ 30 tokens');
    expect(
      runningStatusMeta(
        { phase: 'tool', thoughtDuration: 4_000 },
        { elapsed: 5_000 },
        metaLabels,
      ),
    ).toBe('5s · 思考了 4s');
  });

  it('omits the thought tag when duration is unavailable', () => {
    expect(
      runningStatusMeta(
        { phase: 'tool' },
        { elapsed: 3_000, outputTokens: 19 },
        metaLabels,
      ),
    ).toBe('3s · ↓ 19 tokens');
  });
});

describe('toolActivityTitle', () => {
  it('[desktop-chat/tool-activity-block] prefers the command description and falls back to the command label', () => {
    const withDescription = toolCallPreviewView(
      tool('b1', 'Bash', {
        command: 'sed -n 1,20p file.ts',
        description: 'Read the file header',
      }, { kind: 'command' }),
    );
    expect(withDescription.command).toBe('sed -n 1,20p file.ts');
    expect(toolActivityTitle(withDescription, toolLabels)).toBe('Read the file header');

    const withoutDescription = toolCallPreviewView(
      tool('b2', 'Bash', { command: 'ls' }, { kind: 'command' }),
    );
    expect(toolActivityTitle(withoutDescription, toolLabels)).toBe('正在运行命令');
    expect(withoutDescription.command).toBe('ls');
  });

  it('uses localized labels with tool details for other tools', () => {
    const read = toolCallPreviewView(tool('r1', 'Read', { file_path: 'src/app.ts' }));
    expect(toolActivityTitle(read, toolLabels)).toBe('正在读取 src/app.ts');
    const mcp = toolCallPreviewView(
      tool('m1', 'mcp__slack__post', {}, { kind: 'mcp' }),
    );
    expect(toolActivityTitle(mcp, toolLabels)).toBe('正在调用 slack.post');
    const todo = toolCallPreviewView(
      tool('t1', 'TodoWrite', {}, { kind: 'fileChange' }),
    );
    expect(toolActivityTitle(todo, toolLabels)).toBe('正在更新待办');
  });
});


describe('toolActivityState', () => {
  const stateLabels: ToolActivityStateLabels = {
    ...toolLabels,
    readLines: '已读取 {n} 行',
    wroteLines: '已写入 {n} 行',
    updatedFile: '已更新 {path}（+{add} −{del}）',
    updatedFileNoStats: '已更新 {path}',
    searchFiles: '找到 {n} 个文件',
    taskDone: '完成 {toolUses} 次工具调用',
    taskDoneTokens: '完成 {toolUses} 次工具调用 · {tokens} tokens',
    taskDoneDuration: '完成 {toolUses} 次工具调用 · {duration}',
    taskDoneTokensDuration: '完成 {toolUses} 次工具调用 · {tokens} tokens · {duration}',
    running: '运行中',
    failed: '失败',
    canceled: '已取消',
    completed: '完成',
  };

  it('[desktop-chat/tool-summary-in-place][mobile-workspace/tool-summary-in-place] exposes running title and command before settling to a preview', () => {
    const running = tool('c1', 'Bash', { command: 'cat a.ts', description: 'Read file' }, {
      kind: 'command',
    });
    expect(toolActivityState([running], 'completed', stateLabels)).toEqual({
      running: true,
      runningTitle: 'Read file',
      runningCommand: 'cat a.ts',
    });

    const read = tool('r1', 'Read', { file_path: 'a.ts' }, {
      status: 'completed',
      result: { content: 'l1\nl2\nl3\nl4\nl5', structured: { filePath: 'a.ts' } },
    });
    const settled = toolActivityState([read], 'completed', stateLabels);
    expect(settled).toEqual({
      running: false,
      previewText: '已读取 5 行',
    });

    const both = toolActivityState([read, running], undefined, stateLabels);
    expect(both).toEqual({
      running: true,
      runningTitle: 'Read file',
      runningCommand: 'cat a.ts',
      previewText: '已读取 5 行',
    });
  });

  it('falls back to tool detail and marks failed previews as errors', () => {
    const running = tool('r1', 'Read', { file_path: 'src/app.ts' });
    expect(toolActivityState([running], undefined, stateLabels)).toEqual({
      running: true,
      runningTitle: '正在读取 src/app.ts',
    });

    const failed = tool('b1', 'Bash', { command: 'false' }, {
      kind: 'command',
      status: 'completed',
      isError: true,
      result: { content: 'boom' },
    });
    expect(toolActivityState([failed], undefined, stateLabels)).toEqual({
      running: false,
      previewText: 'boom',
      previewIsError: true,
    });

    const canceled = tool('b2', 'Bash', { command: 'sleep' }, {
      kind: 'command',
      status: 'canceled',
    });
    expect(toolActivityState([canceled], undefined, stateLabels)).toEqual({
      running: false,
      previewText: '已取消',
    });
  });
});
