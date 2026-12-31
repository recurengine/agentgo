import { describe, expect, it } from 'vitest';
import { CHAT_SCROLL_BOTTOM_THRESHOLD_PX, isChatNearBottom } from './chat-scroll.js';

describe('isChatNearBottom', () => {
  it('距底部在阈值内视为位于底部', () => {
    expect(
      isChatNearBottom({ scrollTop: 600, scrollHeight: 1000, clientHeight: 400 }),
    ).toBe(true);
    expect(
      isChatNearBottom({ scrollTop: 576, scrollHeight: 1000, clientHeight: 400 }),
    ).toBe(true);
  });

  it('距底部超出阈值不视为位于底部', () => {
    expect(
      isChatNearBottom({ scrollTop: 575, scrollHeight: 1000, clientHeight: 400 }),
    ).toBe(false);
    expect(
      isChatNearBottom({ scrollTop: 0, scrollHeight: 1000, clientHeight: 400 }),
    ).toBe(false);
  });

  it('内容不足一屏视为位于底部', () => {
    expect(
      isChatNearBottom({ scrollTop: 0, scrollHeight: 200, clientHeight: 400 }),
    ).toBe(true);
  });

  it('阈值可覆盖', () => {
    const metrics = { scrollTop: 576, scrollHeight: 1000, clientHeight: 400 };
    expect(isChatNearBottom(metrics, CHAT_SCROLL_BOTTOM_THRESHOLD_PX - 1)).toBe(false);
  });
});
