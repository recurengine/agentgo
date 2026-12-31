import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { App } from './App.js';
import {
  MemoryStorage,
  createFakeDaemon,
  createFakeServer,
  desktopSettings,
} from './test-utils.js';

const addEntries = [
  ['projects', 'add-project'],
] as const;

function renderApp(): void {
  const daemon = createFakeDaemon();
  const server = createFakeServer();
  render(
    <App
      daemonClient={daemon.client}
      createServer={() => server.server}
      initialSettings={desktopSettings()}
      storage={new MemoryStorage()}
    />,
  );
}

describe('[desktop-shell/list-add-entry] 列表栏添加入口', () => {
  it('列表栏的添加入口固定在列表顶部且不在内容区头部', async () => {
    renderApp();
    await screen.findByTestId('app');

    for (const [nav, testId] of addEntries) {
      fireEvent.click(screen.getByTestId(`nav-${nav}`));
      const button = await screen.findByTestId(testId);
      const listPane = screen.getByTestId('list-pane');
      const actions = screen.getByTestId('pane-actions');

      expect(listPane.firstElementChild).toBe(actions);
      expect(actions.contains(button)).toBe(true);
      expect(button.closest('.content-head')).toBeNull();
      expect(button.closest('.pane-scroll')).toBeNull();
      expect(button.tagName).toBe('BUTTON');
      expect(button.getAttribute('aria-label')).toBeTruthy();
    }
  });

  it('providers 添加按钮位于「已添加供应商」标题行', async () => {
    renderApp();
    await screen.findByTestId('app');
    fireEvent.click(screen.getByTestId('nav-providers'));

    const group = await screen.findByTestId('provider-group-added');
    const button = await screen.findByTestId('add-provider');
    expect(group.contains(button)).toBe(true);
    expect(button.closest('.pane-group-title')).not.toBeNull();
    expect(screen.queryByTestId('pane-actions')).toBeNull();
    expect(screen.queryByTestId('providers-empty-hint')).toBeNull();

    fireEvent.click(button);
    expect((await screen.findAllByTestId('provider-dialog')).length).toBeGreaterThan(0);
  });

  it('会话「发起会话」与导入同排，Agent 与设置无添加操作行', async () => {
    renderApp();
    await screen.findByTestId('app');

    const listPane = screen.getByTestId('list-pane');
    const primaryActions = screen.getByTestId('pane-primary-actions');
    expect(listPane.firstElementChild).toBe(primaryActions);
    expect(primaryActions.contains(screen.getByTestId('new-session'))).toBe(true);
    expect(primaryActions.contains(screen.getByTestId('import-sessions'))).toBe(true);
    expect(screen.queryByTestId('pane-actions')).toBeNull();

    for (const nav of ['agents', 'settings'] as const) {
      fireEvent.click(screen.getByTestId(`nav-${nav}`));
      expect(screen.queryByTestId('pane-actions')).toBeNull();
      for (const [, testId] of addEntries) {
        expect(screen.queryByTestId(testId)).toBeNull();
      }
    }
  });
});
