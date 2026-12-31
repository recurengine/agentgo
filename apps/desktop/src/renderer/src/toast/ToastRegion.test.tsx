import { act, fireEvent, render, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MessagesProvider } from '../lib/i18n.js';
import { ToastRegion } from './ToastRegion.js';
import { useToasts } from './use-toasts.js';

const MESSAGES = ['甲', '乙', '丙', '丁'];

function Harness(): ReactElement {
  const { toasts, pushToast, pushErrorToast, dismissToast } = useToasts();
  return (
    <>
      {MESSAGES.map((message, index) => (
        <button
          key={message}
          type="button"
          data-testid={`push-${index}`}
          onClick={() => pushToast(message)}
        >
          {message}
        </button>
      ))}
      <button
        type="button"
        data-testid="push-error"
        onClick={() => pushErrorToast(new Error('boom failed'))}
      >
        error
      </button>
      <button
        type="button"
        data-testid="push-server-error"
        onClick={() => pushErrorToast(new Error('[internal] db down'))}
      >
        server error
      </button>
      <ToastRegion toasts={toasts} onDismiss={dismissToast} />
    </>
  );
}

describe('[desktop-shell/toast-feedback] toast 生命周期', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('约 4 秒后自动消失，容器具备 live region 语义', () => {
    render(<Harness />);
    fireEvent.click(screen.getByTestId('push-0'));

    const region = screen.getByTestId('toast-region');
    expect(region.getAttribute('role')).toBe('status');
    expect(region.getAttribute('aria-live')).toBe('polite');
    expect(screen.getAllByTestId('toast')).toHaveLength(1);

    act(() => {
      vi.advanceTimersByTime(3999);
    });
    expect(screen.getAllByTestId('toast')).toHaveLength(1);

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.queryByTestId('toast')).toBeNull();
  });

  it('多条 toast 独立计时', () => {
    render(<Harness />);
    fireEvent.click(screen.getByTestId('push-0'));
    act(() => {
      vi.advanceTimersByTime(2000);
    });

    fireEvent.click(screen.getByTestId('push-1'));
    expect(screen.getAllByTestId('toast')).toHaveLength(2);

    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(screen.getAllByTestId('toast')).toHaveLength(1);
    expect(screen.getByTestId('toast').textContent).toBe('乙');

    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(screen.queryByTestId('toast')).toBeNull();
  });

  it('相同文案只保留一条并重置计时', () => {
    render(<Harness />);
    fireEvent.click(screen.getByTestId('push-0'));
    act(() => {
      vi.advanceTimersByTime(3000);
    });

    fireEvent.click(screen.getByTestId('push-0'));
    expect(screen.getAllByTestId('toast')).toHaveLength(1);

    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(screen.getAllByTestId('toast')).toHaveLength(1);

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.queryByTestId('toast')).toBeNull();
  });

  it('最多保留 3 条且最新在前', () => {
    render(<Harness />);
    for (let index = 0; index < MESSAGES.length; index += 1) {
      fireEvent.click(screen.getByTestId(`push-${index}`));
    }

    const visible = screen.getAllByTestId('toast');
    expect(visible).toHaveLength(3);
    expect(visible.map((toast) => toast.textContent)).toEqual(['丁', '丙', '乙']);
  });

  it('卸载时清理定时器', () => {
    const onDismiss = vi.fn();
    const { unmount } = render(
      <ToastRegion
        toasts={[{ id: 1, tone: 'message', message: '挂载后卸载' }]}
        onDismiss={onDismiss}
      />,
    );

    unmount();
    act(() => {
      vi.advanceTimersByTime(4000);
    });
    expect(onDismiss).not.toHaveBeenCalled();
  });
});

