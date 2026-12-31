jest.mock('react-native/Libraries/Components/RefreshControl/RefreshControl', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports, @typescript-eslint/consistent-type-imports
  const React = require('react') as typeof import('react');
  return {
    __esModule: true,
    default: (props: Record<string, unknown>) =>
      React.createElement('MockRefreshControl', props),
  };
});

import { act, fireEvent, render } from '@testing-library/react-native';
import { Platform, StyleSheet, Text } from 'react-native';
import { AndroidRefreshControl, PullToRefreshScrollView } from '../pull-to-refresh.js';
import { PullToRefreshFlashList } from '../pull-to-refresh-flash-list.js';

describe('Android 原生下拉刷新', () => {
  const originalOS = Platform.OS;
  beforeAll(() => {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
  });
  afterAll(() => {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: originalOS });
  });

  it('原生 RefreshControl 使用主题色并触发 onRefresh', async () => {
    const onRefresh = jest.fn();
    const view = await render(
      <AndroidRefreshControl
        refreshing={false}
        onRefresh={onRefresh}
        refreshTestID="android-refresh"
      />,
    );
    const control = view.getByTestId('android-refresh');
    expect(control.props.refreshing).toBe(false);
    expect(control.props.colors).toEqual([expect.any(String)]);
    await act(async () => {
      fireEvent(control, 'refresh');
    });
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it('保留 RN ScrollView 注入的列表内容', async () => {
    const view = await render(
      <AndroidRefreshControl refreshing={false} onRefresh={jest.fn()}>
        <Text>injected-content</Text>
      </AndroidRefreshControl>,
    );
    expect(view.getByText('injected-content')).toBeTruthy();
  });

  it('可滚动 ScrollView 列表挂载原生 RefreshControl', async () => {
    const onRefresh = jest.fn();
    const view = await render(
      <PullToRefreshScrollView
        refreshing={false}
        onRefresh={onRefresh}
        refreshTestID="android-scroll-refresh"
      >
        <Text>row</Text>
      </PullToRefreshScrollView>,
    );
    expect(view.getByText('row')).toBeTruthy();
    const control = view.getByTestId('android-scroll-refresh');
    expect(control.props.refreshing).toBe(false);
    await act(async () => {
      fireEvent(control, 'refresh');
    });
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it('透传 ScrollView 注入的布局样式，让刷新容器铺满视口', async () => {
    const view = await render(
      <AndroidRefreshControl
        style={{ flex: 1 }}
        refreshing={false}
        onRefresh={jest.fn()}
        refreshTestID="android-fill-refresh"
      />,
    );
    const control = view.getByTestId('android-fill-refresh');
    expect(StyleSheet.flatten(control.props.style)).toMatchObject({ flex: 1 });
  });

  it('可滚动 FlashList 列表挂载原生 RefreshControl', async () => {
    const onRefresh = jest.fn();
    const view = await render(
      <PullToRefreshFlashList
        data={[{ id: 'a' }]}
        renderItem={({ item }) => <Text>{item.id}</Text>}
        keyExtractor={(item) => item.id}
        refreshing={false}
        onRefresh={onRefresh}
        refreshTestID="android-list-refresh"
      />,
    );
    expect(view.getByText('a')).toBeTruthy();
    const control = view.getByTestId('android-list-refresh');
    expect(control.props.refreshing).toBe(false);
    await act(async () => {
      fireEvent(control, 'refresh');
    });
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });
});
