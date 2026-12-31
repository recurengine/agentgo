import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from './App.js';
import { MemoryStorage, createFakeDaemon, desktopSettings } from './test-utils.js';

// jsdom 没有 PointerEvent / pointer capture，用 MouseEvent 子类补上测试所需字段。
class FakePointerEvent extends MouseEvent {
  readonly pointerId: number;

  constructor(type: string, init: PointerEventInit = {}) {
    super(type, init);
    this.pointerId = init.pointerId ?? 0;
  }
}

beforeEach(() => {
  Object.defineProperty(window, 'PointerEvent', {
    configurable: true,
    writable: true,
    value: FakePointerEvent,
  });
});

afterEach(() => {
  Reflect.deleteProperty(window, 'PointerEvent');
});

function renderApp(
  settings = desktopSettings(),
  storage = new MemoryStorage(),
): { app: HTMLElement; resizer: HTMLElement; storage: MemoryStorage } {
  render(
    <App daemonClient={createFakeDaemon().client} initialSettings={settings} storage={storage} />,
  );
  return {
    app: screen.getByTestId('app'),
    resizer: screen.getByTestId('pane-resizer'),
    storage,
  };
}

describe('[desktop-shell/sidebar-resize] 列表栏宽度可调', () => {
  it('拖动分隔条实时更新宽度并在松开后持久化', async () => {
    const { app, resizer, storage } = renderApp();

    fireEvent.pointerDown(resizer, { button: 0, pointerId: 1, clientX: 300 });
    fireEvent.pointerMove(resizer, { pointerId: 1, clientX: 380 });
    expect(app.style.getPropertyValue('--sidebar-w')).toBe('368px');

    fireEvent.pointerUp(resizer, { pointerId: 1, clientX: 380 });
    await waitFor(() =>
      expect(JSON.parse(storage.getItem('agentgo.desktop.settings') ?? '{}')).toMatchObject({
        sidebarWidth: 368,
      }),
    );
  });

  it('宽度限制在允许范围内', () => {
    const { app, resizer } = renderApp();
    fireEvent.pointerDown(resizer, { button: 0, pointerId: 1, clientX: 300 });

    // jsdom 视口 1024：max = min(560, 1024 - 60 - 420) = 544。
    fireEvent.pointerMove(resizer, { pointerId: 1, clientX: 5000 });
    expect(app.style.getPropertyValue('--sidebar-w')).toBe('544px');

    fireEvent.pointerMove(resizer, { pointerId: 1, clientX: -5000 });
    expect(app.style.getPropertyValue('--sidebar-w')).toBe('200px');

    fireEvent.pointerUp(resizer, { pointerId: 1, clientX: -5000 });
  });

  it('使用持久化宽度，双击恢复默认', async () => {
    const { app, resizer } = renderApp(desktopSettings({ sidebarWidth: 340 }));
    expect(app.style.getPropertyValue('--sidebar-w')).toBe('340px');

    fireEvent.doubleClick(resizer);
    await waitFor(() => expect(app.style.getPropertyValue('--sidebar-w')).toBe(''));
  });

  it('方向键调整宽度，Shift 使用更大步长', () => {
    const { app, resizer } = renderApp();

    fireEvent.keyDown(resizer, { key: 'ArrowRight' });
    expect(app.style.getPropertyValue('--sidebar-w')).toBe('296px');

    fireEvent.keyDown(resizer, { key: 'ArrowLeft', shiftKey: true });
    expect(app.style.getPropertyValue('--sidebar-w')).toBe('272px');
  });
});
