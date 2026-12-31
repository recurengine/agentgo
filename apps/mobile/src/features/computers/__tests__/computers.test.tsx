import { fireEvent, render } from '@testing-library/react-native';
import { ComputersScreen } from '../ComputersScreen';
import { PairScreen } from '../PairScreen';

describe('[mobile-remote-access/multi-computer] ComputersScreen', () => {
  it('展示多台电脑并可选择与添加', async () => {
    const onSelect = jest.fn();
    const onAdd = jest.fn();
    const view = await render(
      <ComputersScreen
        computers={[
          { id: 'c1', name: 'Desktop', pairingKey: 'pairing-key-1', online: true },
          { id: 'c2', name: 'Laptop', pairingKey: 'pairing-key-2', online: false },
        ]}
        busy={false}
        error={null}
        onSelect={onSelect}
        onRefresh={() => undefined}
        onAdd={onAdd}
      />,
    );
    expect(view.getByText('Desktop')).toBeTruthy();
    expect(view.getByText('Laptop')).toBeTruthy();
    expect(view.queryByTestId('settings-open')).toBeNull();
    await fireEvent.press(view.getByTestId('computer-c2'));
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: 'c2' }));
    await fireEvent.press(view.getByTestId('add-computer'));
    expect(onAdd).toHaveBeenCalled();
  });

  it('标记当前电脑且点击当前电脑不触发切换', async () => {
    const onSelect = jest.fn();
    const view = await render(
      <ComputersScreen
        computers={[
          { id: 'c1', name: 'Desktop', pairingKey: 'pairing-key-1', online: true },
          { id: 'c2', name: 'Laptop', pairingKey: 'pairing-key-2', online: false },
        ]}
        activeComputerId="c1"
        busy={false}
        error={null}
        onSelect={onSelect}
        onRefresh={() => undefined}
        onAdd={() => undefined}
      />,
    );

    expect(view.getByTestId('computer-current-c1')).toHaveTextContent('当前');
    expect(view.queryByTestId('computer-current-c2')).toBeNull();

    await fireEvent.press(view.getByTestId('computer-c1'));
    expect(onSelect).not.toHaveBeenCalled();
  });
});

describe('[mobile-remote-access/pairing] PairScreen', () => {
  it('提交登录凭证并触发扫码', async () => {
    const onSubmit = jest.fn(async () => undefined);
    const onScan = jest.fn();
    const view = await render(
      <PairScreen
        busy={false}
        error={null}
        onScan={onScan}
        onSubmit={onSubmit}
        onCancel={() => undefined}
      />,
    );
    await fireEvent.press(view.getByTestId('pair-scan-start'));
    expect(onScan).toHaveBeenCalled();
    const payload =
      'agentgo://login?server=http%3A%2F%2Flocalhost%3A8080&credential=secret&key=key';
    await fireEvent.changeText(view.getByTestId('pair-payload-input'), payload);
    await fireEvent.press(view.getByTestId('pair-submit'));
    expect(onSubmit).toHaveBeenCalledWith(payload);
  });
});