describe('[desktop-shell/global-error-toast] 全局错误以 toast 呈现', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('错误 toast 显示可读摘要并可展开诊断详情', () => {
    render(<Harness />);
    fireEvent.click(screen.getByTestId('push-error'));

    expect(screen.getByTestId('toast-error').textContent).toBe('操作失败，请重试');
    expect(screen.getByTestId('toast-error').closest('.toast--error')).not.toBeNull();
    fireEvent.click(screen.getByTestId('toast-error-details'));
    expect(screen.getByTestId('toast-error-detail').textContent).toContain('boom failed');
  });

  it('服务端内部错误显示服务器处理失败', () => {
    render(<Harness />);
    fireEvent.click(screen.getByTestId('push-server-error'));

    expect(screen.getByTestId('toast-error').textContent).toBe('服务器处理失败');
    fireEvent.click(screen.getByTestId('toast-error-details'));
    expect(screen.getByTestId('toast-error-detail').textContent).toContain('db down');
    expect(screen.getByTestId('toast-error-detail').textContent).toContain('internal');
  });

  it('错误 toast 约 8 秒后自动消失', () => {
    render(<Harness />);
    fireEvent.click(screen.getByTestId('push-error'));

    act(() => {
      vi.advanceTimersByTime(7999);
    });
    expect(screen.getByTestId('toast-error')).toBeTruthy();

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.queryByTestId('toast-error')).toBeNull();
  });

  it('悬停时暂停计时，移开后按剩余时间继续', () => {
    render(<Harness />);
    fireEvent.click(screen.getByTestId('push-error'));
    act(() => {
      vi.advanceTimersByTime(4000);
    });

    const toast = screen.getByTestId('toast');
    fireEvent.pointerEnter(toast);
    act(() => {
      vi.advanceTimersByTime(20000);
    });
    expect(screen.getByTestId('toast-error')).toBeTruthy();

    fireEvent.pointerLeave(toast);
    act(() => {
      vi.advanceTimersByTime(3999);
    });
    expect(screen.getByTestId('toast-error')).toBeTruthy();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.queryByTestId('toast-error')).toBeNull();
  });

  it('展开详情时暂停计时', () => {
    render(<Harness />);
    fireEvent.click(screen.getByTestId('push-error'));
    act(() => {
      vi.advanceTimersByTime(1000);
    });

    fireEvent.click(screen.getByTestId('toast-error-details'));
    act(() => {
      vi.advanceTimersByTime(20000);
    });
    expect(screen.getByTestId('toast-error-detail')).toBeTruthy();

    const toggle = screen.getByTestId('toast-error-details');
    fireEvent.click(toggle);
    fireEvent.blur(toggle);
    act(() => {
      vi.advanceTimersByTime(7000);
    });
    expect(screen.queryByTestId('toast-error')).toBeNull();
  });

  it('相同错误只保留一条，不同类型共享队列且最多 3 条', () => {
    render(<Harness />);
    fireEvent.click(screen.getByTestId('push-error'));
    fireEvent.click(screen.getByTestId('push-error'));
    expect(screen.getAllByTestId('toast')).toHaveLength(1);

    fireEvent.click(screen.getByTestId('push-server-error'));
    fireEvent.click(screen.getByTestId('push-0'));
    fireEvent.click(screen.getByTestId('push-1'));
    const visible = screen.getAllByTestId('toast');
    expect(visible).toHaveLength(3);
    expect(visible[0]?.textContent).toBe('乙');
    expect(visible[1]?.textContent).toBe('甲');
    expect(visible[2]?.textContent).toContain('服务器处理失败');
  });
});

describe('[localization/error-copy-locale] 错误 toast 文案随语言切换', () => {
  it('已显示的错误 toast 按当前语言重新描述', () => {
    const toasts = [{ id: 1, tone: 'error' as const, error: new Error('[internal] failed') }];
    const { rerender } = render(
      <MessagesProvider language="zh-CN">
        <ToastRegion toasts={toasts} onDismiss={() => undefined} />
      </MessagesProvider>,
    );
    expect(screen.getByTestId('toast-error').textContent).toBe('服务器处理失败');

    rerender(
      <MessagesProvider language="en">
        <ToastRegion toasts={toasts} onDismiss={() => undefined} />
      </MessagesProvider>,
    );
    expect(screen.getByTestId('toast-error').textContent).toBe(
      'The server could not complete the request',
    );
  });
});
