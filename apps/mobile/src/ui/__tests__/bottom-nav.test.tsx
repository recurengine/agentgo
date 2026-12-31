import { fireEvent, render } from '@testing-library/react-native';
import { BottomNav } from '../BottomNav';
import { MOBILE_TABS } from '../../navigation';

describe('[mobile-workspace/five-nav] 底部导航', () => {
  it('按固定顺序展示五个纯文字入口并标记当前入口', async () => {
    const onSelect = jest.fn();
    const view = await render(<BottomNav active="projects" onSelect={onSelect} />);

    expect(
      MOBILE_TABS.map(
        (tab) => view.getByTestId(`bottom-tab-${tab}`).props.accessibilityLabel,
      ),
    ).toEqual(['会话', '项目', '模型', '统计', '设置']);
    expect(view.getByTestId('bottom-tab-projects').props.accessibilityState).toMatchObject({
      selected: true,
    });
    expect(view.getByTestId('bottom-tab-sessions').props.accessibilityState).toMatchObject({
      selected: false,
    });
    expect(view.queryByTestId('nav-icon')).toBeNull();

    await fireEvent.press(view.getByTestId('bottom-tab-stats'));
    expect(onSelect).toHaveBeenCalledWith('stats');
  });
});
