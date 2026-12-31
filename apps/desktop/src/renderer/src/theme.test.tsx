import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { App } from './App.js';
import { MemoryStorage, createFakeDaemon, desktopSettings } from './test-utils.js';

describe('[desktop-shell/theme-language] 主题与语言', () => {
  it('切换主题与语言后持久化并重启保留', async () => {
    const daemon = createFakeDaemon();
    const storage = new MemoryStorage();
    const view = render(
      <App
        daemonClient={daemon.client}
        initialSettings={desktopSettings()}
        storage={storage}
      />,
    );
    fireEvent.click(await screen.findByTestId('nav-settings'));
    fireEvent.change(screen.getByTestId('theme-select'), { target: { value: 'dark' } });
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe('dark'));
    expect(JSON.parse(storage.getItem('agentgo.desktop.settings') ?? '{}')).toMatchObject({
      theme: 'dark',
    });

    fireEvent.change(screen.getByTestId('language-select'), {
      target: { value: 'en' },
    });
    await waitFor(() => expect(screen.getByTestId('nav-sessions').textContent).toBe('Sessions'));
    expect(document.documentElement.lang).toBe('en');
    expect(JSON.parse(storage.getItem('agentgo.desktop.settings') ?? '{}')).toMatchObject({
      language: 'en',
    });

    view.unmount();
    render(
      <App daemonClient={daemon.client} storage={storage} />,
    );
    await screen.findByTestId('app');
    expect(screen.getByTestId('nav-sessions').textContent).toBe('Sessions');
    expect(document.documentElement.dataset.theme).toBe('dark');
  });
});
