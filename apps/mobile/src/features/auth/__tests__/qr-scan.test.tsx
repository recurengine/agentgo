import { createElement as mockCreateElement } from 'react';
import { fireEvent, render } from '@testing-library/react-native';
import { Pressable as MockPressable } from 'react-native';
import { useCameraPermissions } from 'expo-camera';
import { QrScanScreen } from '../QrScanScreen';

jest.mock('expo-camera', () => ({
  CameraView: (props: { onBarcodeScanned?: (result: { data: string }) => void }) =>
    mockCreateElement(MockPressable, {
      testID: 'mock-camera',
      onPress: () =>
        props.onBarcodeScanned?.({
          data: 'agentgo://login?server=http%3A%2F%2Flocalhost%3A8080&credential=scan-1',
        }),
    }),
  useCameraPermissions: jest.fn(() => [
    { granted: true, canAskAgain: true, status: 'granted', expires: 'never' },
    jest.fn(),
  ]),
}));

const permissionMock = useCameraPermissions as jest.Mock;

describe('[mobile-remote-access/login-qr] QrScanScreen', () => {
  it('扫描成功后只回调一次', async () => {
    permissionMock.mockReturnValue([
      { granted: true, canAskAgain: true, status: 'granted', expires: 'never' },
      jest.fn(),
    ]);
    const onScanned = jest.fn();
    const view = await render(
      <QrScanScreen busy={false} error={null} onScanned={onScanned} onCancel={() => undefined} />,
    );
    const camera = view.getByTestId('mock-camera');
    await fireEvent.press(camera);
    await fireEvent.press(camera);
    expect(onScanned).toHaveBeenCalledTimes(1);
    expect(onScanned).toHaveBeenCalledWith(
      'agentgo://login?server=http%3A%2F%2Flocalhost%3A8080&credential=scan-1',
    );
  });

  it('相机权限被拒绝时提示并允许返回', async () => {
    permissionMock.mockReturnValue([
      { granted: false, canAskAgain: true, status: 'denied', expires: 'never' },
      jest.fn(async () => ({ granted: false, canAskAgain: true, status: 'denied', expires: 'never' })),
    ]);
    const onCancel = jest.fn();
    const view = await render(
      <QrScanScreen busy={false} error={null} onScanned={() => undefined} onCancel={onCancel} />,
    );
    expect(view.queryByTestId('mock-camera')).toBeNull();
    expect(view.getByTestId('qr-scan-request')).toBeTruthy();
    await fireEvent.press(view.getByTestId('qr-scan-cancel'));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});
