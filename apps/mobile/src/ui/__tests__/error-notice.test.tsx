import { fireEvent, render, waitFor } from '@testing-library/react-native';
import * as Clipboard from 'expo-clipboard';
import { ErrorNotice } from '../error-notice';

const RAW_NETWORK_ERROR =
  '[unknown] fetch failed: java.net.ConnectException: Failed to connect to /192.168.10.20:54823';

describe('ErrorNotice', () => {
  it('shows a readable summary and keeps the raw detail collapsed', async () => {
    const view = await render(
      <ErrorNotice error={new Error(RAW_NETWORK_ERROR)} testID="test-error" />,
    );

    expect(view.getByTestId('test-error')).toHaveTextContent('无法连接到服务器');
    expect(view.getByText(/无需与电脑处于同一局域网/)).toBeTruthy();
    expect(view.queryByTestId('test-error-detail')).toBeNull();
    expect(view.queryByText(/java\.net\.ConnectException/)).toBeNull();

    await fireEvent.press(view.getByTestId('test-error-details'));
    expect(view.getByTestId('test-error-detail')).toHaveTextContent(
      /java\.net\.ConnectException/,
    );
    expect(view.getByTestId('test-error-detail')).not.toHaveTextContent(
      /\[unknown\]/,
    );
  });

  it('renders Chinese business messages verbatim without a details toggle', async () => {
    const view = await render(
      <ErrorNotice
        error={new Error('结束日期必须不早于开始日期')}
        testID="range-error"
      />,
    );

    expect(view.getByTestId('range-error')).toHaveTextContent(
      '结束日期必须不早于开始日期',
    );
    expect(view.queryByTestId('range-error-details')).toBeNull();
  });

  it('invokes retry when available', async () => {
    const onRetry = jest.fn();
    const view = await render(
      <ErrorNotice
        error={new Error('relay not connected')}
        testID="connection-error"
        onRetry={onRetry}
      />,
    );

    await fireEvent.press(view.getByTestId('connection-error-retry'));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('shows progress and disables retry while retrying', async () => {
    const view = await render(
      <ErrorNotice
        error={new Error('relay not connected')}
        testID="connection-error"
        onRetry={() => undefined}
        retrying
      />,
    );

    const retry = view.getByTestId('connection-error-retry');
    expect(retry).toHaveTextContent('重连中…');
    expect(retry.props.accessibilityState).toEqual({ disabled: true });
  });

  it('does not offer retry for non-retryable errors', async () => {
    const onRetry = jest.fn();
    const view = await render(
      <ErrorNotice
        error={new Error('结束日期必须不早于开始日期')}
        testID="validation-error"
        onRetry={onRetry}
      />,
    );

    expect(view.queryByTestId('validation-error-retry')).toBeNull();
  });

  it('copies the diagnostic text from the expanded details', async () => {
    const setStringAsync = Clipboard.setStringAsync as jest.Mock;
    setStringAsync.mockClear();

    const view = await render(
      <ErrorNotice error={new Error(RAW_NETWORK_ERROR)} testID="copy-error" />,
    );
    await fireEvent.press(view.getByTestId('copy-error-details'));
    await fireEvent.press(view.getByTestId('copy-error-copy'));

    expect(setStringAsync).toHaveBeenCalledTimes(1);
    const copied = setStringAsync.mock.calls[0]?.[0] as string;
    expect(copied).toContain('错误码：unknown');
    expect(copied).toContain('java.net.ConnectException');
    await waitFor(() => expect(view.getByText('已复制')).toBeTruthy());
  });

  it('exposes alert semantics', async () => {
    const view = await render(
      <ErrorNotice error={new Error('relay disconnected')} testID="alert-error" />,
    );
    expect(view.getByTestId('alert-error-notice').props.accessibilityRole).toBe(
      'alert',
    );
  });
});
