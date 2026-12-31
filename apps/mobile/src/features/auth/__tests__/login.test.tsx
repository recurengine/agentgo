import { fireEvent, render, waitFor } from '@testing-library/react-native';
import * as Clipboard from 'expo-clipboard';
import { LoginScreen } from '../LoginScreen';

describe('[mobile-remote-access/login-credential] LoginScreen', () => {
  it('只提供扫码与登录凭证两种入口', async () => {
    const view = await render(
      <LoginScreen
        busy={false}
        error={null}
        onScan={() => undefined}
        onCredential={async () => undefined}
      />,
    );
    expect(view.getByTestId('login-scan-start')).toBeTruthy();
    expect(view.getByTestId('login-credential')).toBeTruthy();
    expect(view.queryByTestId('server-url')).toBeNull();
    expect(view.queryByTestId('login-email')).toBeNull();
    expect(view.queryByTestId('login-code')).toBeNull();
  });

  it('提交去除首尾空白的登录凭证', async () => {
    const onCredential = jest.fn(async () => undefined);
    const view = await render(
      <LoginScreen
        busy={false}
        error={null}
        onScan={() => undefined}
        onCredential={onCredential}
      />,
    );
    const payload =
      'agentgo://login?server=http%3A%2F%2Flocalhost%3A8080&credential=credential-1';
    await fireEvent.changeText(view.getByTestId('login-credential'), `  ${payload}  `);
    await fireEvent.press(view.getByTestId('login-credential-submit'));
    expect(onCredential).toHaveBeenCalledWith(payload);
  });

  it('粘贴剪贴板中的登录凭证', async () => {
    const payload =
      'agentgo://login?server=http%3A%2F%2Flocalhost%3A8080&credential=credential-2';
    (Clipboard.getStringAsync as jest.Mock).mockResolvedValueOnce(payload);
    const view = await render(
      <LoginScreen
        busy={false}
        error={null}
        onScan={() => undefined}
        onCredential={async () => undefined}
      />,
    );
    await fireEvent.press(view.getByTestId('login-credential-paste'));
    await waitFor(() =>
      expect(view.getByTestId('login-credential').props.value).toBe(payload),
    );
  });

  it('点击扫码入口', async () => {
    const onScan = jest.fn();
    const view = await render(
      <LoginScreen
        busy={false}
        error={null}
        onScan={onScan}
        onCredential={async () => undefined}
      />,
    );
    await fireEvent.press(view.getByTestId('login-scan-start'));
    expect(onScan).toHaveBeenCalledTimes(1);
  });

  it('显示登录错误', async () => {
    const view = await render(
      <LoginScreen
        busy={false}
        error="登录凭证无效或已过期"
        onScan={() => undefined}
        onCredential={async () => undefined}
      />,
    );
    expect(view.getByTestId('login-error')).toHaveTextContent('登录凭证无效或已过期');
  });
});
