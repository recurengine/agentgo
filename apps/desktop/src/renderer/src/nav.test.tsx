import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { App, NAV } from './App.js';
import { MemoryStorage, createFakeDaemon, desktopSettings } from './test-utils.js';

describe('[desktop-shell/six-nav] 六大导航', () => {
  it('按固定顺序展示六个一级导航', async () => {
    const daemon = createFakeDaemon();
    render(
      <App
        daemonClient={daemon.client}
        initialSettings={desktopSettings()}
        storage={new MemoryStorage()}
      />,
    );
    await screen.findByTestId('app');
    const labels = NAV.map((key) => screen.getByTestId(`nav-${key}`).textContent);
    expect(labels).toEqual([
      '会话',
      '项目',
      'Agent',
      '模型供应商',
      '统计',
      '设置',
    ]);
  });

  it('切换导航后主内容区切换', async () => {
    const daemon = createFakeDaemon();
    const { getByTestId, findByTestId } = render(
      <App
        daemonClient={daemon.client}
        initialSettings={desktopSettings()}
        storage={new MemoryStorage()}
      />,
    );
    await findByTestId('app');
    getByTestId('nav-settings').click();
    expect(await findByTestId('settings-page')).toBeTruthy();
  });

  it('[usage-statistics/page] 统计页全宽并隐藏列表栏', async () => {
    const daemon = createFakeDaemon();
    render(
      <App
        daemonClient={daemon.client}
        initialSettings={desktopSettings()}
        storage={new MemoryStorage()}
      />,
    );
    await screen.findByTestId('app');
    screen.getByTestId('nav-statistics').click();
    expect(await screen.findByTestId('statistics-page')).toBeTruthy();
    expect(screen.queryByTestId('list-pane')).toBeNull();
    expect(screen.queryByTestId('pane-resizer')).toBeNull();
    expect(screen.getByTestId('app').className).toContain('is-wide');
  });
});
