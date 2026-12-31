import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { useSessionChat } from './use-session-chat.js';
import type { SessionTab } from '../sessions/types.js';

function fakeScrollElement(scrollTop: number, scrollHeight = 1000, clientHeight = 400) {
  return { scrollTop, scrollHeight, clientHeight } as HTMLDivElement;
}

describe('[desktop-chat/return-to-chat-bottom] 从文件页返回聊天定位底部', () => {
  it('点击会话标签返回聊天时定位到最新消息', () => {
    const { result, rerender } = renderHook(
      ({ tab }: { tab: SessionTab }) =>
        useSessionChat({ client: null, selected: 's1', visible: true, tab }),
      { initialProps: { tab: 'chat' as SessionTab } },
    );
    const element = fakeScrollElement(0);
    act(() => {
      result.current.scrollRef.current = element;
    });
    element.scrollTop = 520;
    act(() => {
      result.current.onScroll();
    });

    rerender({ tab: 'files' });
    rerender({ tab: 'chat' });

    expect(element.scrollTop).toBe(1000);
  });

  it('内容高度增长后的延迟滚动事件不清除底部跟随', () => {
    const { result } = renderHook(() =>
      useSessionChat({ client: null, selected: 's1', visible: true, tab: 'chat' }),
    );
    const element = fakeScrollElement(0, 1000, 400);
    act(() => {
      result.current.scrollRef.current = element;
    });
    element.scrollTop = 900;
    act(() => {
      result.current.onScroll();
    });
    expect(result.current.stickToBottomRef.current).toBe(true);

    // 程序化贴底后虚拟化测量使总高度增长，浏览器仍派发旧位置的滚动事件。
    const grown = fakeScrollElement(1000, 5000, 400);
    act(() => {
      result.current.scrollRef.current = grown;
    });
    act(() => {
      result.current.onScroll();
    });

    expect(result.current.stickToBottomRef.current).toBe(true);
  });

  it('用户上翻离开底部时清除跟随', () => {
    const { result } = renderHook(() =>
      useSessionChat({ client: null, selected: 's1', visible: true, tab: 'chat' }),
    );
    const element = fakeScrollElement(0, 1000, 400);
    act(() => {
      result.current.scrollRef.current = element;
    });
    element.scrollTop = 900;
    act(() => {
      result.current.onScroll();
    });
    expect(result.current.stickToBottomRef.current).toBe(true);

    element.scrollTop = 100;
    act(() => {
      result.current.onScroll();
    });

    expect(result.current.stickToBottomRef.current).toBe(false);
  });

  it('从文件页点击当前会话后回到最新消息', () => {
    const { result, rerender } = renderHook(
      ({ tab }: { tab: SessionTab }) =>
        useSessionChat({ client: null, selected: 's1', visible: true, tab }),
      { initialProps: { tab: 'chat' as SessionTab } },
    );
    const element = fakeScrollElement(0);
    act(() => {
      result.current.scrollRef.current = element;
    });
    element.scrollTop = 520;
    act(() => {
      result.current.onScroll();
    });

    rerender({ tab: 'files' });
    act(() => {
      result.current.scrollRef.current = null;
    });
    act(() => {
      result.current.scrollToBottom();
    });
    act(() => {
      result.current.scrollRef.current = element;
    });
    rerender({ tab: 'chat' });

    expect(element.scrollTop).toBe(1000);
  });

  it('聊天已挂载时点击会话立即回到最新消息', () => {
    const { result } = renderHook(() =>
      useSessionChat({ client: null, selected: 's1', visible: true, tab: 'chat' }),
    );
    const element = fakeScrollElement(0);
    act(() => {
      result.current.scrollRef.current = element;
    });
    element.scrollTop = 520;
    act(() => {
      result.current.onScroll();
    });

    act(() => {
      result.current.scrollToBottom();
    });

    expect(element.scrollTop).toBe(1000);
  });

  it('上翻离开底部显示回到底部按钮，点击后贴底并隐藏', () => {
    const { result } = renderHook(() =>
      useSessionChat({ client: null, selected: 's1', visible: true, tab: 'chat' }),
    );
    const element = fakeScrollElement(0, 1000, 400);
    act(() => {
      result.current.scrollRef.current = element;
    });
    element.scrollTop = 1000;
    act(() => {
      result.current.onScroll();
    });
    expect(result.current.showScrollToBottom).toBe(false);

    element.scrollTop = 100;
    act(() => {
      result.current.onScroll();
    });
    expect(result.current.showScrollToBottom).toBe(true);

    act(() => {
      result.current.scrollToBottom();
    });
    expect(element.scrollTop).toBe(1000);
    expect(result.current.showScrollToBottom).toBe(false);
  });

  it('切换会话仍然回到最新消息', () => {
    const { result, rerender } = renderHook(
      ({ selected }: { selected: string }) =>
        useSessionChat({ client: null, selected, visible: true, tab: 'chat' }),
      { initialProps: { selected: 's1' } },
    );
    const element = fakeScrollElement(0);
    act(() => {
      result.current.scrollRef.current = element;
    });
    element.scrollTop = 520;
    act(() => {
      result.current.onScroll();
    });

    rerender({ selected: 's2' });

    expect(element.scrollTop).toBe(1000);
  });
});
