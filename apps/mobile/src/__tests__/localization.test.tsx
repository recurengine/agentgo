import { fireEvent, render, waitFor } from '@testing-library/react-native';
import { App } from '../App';
import { SettingsScreen } from '../features/settings/SettingsScreen';
import { BrowserScreen } from '../features/browser/BrowserScreen';
import { ContextUsageRing } from '../features/sessions/ContextUsageRing';
import { PermissionCard } from '../features/sessions/PermissionCard';
import { ProcessGroupBlock } from '../features/sessions/ProcessGroupBlock';
import { TodoBlock } from '../features/sessions/TodoBlock';
import { ToolGroupBlock } from '../features/sessions/ToolGroupBlock';
import { TranscriptItemView } from '../features/sessions/TranscriptItem';
import { MessagesProvider } from '../ui/i18n';
import { clearState, newState, saveState } from '../platform/storage';

beforeEach(async () => {
  await clearState();
});

describe('[mobile-workspace/language-persist] 移动端语言持久化', () => {
  it('预置英文偏好后登录页以英文渲染', async () => {
    await saveState({ ...newState('http://localhost:8080'), language: 'en' });
    const view = await render(<App />);
    await waitFor(() => expect(view.getByText('Scan to sign in')).toBeTruthy());
    expect(view.getByText('Connect to your computer after signing in')).toBeTruthy();
    expect(view.queryByText('扫码登录')).toBeNull();
  });

  it('默认跟随系统（测试系统语言为中文）', async () => {
    await saveState(newState('http://localhost:8080'));
    const view = await render(<App />);
    await waitFor(() => expect(view.getByText('扫码登录')).toBeTruthy());
  });
});

describe('[mobile-workspace/language-switch] 设置中切换语言', () => {
  it('选择简体中文与 English 时回调对应偏好', async () => {
    const onLanguageChange = jest.fn();
    const view = await render(
      <MessagesProvider language="en">
        <SettingsScreen
          section="general"
          email={null}
          language="system"
          onLanguageChange={onLanguageChange}
          onLogout={jest.fn()}
        />
      </MessagesProvider>,
    );
    expect(view.getByText('Language')).toBeTruthy();
    expect(view.getByTestId('language-system')).toBeTruthy();
    await fireEvent.press(view.getByTestId('language-zh-CN'));
    expect(onLanguageChange).toHaveBeenLastCalledWith('zh-CN');
    await fireEvent.press(view.getByTestId('language-en'));
    expect(onLanguageChange).toHaveBeenLastCalledWith('en');
    await fireEvent.press(view.getByTestId('language-system'));
    expect(onLanguageChange).toHaveBeenLastCalledWith('system');
  });
});

describe('[mobile-workspace/language-switch] 聊天组件跟随语言', () => {
  it('英文 locale 下会话组件不再显示中文', async () => {
    const view = await render(
      <MessagesProvider language="en">
        <TranscriptItemView
          item={{
            type: 'user',
            id: 'u-en',
            text: '/clear',
            localCommand: { name: 'clear' },
          }}
        />
        <PermissionCard
          permission={{ permissionId: 'p-en', detail: 'read file' }}
          onRespond={async () => undefined}
        />
        <TodoBlock
          item={{
            type: 'toolCall',
            id: 'todo-en',
            name: 'TodoWrite',
            kind: 'other',
            status: 'completed',
          }}
          todo={{
            items: [{ content: 'write tests', status: 'pending' }],
            completed: 0,
            total: 1,
          }}
        />
        <ContextUsageRing
          usage={{ usedTokens: 1000, windowTokens: 10000 }}
          modelLabel="test-model"
        />
        <ToolGroupBlock
          group={{ id: 'group-read', type: 'readSearch', items: [], readCount: 2 }}
        />
        <ProcessGroupBlock
          group={{
            id: 'group-process',
            items: [
              {
                type: 'toolCall',
                id: 'tool-command',
                name: 'Bash',
                kind: 'command',
                status: 'completed',
              },
            ],
            counts: {
              command: 1,
              search: 0,
              read: 0,
              edit: 0,
              mcp: 0,
              thinking: 0,
              other: 0,
            },
            failedCount: 0,
            runningCount: 0,
          }}
        />
      </MessagesProvider>,
    );

    expect(view.getByText('Local command')).toBeTruthy();
    expect(view.getByText('Permission request')).toBeTruthy();
    expect(view.getByText('Allow')).toBeTruthy();
    expect(view.getByText('To-do list')).toBeTruthy();
    expect(view.getByText('0/1 complete')).toBeTruthy();
    expect(view.getByLabelText('Context usage: 10%')).toBeTruthy();
    expect(view.getByText('Read 2 files')).toBeTruthy();
    expect(view.getByText('Process · 1 items · 1 commands')).toBeTruthy();

    expect(view.queryByText('本地命令')).toBeNull();
    expect(view.queryByText('权限请求')).toBeNull();
    expect(view.queryByText('待办清单')).toBeNull();
    expect(view.queryByText('上下文用量')).toBeNull();
  });

  it('URL 浏览器错误页跟随语言', async () => {
    const view = await render(
      <MessagesProvider language="en">
        <BrowserScreen initialUrl="https://example.com" onClose={() => undefined} />
      </MessagesProvider>,
    );
    expect(view.getByLabelText('Open in system browser')).toBeTruthy();
  });
});
