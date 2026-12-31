import { act, fireEvent, render } from '@testing-library/react-native';
import { Text } from 'react-native';
import { PullToRefreshScrollView } from '../pull-to-refresh.js';

describe('PullToRefreshScrollView', () => {
  it('渲染列表内容并提供无障碍刷新动作', async () => {
    const onRefresh = jest.fn();
    const view = await render(
      <PullToRefreshScrollView
        refreshing={false}
        onRefresh={onRefresh}
        refreshTestID="test-refresh"
      >
        <Text>row</Text>
      </PullToRefreshScrollView>,
    );

    expect(view.getByText('row')).toBeTruthy();
    await act(async () => {
      fireEvent(view.getByTestId('test-refresh'), 'accessibilityTap');
    });
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it('刷新进行中不重复触发', async () => {
    const onRefresh = jest.fn();
    const view = await render(
      <PullToRefreshScrollView
        refreshing
        onRefresh={onRefresh}
        refreshTestID="test-refresh"
      >
        <Text>row</Text>
      </PullToRefreshScrollView>,
    );

    await act(async () => {
      fireEvent(view.getByTestId('test-refresh'), 'accessibilityTap');
    });
    expect(onRefresh).not.toHaveBeenCalled();
  });
});
