import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { ImportableAgent } from '@agentgo/proto/daemon';
import type { ImportProject, ImportSessionSummary, Session } from '@agentgo/client/daemon';
import { App } from './App.js';
import {
  MemoryStorage,
  createFakeDaemon,
  desktopSettings,
  fakeProject,
  fakeSession,
} from './test-utils.js';

function renderApp(daemon: ReturnType<typeof createFakeDaemon>): void {
  render(
    <App
      daemonClient={daemon.client}
      initialSettings={desktopSettings()}
      storage={new MemoryStorage()}
    />,
  );
}

const agents: ImportableAgent[] = [
  {
    id: 'fake-agent',
    name: 'Fake Agent',
    version: '1.0.0',
    importable: true,
    unavailableReason: '',
  },
  {
    id: 'kimi',
    name: 'Kimi CLI',
    version: '0.1.0',
    importable: false,
    unavailableReason: 'unsupported_source',
  },
] as unknown as ImportableAgent[];

const projects: ImportProject[] = [
  {
    key: 'project-a',
    name: 'Alpha',
    path: '/tmp/alpha',
    sessionCount: 2,
    updatedAt: 2n,
    registeredProjectId: '',
    available: true,
  },
  {
    key: 'project-b',
    name: 'Beta',
    path: '/tmp/beta',
    sessionCount: 1,
    updatedAt: 1n,
    registeredProjectId: 'project-1',
    available: true,
  },
  {
    key: 'project-c',
    name: 'Gamma',
    path: '/tmp/gamma',
    sessionCount: 1,
    updatedAt: 1n,
    registeredProjectId: '',
    available: false,
  },
] as unknown as ImportProject[];

const importedSession = {
  ...fakeSession,
  id: 'session-imported',
  title: '原生会话',
  agentId: 'fake-agent',
} as unknown as Session;

const sessions: ImportSessionSummary[] = [
  {
    id: 'native-1',
    title: '已导入的会话',
    preview: '旧内容',
    createdAt: 1n,
    updatedAt: 3n,
    lastUserMessageAt: 3n,
    imported: true,
    importedSessionId: 'session-1',
  },
  {
    id: 'native-2',
    title: '待导入会话',
    preview: '新内容',
    createdAt: 1n,
    updatedAt: 2n,
    lastUserMessageAt: 2n,
    imported: false,
    importedSessionId: '',
  },
  {
    id: 'native-3',
    title: '第三会话',
    preview: '',
    createdAt: 1n,
    updatedAt: 1n,
    lastUserMessageAt: 1n,
    imported: false,
    importedSessionId: '',
  },
] as unknown as ImportSessionSummary[];

describe('[desktop-chat/import-entry-and-dialog] 会话页导入入口与导入流程', () => {
  it('选择 Agent 后在表单中导入并打开会话', async () => {
    const daemon = createFakeDaemon({
      importAgents: agents,
      importProjects: projects,
      importSessions: sessions,
      importedSession,
    });
    renderApp(daemon);

    const primaryActions = await screen.findByTestId('pane-primary-actions');
    expect(primaryActions.contains(screen.getByTestId('new-session'))).toBe(true);
    expect(primaryActions.contains(screen.getByTestId('import-sessions'))).toBe(true);
    fireEvent.click(screen.getByTestId('import-sessions'));
    const dialog = await screen.findByTestId('import-session-dialog');
    expect(within(dialog).getByTestId('import-new-session-hint').textContent).toContain(
      '不占用原 CLI 会话',
    );
    const agentSelect = (await within(dialog).findByTestId(
      'import-agent-select',
    )) as HTMLSelectElement;
    const kimi = within(agentSelect).getByRole('option', {
      name: /Kimi CLI/,
    }) as HTMLOptionElement;
    expect(kimi.disabled).toBe(true);
    // 会话区常显；选定 Agent 前提示选择 Agent，不显示加载态。
    const sessionsSection = within(dialog).getByTestId('import-sessions-section');
    expect(within(sessionsSection).getByText('选择 Agent CLI')).toBeTruthy();
    expect(within(dialog).queryByText('加载中…')).toBeNull();

    fireEvent.change(agentSelect, { target: { value: 'fake-agent' } });
    expect(within(sessionsSection).getByText('选择项目')).toBeTruthy();
    const projectSelect = within(dialog).getByTestId('import-project-select') as HTMLSelectElement;
    await waitFor(() =>
      expect(within(projectSelect).getByRole('option', { name: /Alpha/ })).toBeTruthy(),
    );
    // 用户未选项目前不自动选中，也不请求会话列表。
    expect(projectSelect.value).toBe('');
    expect(within(dialog).queryByTestId('import-session-native-1')).toBeNull();
    expect(daemon.calls.listImportSessions).not.toHaveBeenCalled();
    // 项目一次加载全部页，不展示「加载更多」。
    await waitFor(() =>
      expect(within(projectSelect).getByRole('option', { name: /Gamma/ })).toBeTruthy(),
    );
    expect(within(dialog).queryByText('加载更多')).toBeNull();
    fireEvent.change(projectSelect, { target: { value: 'project-a' } });
    expect(await within(dialog).findByTestId('import-session-native-1')).toBeTruthy();
    expect(await within(dialog).findByTestId('import-session-native-3')).toBeTruthy();
    expect(daemon.calls.listImportSessions).toHaveBeenCalledWith(
      expect.objectContaining({ agentId: 'fake-agent', projectKey: 'project-a' }),
    );
    expect(within(dialog).getAllByText('已导入').length).toBeGreaterThan(0);

    fireEvent.click(within(dialog).getByTestId('import-session-native-2'));
    fireEvent.click(within(dialog).getByTestId('confirm-import-session'));
    await waitFor(() =>
      expect(daemon.calls.importSession).toHaveBeenCalledWith({
        agentId: 'fake-agent',
        projectKey: 'project-a',
        nativeSessionId: 'native-2',
      }),
    );
    await waitFor(() => expect(screen.queryByTestId('import-session-dialog')).toBeNull());
    expect(await screen.findByTestId('session-session-imported')).toBeTruthy();

    // 关闭后再次打开，之前的 Agent/项目/会话选择应全部清空。
    fireEvent.click(screen.getByTestId('import-sessions'));
    const reopened = await screen.findByTestId('import-session-dialog');
    await waitFor(() => {
      expect((within(reopened).getByTestId('import-agent-select') as HTMLSelectElement).value).toBe(
        '',
      );
      expect(
        (within(reopened).getByTestId('import-project-select') as HTMLSelectElement).value,
      ).toBe('');
    });
    expect(within(reopened).queryByTestId('import-session-native-1')).toBeNull();
    expect(
      within(within(reopened).getByTestId('import-sessions-section')).getByText('选择 Agent CLI'),
    ).toBeTruthy();
  });
});

