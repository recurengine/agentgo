import { fireEvent, render, waitFor } from '@testing-library/react-native';
import { View } from 'react-native';
import {
  SwipeBack,
  isSwipeBackEdgeStart,
  shouldCompleteSwipeBack,
  swipeBackTranslation,
  swipeBackVelocity,
} from '../swipe-back.js';

function touch(pageX: number, timestamp: number, pageY = 300) {
  return { nativeEvent: { pageX, pageY, timestamp, touches: [{}] } };
}

type RenderedView = Awaited<ReturnType<typeof render>>;

async function startAtEdge(view: RenderedView, startX: number, startTime = 0): Promise<void> {
  const layer = view.getByTestId('swipe-back');
  expect(
    await fireEvent(layer, 'startShouldSetResponderCapture', touch(startX, startTime)),
  ).toBe(false);
  expect(
    await fireEvent(
      layer,
      'moveShouldSetResponderCapture',
      touch(startX + 20, startTime + 20),
    ),
  ).toBe(true);
  await fireEvent(layer, 'responderGrant', touch(startX + 20, startTime + 20));
}

describe('[mobile-workspace/swipe-back-follow] 手势返回判定', () => {
  it('起始边缘与位移钳制', () => {
    expect(isSwipeBackEdgeStart(0, 20)).toBe(true);
    expect(isSwipeBackEdgeStart(20, 20)).toBe(true);
    expect(isSwipeBackEdgeStart(20.1, 20)).toBe(false);
    expect(isSwipeBackEdgeStart(-1, 20)).toBe(false);
    expect(isSwipeBackEdgeStart(Number.NaN, 20)).toBe(false);
    expect(swipeBackTranslation(-5, 750)).toBe(0);
    expect(swipeBackTranslation(200, 750)).toBe(200);
    expect(swipeBackTranslation(900, 750)).toBe(750);
  });

  it('速度与完成阈值', () => {
    expect(swipeBackVelocity([])).toBe(0);
    expect(swipeBackVelocity([{ x: 1, time: 0 }])).toBe(0);
    expect(swipeBackVelocity([{ x: 5, time: 0 }, { x: 45, time: 40 }])).toBe(1);
    expect(swipeBackVelocity([{ x: 5, time: 100 }, { x: 45, time: 100 }])).toBe(0);
    expect(shouldCompleteSwipeBack(250, 0, 750)).toBe(true);
    expect(shouldCompleteSwipeBack(249, 0, 750)).toBe(false);
    expect(shouldCompleteSwipeBack(30, 0.8, 750)).toBe(true);
    expect(shouldCompleteSwipeBack(30, -0.8, 750)).toBe(false);
    expect(shouldCompleteSwipeBack(10, 1, 750)).toBe(false);
    expect(shouldCompleteSwipeBack(0, 1, 750)).toBe(false);
  });

  it('边缘外或纵向移动不抢占', async () => {
    const view = await render(
      <SwipeBack enabled onBack={jest.fn()} edgeWidth={20}>
        {null}
      </SwipeBack>,
    );
    const layer = view.getByTestId('swipe-back');
    expect(
      await fireEvent(layer, 'startShouldSetResponderCapture', touch(60, 0)),
    ).toBe(false);
    expect(
      await fireEvent(layer, 'moveShouldSetResponderCapture', touch(90, 20)),
    ).toBe(false);

    expect(
      await fireEvent(layer, 'startShouldSetResponderCapture', touch(5, 0)),
    ).toBe(false);
    expect(
      await fireEvent(layer, 'moveShouldSetResponderCapture', touch(30, 20, 420)),
    ).toBe(false);
  });

  it('禁用时不抢占', async () => {
    const view = await render(
      <SwipeBack enabled={false} onBack={jest.fn()} edgeWidth={20}>
        {null}
      </SwipeBack>,
    );
    const layer = view.getByTestId('swipe-back');
    expect(
      await fireEvent(layer, 'startShouldSetResponderCapture', touch(5, 0)),
    ).toBe(false);
    expect(
      await fireEvent(layer, 'moveShouldSetResponderCapture', touch(40, 20)),
    ).toBe(false);
  });

  it('过阈值松手返回一次并结束手势', async () => {
    const onBack = jest.fn();
    const onActiveChange = jest.fn();
    const view = await render(
      <SwipeBack
        enabled
        onBack={onBack}
        onActiveChange={onActiveChange}
        edgeWidth={20}
      >
        {null}
      </SwipeBack>,
    );
    await startAtEdge(view, 5);
    const layer = view.getByTestId('swipe-back');
    await fireEvent(layer, 'responderMove', touch(600, 200));
    await fireEvent(layer, 'responderRelease', touch(600, 220));

    await waitFor(() => expect(onBack).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(onActiveChange.mock.calls).toEqual([[true], [false]]),
    );
  });

  it('快速甩动即使位移不足也返回', async () => {
    const onBack = jest.fn();
    const view = await render(
      <SwipeBack enabled onBack={onBack} edgeWidth={20}>
        {null}
      </SwipeBack>,
    );
    await startAtEdge(view, 5);
    const layer = view.getByTestId('swipe-back');
    await fireEvent(layer, 'responderMove', touch(60, 60));
    await fireEvent(layer, 'responderRelease', touch(60, 70));

    await waitFor(() => expect(onBack).toHaveBeenCalledTimes(1));
  });

  it('[mobile-workspace/swipe-back-cancel] 未过阈值回弹且不返回', async () => {
    const onBack = jest.fn();
    const onActiveChange = jest.fn();
    const view = await render(
      <SwipeBack
        enabled
        onBack={onBack}
        onActiveChange={onActiveChange}
        edgeWidth={20}
      >
        {null}
      </SwipeBack>,
    );
    await startAtEdge(view, 5);
    const layer = view.getByTestId('swipe-back');
    await fireEvent(layer, 'responderMove', touch(120, 400));
    await fireEvent(layer, 'responderRelease', touch(120, 420));

    expect(onBack).not.toHaveBeenCalled();
    // 回弹结束前下方页面保持可见，结束后才释放手势状态。
    await waitFor(() =>
      expect(onActiveChange.mock.calls).toEqual([[true], [false]]),
    );
  });

  it('终止与卸载不返回，并复位 active', async () => {
    const onBack = jest.fn();
    const onActiveChange = jest.fn();
    const view = await render(
      <SwipeBack
        enabled
        onBack={onBack}
        onActiveChange={onActiveChange}
        edgeWidth={20}
      >
        {null}
      </SwipeBack>,
    );
    await startAtEdge(view, 5);
    await fireEvent(view.getByTestId('swipe-back'), 'responderTerminate', touch(40, 20));
    expect(onBack).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(onActiveChange.mock.calls).toEqual([[true], [false]]),
    );

    await startAtEdge(view, 5);
    await view.unmount();

    expect(onBack).not.toHaveBeenCalled();
    expect(onActiveChange.mock.calls).toEqual([
      [true],
      [false],
      [true],
      [false],
    ]);
  });

  it('下层页面挂载在面板下方', async () => {
    const view = await render(
      <SwipeBack
        enabled
        onBack={jest.fn()}
        edgeWidth={20}
        underlay={<View testID="swipe-underlay" />}
      >
        {null}
      </SwipeBack>,
    );
    expect(view.getByTestId('swipe-underlay')).toBeTruthy();
  });

  it('不平移页面时仍按阈值返回', async () => {
    const onBack = jest.fn();
    const view = await render(
      <SwipeBack enabled follow={false} onBack={onBack} edgeWidth={20}>
        {null}
      </SwipeBack>,
    );
    await startAtEdge(view, 5);
    const layer = view.getByTestId('swipe-back');
    await fireEvent(layer, 'responderMove', touch(600, 200));
    await fireEvent(layer, 'responderRelease', touch(600, 220));

    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it('手势中禁用后松手不返回', async () => {
    const onBack = jest.fn();
    const view = await render(
      <SwipeBack enabled onBack={onBack} edgeWidth={20}>
        {null}
      </SwipeBack>,
    );
    await startAtEdge(view, 5);
    await view.rerender(
      <SwipeBack enabled={false} onBack={onBack} edgeWidth={20}>
        {null}
      </SwipeBack>,
    );
    const layer = view.getByTestId('swipe-back');
    await fireEvent(layer, 'responderMove', touch(600, 200));
    await fireEvent(layer, 'responderRelease', touch(600, 220));

    expect(onBack).not.toHaveBeenCalled();
  });
});
