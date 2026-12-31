import { fireEvent, render } from '@testing-library/react-native';
import { SettingsListScreen } from '../SettingsListScreen';

describe('[mobile-workspace/settings-list] 设置一级列表', () => {
  it('展示六项并把 Agent 与分组内容分开回调', async () => {
    const onSelect = jest.fn();
    const onOpenAgents = jest.fn();
    const view = await render(
      <SettingsListScreen onSelect={onSelect} onOpenAgents={onOpenAgents} />,
    );

    for (const item of ['general', 'user', 'computer', 'agents', 'storage', 'about']) {
      expect(view.getByTestId(`settings-item-${item}`)).toBeTruthy();
    }
    expect(view.getAllByText('Agent').length).toBeGreaterThan(0);

    await fireEvent.press(view.getByTestId('settings-item-storage'));
    expect(onSelect).toHaveBeenCalledWith('storage');
    await fireEvent.press(view.getByTestId('settings-item-agents'));
    expect(onOpenAgents).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledTimes(1);
  });
});
