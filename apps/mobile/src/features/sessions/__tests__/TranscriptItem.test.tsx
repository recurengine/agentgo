import { fireEvent, render } from '@testing-library/react-native';
import { LOCAL_COMMAND_PREVIEW_LINES } from '@agentgo/core/transcript';
import { formatDateTime } from '@agentgo/i18n';
import type { ToolCallItem, TranscriptItem, UserTranscriptItem } from '@agentgo/core/transcript';
import { TranscriptItemView } from '../TranscriptItem';

function Items({ items }: { items: TranscriptItem[] }) {
  return (
    <>
      {items.map((item) => (
        <TranscriptItemView key={item.id} item={item} />
      ))}
    </>
  );
}

function tool(overrides: Partial<ToolCallItem>): ToolCallItem {
  return {
    type: 'toolCall',
    id: 'tool-1',
    name: 'tool',
    kind: 'other',
    status: 'completed',
    ...overrides,
  };
}

function item(overrides: Partial<UserTranscriptItem> = {}): UserTranscriptItem {
  return {
    type: 'user',
    id: 'u-local',
    text: '/clear',
    localCommand: { name: 'clear' },
    ...overrides,
  };
}

describe('[mobile-workspace/mobile-local-command] 手机本地命令气泡', () => {
  it('renders a clean command bubble without raw envelopes', async () => {
    const view = await render(<TranscriptItemView item={item()} />);
    expect(view.getByTestId('local-command')).toBeTruthy();
    expect(view.getByText('本地命令')).toBeTruthy();
    expect(view.getByText('/clear')).toBeTruthy();
    expect(view.queryByText(/<command-name>/)).toBeNull();
  });

  it('previews and expands command output', async () => {
    const output = Array.from(
      { length: LOCAL_COMMAND_PREVIEW_LINES + 4 },
      (_, index) => `line ${index + 1}`,
    ).join('\n');
    const view = await render(
      <TranscriptItemView
        item={item({
          id: 'u-compact',
          text: '/compact',
          localCommand: { name: 'compact', output },
        })}
      />,
    );
    expect(
      view.getByText(
        output.split('\n').slice(0, LOCAL_COMMAND_PREVIEW_LINES).join('\n'),
      ),
    ).toBeTruthy();
    await fireEvent.press(view.getByTestId('local-command-toggle'));
    expect(view.getByText(output)).toBeTruthy();
  });

  it('shows up to the preview limit without a toggle', async () => {
    const output = Array.from(
      { length: LOCAL_COMMAND_PREVIEW_LINES },
      (_, index) => `line ${index + 1}`,
    ).join('\n');
    const view = await render(
      <TranscriptItemView
        item={item({
          id: 'u-status',
          text: '/status',
          localCommand: { name: 'status', output },
        })}
      />,
    );
    expect(view.getByText(output)).toBeTruthy();
    expect(view.queryByTestId('local-command-toggle')).toBeNull();
  });

  it('localizes Codex status reset times', async () => {
    const at = Date.parse('2026-12-17T07:57:29.000Z');
    const formatted = formatDateTime(at, 'zh-CN', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
      timeZoneName: 'short',
    });
    const output = 'Rate limits: 7d: 16% used, resets 2026-12-17T07:57:29.000Z';
    const view = await render(
      <TranscriptItemView
        item={item({
          id: 'u-status-time',
          text: '/status',
          localCommand: { name: 'status', output },
        })}
      />,
    );
    expect(
      view.getByText(`Rate limits: 7d: 16% used, resets ${formatted}`),
    ).toBeTruthy();
    expect(view.queryByText(/2026-12-17T07:57:29\.000Z/)).toBeNull();
  });

  it('omits the output section for empty stdout', async () => {
    const view = await render(<TranscriptItemView item={item()} />);
    expect(view.queryByTestId('local-command-toggle')).toBeNull();
    expect(view.queryByText('输出')).toBeNull();
  });
});

describe('[mobile-workspace/mobile-slash-deferred-hint] 手机延后移交提示', () => {
  it('shows the hint on a deferred command bubble', async () => {
    const view = await render(
      <TranscriptItemView
        item={item({
          id: 'u-deferred-command',
          text: '/compact',
          localCommand: { name: 'compact' },
          contextDeferred: { fromSeq: 0, throughSeq: 4 },
        })}
      />,
    );
    expect(view.getByTestId('context-deferred')).toBeTruthy();
    expect(view.getByText('未携带历史上下文，下一条消息会自动补齐')).toBeTruthy();
  });

  it('shows the hint on a deferred ordinary user message', async () => {
    const deferredUserItem: UserTranscriptItem = {
      type: 'user',
      id: 'u-deferred-user',
      text: '/help',
      contextDeferred: { fromSeq: 0, throughSeq: 2 },
    };
    const view = await render(<TranscriptItemView item={deferredUserItem} />);
    expect(view.getByTestId('context-deferred')).toBeTruthy();
  });

  it('omits the hint when history was delivered', async () => {
    const view = await render(<TranscriptItemView item={item()} />);
    expect(view.queryByTestId('context-deferred')).toBeNull();
  });
});

