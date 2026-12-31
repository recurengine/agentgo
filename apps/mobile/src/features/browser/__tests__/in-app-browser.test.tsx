import { act, fireEvent, render, within } from '@testing-library/react-native';
import { useState } from 'react';
import { BackHandler, Linking, Pressable, Text } from 'react-native';
import { InAppBrowserProvider, useInAppBrowser } from '../in-app-browser';

const webViewMock = (
  jest.requireMock('react-native-webview') as {
    __mock: { goBack: jest.Mock; reload: jest.Mock };
  }
).__mock;

function Harness({ href }: { href: string }) {
  const { openExternalUrl } = useInAppBrowser();
  const [count, setCount] = useState(0);
  return (
    <>
      <Pressable testID="open-link" onPress={() => openExternalUrl(href)}>
        <Text>open</Text>
      </Pressable>
      <Pressable testID="counter" onPress={() => setCount((value) => value + 1)}>
        <Text>count</Text>
      </Pressable>
      <Text testID="counter-value">{count}</Text>
    </>
  );
}

function navigation(overrides: Partial<{ url: string; title: string; canGoBack: boolean; loading: boolean }>) {
  return {
    url: 'https://example.com/docs',
    title: '',
    canGoBack: false,
    loading: false,
    ...overrides,
  };
}

async function renderHarness(href: string) {
  const view = await render(
    <InAppBrowserProvider>
      <Harness href={href} />
    </InAppBrowserProvider>,
  );
  await fireEvent.press(view.getByTestId('open-link'));
  return view;
}

beforeEach(() => {
  jest.clearAllMocks();
  (Linking.openURL as jest.Mock).mockResolvedValue(undefined);
});

describe('[mobile-workspace/link-open-in-app] 应用内打开网页', () => {
  it('点击 http(s) 链接打开内嵌页并显示主机名', async () => {
    const view = await renderHarness('https://example.com/docs');
    expect(view.getByTestId('browser-webview').props.accessibilityLabel).toBe(
      'https://example.com/docs',
    );
    const bar = within(view.getByTestId('browser-app-bar'));
    expect(bar.getByTestId('app-bar-title')).toHaveTextContent('example.com');
    expect(Linking.openURL).not.toHaveBeenCalled();
  });

  it('页面标题与主机名分层展示', async () => {
    const view = await renderHarness('https://example.com/docs');
    await act(async () => {
      await view
        .getByTestId('browser-webview')
        .props.onNavigationStateChange(navigation({ title: 'Docs' }));
    });
    const bar = within(view.getByTestId('browser-app-bar'));
    expect(bar.getByTestId('app-bar-title')).toHaveTextContent('Docs');
    expect(bar.getByTestId('app-bar-subtitle')).toHaveTextContent('example.com');
  });
});

describe('[mobile-workspace/browser-system-open] 系统浏览器入口', () => {
  it('用系统浏览器打开当前页并保留内嵌页', async () => {
    const view = await renderHarness('https://example.com/docs');
    await act(async () => {
      await view
        .getByTestId('browser-webview')
        .props.onNavigationStateChange(navigation({ url: 'https://example.com/next' }));
    });
    await fireEvent.press(view.getByTestId('browser-open-external'));
    expect(Linking.openURL).toHaveBeenCalledWith('https://example.com/next');
    expect(view.getByTestId('in-app-browser')).toBeTruthy();
  });
});

describe('[mobile-workspace/browser-history-back] 返回先回退网页历史', () => {
  it('有历史时先回退网页历史', async () => {
    const view = await renderHarness('https://example.com/docs');
    await act(async () => {
      await view
        .getByTestId('browser-webview')
        .props.onNavigationStateChange(navigation({ canGoBack: true }));
    });
    await fireEvent.press(
      within(view.getByTestId('browser-app-bar')).getByTestId('app-bar-back'),
    );
    expect(webViewMock.goBack).toHaveBeenCalledTimes(1);
    expect(view.getByTestId('in-app-browser')).toBeTruthy();
  });

  it('Android 返回键有历史时回退，无历史时关闭', async () => {
    const handlers: Array<() => boolean | undefined> = [];
    const spy = jest.spyOn(BackHandler, 'addEventListener').mockImplementation((_event, handler) => {
      const wrapped = handler as () => boolean | undefined;
      handlers.push(wrapped);
      return {
        remove: () => {
          const index = handlers.indexOf(wrapped);
          if (index >= 0) handlers.splice(index, 1);
        },
      };
    });
    try {
      const view = await renderHarness('https://example.com/docs');
      await act(async () => {
        await view
          .getByTestId('browser-webview')
          .props.onNavigationStateChange(navigation({ canGoBack: true }));
      });
      let consumed = false;
      await act(async () => {
        consumed = handlers[handlers.length - 1]?.() ?? false;
      });
      expect(consumed).toBe(true);
      expect(webViewMock.goBack).toHaveBeenCalledTimes(1);

      await act(async () => {
        await view
          .getByTestId('browser-webview')
          .props.onNavigationStateChange(navigation({ canGoBack: false }));
      });
      await act(async () => {
        consumed = handlers[handlers.length - 1]?.() ?? false;
      });
      expect(consumed).toBe(true);
      expect(view.queryByTestId('in-app-browser')).toBeNull();
    } finally {
      spy.mockRestore();
    }
  });
});

describe('[mobile-workspace/browser-close-restore] 关闭恢复来源页面', () => {
  it('关闭后来源页面保持挂载与状态', async () => {
    const view = await render(
      <InAppBrowserProvider>
        <Harness href="https://example.com/docs" />
      </InAppBrowserProvider>,
    );
    await fireEvent.press(view.getByTestId('counter'));
    await fireEvent.press(view.getByTestId('open-link'));
    await fireEvent.press(
      within(view.getByTestId('browser-app-bar')).getByTestId('app-bar-back'),
    );
    expect(view.queryByTestId('in-app-browser')).toBeNull();
    expect(view.getByTestId('counter-value')).toHaveTextContent('1');
  });
});

describe('[mobile-workspace/browser-scheme-boundary] 协议边界', () => {
  it('mailto 不进入内嵌页，直接交给系统', async () => {
    const view = await renderHarness('mailto:hi@example.com');
    expect(view.queryByTestId('in-app-browser')).toBeNull();
    expect(Linking.openURL).toHaveBeenCalledWith('mailto:hi@example.com');
  });

  it('WebView 只放行 http/https，其他协议交给系统', async () => {
    const view = await renderHarness('https://example.com');
    const webView = view.getByTestId('browser-webview');
    await expect(
      fireEvent(webView, 'shouldStartLoadWithRequest', { url: 'https://example.com/x' }),
    ).resolves.toBe(true);
    await expect(
      fireEvent(webView, 'shouldStartLoadWithRequest', { url: 'mailto:hi@example.com' }),
    ).resolves.toBe(false);
    expect(Linking.openURL).toHaveBeenCalledWith('mailto:hi@example.com');
  });
});