describe('[desktop-chat/import-entry-and-dialog] 项目页导入入口', () => {
  it('项目内容页入口直接使用当前项目，不再选择项目', async () => {
    const currentProject = { ...fakeProject, path: '/tmp/alpha' };
    const daemon = createFakeDaemon({
      importAgents: agents,
      importProjects: projects,
      importSessions: sessions,
      importedSession,
      projects: [currentProject],
    });
    renderApp(daemon);
    fireEvent.click(await screen.findByTestId('nav-projects'));
    fireEvent.click(await screen.findByTestId('project-project-1'));
    const header = await screen.findByTestId('project-header');
    const createSession = within(header).getByTestId('open-project-session');
    const importSessions = within(header).getByTestId('import-projects');
    expect(createSession.className).toContain('btn-primary');
    expect(importSessions.className).toContain('btn-primary');
    expect(importSessions.previousElementSibling).toBe(createSession);
    fireEvent.click(importSessions);

    const dialog = await screen.findByTestId('import-session-dialog');
    expect(within(dialog).getByTestId('import-scope-project').textContent).toContain('/tmp/alpha');
    expect(within(dialog).queryByTestId('import-project-select')).toBeNull();
    expect(
      within(within(dialog).getByTestId('import-sessions-section')).getByText('选择 Agent CLI'),
    ).toBeTruthy();
    fireEvent.change(within(dialog).getByTestId('import-agent-select'), {
      target: { value: 'fake-agent' },
    });
    expect(await within(dialog).findByTestId('import-session-native-1')).toBeTruthy();
    expect(daemon.calls.listImportProjects).toHaveBeenCalledWith(
      expect.objectContaining({ agentId: 'fake-agent', limit: 100 }),
    );

    fireEvent.click(within(dialog).getByTestId('import-session-native-2'));
    fireEvent.click(within(dialog).getByTestId('confirm-import-session'));
    await waitFor(() =>
      expect(daemon.calls.importSession).toHaveBeenCalledWith({
        agentId: 'fake-agent',
        projectKey: 'project-a',
        nativeSessionId: 'native-2',
      }),
    );
  });
});

describe('[desktop-chat/import-entry-and-dialog] 已导入与失败处理', () => {
  it('已导入会话禁用，导入失败保留对话框并展示错误', async () => {
    const daemon = createFakeDaemon({
      importAgents: agents,
      importProjects: projects,
      importSessions: sessions,
      importedSession,
    });
    daemon.calls.importSession.mockRejectedValueOnce(new Error('native file unreadable'));
    renderApp(daemon);

    fireEvent.click(await screen.findByTestId('import-sessions'));
    const dialog = await screen.findByTestId('import-session-dialog');
    fireEvent.change(await within(dialog).findByTestId('import-agent-select'), {
      target: { value: 'fake-agent' },
    });
    const projectSelect = (await within(dialog).findByTestId(
      'import-project-select',
    )) as HTMLSelectElement;
    await waitFor(() =>
      expect(within(projectSelect).getByRole('option', { name: /Alpha/ })).toBeTruthy(),
    );
    fireEvent.change(projectSelect, { target: { value: 'project-a' } });

    const imported = (await within(dialog).findByTestId(
      'import-session-native-1',
    )) as HTMLButtonElement;
    expect(imported.disabled).toBe(true);
    expect(
      (within(dialog).getByTestId('confirm-import-session') as HTMLButtonElement).disabled,
    ).toBe(true);

    fireEvent.click(within(dialog).getByTestId('import-session-native-2'));
    fireEvent.click(within(dialog).getByTestId('confirm-import-session'));
    const error = await within(dialog).findByTestId('import-session-error');
    expect(error.textContent).toContain('native file unreadable');
    expect(screen.getByTestId('import-session-dialog')).toBeTruthy();
  });
});