describe('[mobile-workspace/todo-progress] TodoWrite 内联清单', () => {
  it('默认显示进度，展开后渐进展示全部条目', async () => {
    const todos = Array.from({ length: 7 }, (_, index) => ({
      content: `任务 ${index + 1}`,
      status: index < 3 ? 'completed' : index === 3 ? 'in_progress' : 'pending',
    }));
    const view = await render(
      <Items
        items={[
          tool({ id: 'todo-1', name: 'TodoWrite', kind: 'other', input: { todos } }),
          tool({
            id: 'todo-2',
            name: 'TodoWrite',
            kind: 'other',
            input: { todos: [{ content: '后续任务', status: 'pending' }] },
          }),
        ]}
      />,
    );

    expect(view.getByTestId('todo-todo-2')).toBeTruthy();
    expect(view.getByTestId('todo-todo-1')).toBeTruthy();
    expect(view.getByText('3/7 完成')).toBeTruthy();
    expect(view.queryByTestId('todo-item-todo-1-0')).toBeNull();

    await fireEvent.press(view.getByTestId('todo-todo-1'));
    expect(view.getByTestId('todo-item-todo-1-0')).toBeTruthy();
    expect(view.queryByTestId('todo-item-todo-1-5')).toBeNull();

    await fireEvent.press(view.getByTestId('todo-show-all-todo-1'));
    expect(view.getByTestId('todo-item-todo-1-6')).toBeTruthy();
  });
});

describe('[mobile-workspace/subagent-detail] Task 子代理摘要', () => {
  it('展开显示 prompt、过程与结果', async () => {
    const view = await render(
      <TranscriptItemView
        item={tool({
          id: 'task-1',
          name: 'Task',
          input: { description: 'Explore', prompt: 'Find the code' },
          result: { content: 'report', structured: { totalToolUseCount: 2, totalTokens: 100 } },
          subagentItems: [{ type: 'agentMessage', id: 'sub-1', text: 'working' }],
        })}
      />,
    );

    await fireEvent.press(view.getByTestId('tool-task-1'));
    expect(view.getByTestId('tool-subagent-prompt-task-1').props.children).toBe('Find the code');
    expect(view.getByTestId('tool-subagent-activity-task-1')).toBeTruthy();
    expect(view.getByTestId('tool-subagent-result-task-1').props.children).toBe('report');
    expect(view.queryByTestId('tool-output')).toBeNull();
  });
});

describe('[mobile-workspace/large-diff-gate] 超大 diff', () => {
  it('默认显示 gate，点击后渲染完整 diff', async () => {
    const lines = Array.from({ length: 100 }, () => `+${'x'.repeat(3_000)}`);
    const view = await render(
      <TranscriptItemView
        item={tool({
          id: 'edit-1',
          name: 'Edit',
          kind: 'fileChange',
          input: { file_path: 'a.ts' },
          result: {
            content: 'updated',
            structured: {
              filePath: 'a.ts',
              structuredPatch: [
                { oldStart: 1, oldLines: 0, newStart: 1, newLines: 100, lines },
              ],
            },
          },
        })}
      />,
    );

    await fireEvent.press(view.getByTestId('tool-edit-1'));
    expect(view.getByTestId('tool-diff-gate-edit-1')).toBeTruthy();
    expect(view.queryByTestId('tool-diff-edit-1')).toBeNull();
    await fireEvent.press(view.getByTestId('diff-show-all-edit-1'));
    expect(view.getByTestId('tool-diff-edit-1')).toBeTruthy();
  });
});

describe('[mobile-workspace/user-prompt-truncation] 用户长消息截断', () => {
  it('超过 10000 字符显示首尾与隐藏标记', async () => {
    const text = `${'a'.repeat(2_600)}${'b'.repeat(6_000)}${'c'.repeat(2_600)}`;
    const view = await render(
      <Items
        items={[
          { type: 'user', id: 'u1', text },
          tool({ id: 'tool-1', name: 'Bash', kind: 'command', result: 'ok' }),
        ]}
      />,
    );
    expect(view.getByTestId('user-prompt-hidden')).toBeTruthy();
    expect(view.getByText(/6\.1 KB/)).toBeTruthy();
  });
});

describe('[mobile-workspace/steered-user-marker] 运行中追加标记', () => {
  it('注入消息显示标记，普通用户消息不显示', async () => {
    const view = await render(
      <Items
        items={[
          { type: 'user', id: 'u-normal', text: 'normal' },
          { type: 'user', id: 'u-steered', text: 'mid-turn', steered: true },
        ]}
      />,
    );
    expect(view.getAllByTestId('steered-tag')).toHaveLength(1);
    expect(view.getByTestId('steered-tag')).toHaveTextContent('运行中追加');
  });
});

describe('[mobile-workspace/user-message-selection] 用户消息可长按复制', () => {
  it('普通用户消息文本开启选择', async () => {
    const view = await render(
      <TranscriptItemView item={{ type: 'user', id: 'u-copy', text: '需要复制的内容' }} />,
    );
    expect(view.getByText('需要复制的内容').props.selectable).toBe(true);
  });
});
