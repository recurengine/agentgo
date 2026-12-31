import { fireEvent, render } from '@testing-library/react-native';
import { Linking } from 'react-native';
import { InAppBrowserProvider } from '../../browser/in-app-browser';
import { MarkdownView } from '../Markdown';

beforeEach(() => {
  jest.clearAllMocks();
  (Linking.openURL as jest.Mock).mockResolvedValue(undefined);
});

async function renderMarkdown(text: string) {
  return render(
    <InAppBrowserProvider>
      <MarkdownView text={text} />
    </InAppBrowserProvider>,
  );
}

describe('[mobile-workspace/link-open-in-app] 助手 Markdown 链接', () => {
  it('http(s) 链接在应用内嵌浏览器打开', async () => {
    const view = await renderMarkdown('查看 [文档](https://example.com/docs)');
    await fireEvent.press(view.getByText('文档'));
    expect(view.getByTestId('browser-webview').props.accessibilityLabel).toBe(
      'https://example.com/docs',
    );
    expect(Linking.openURL).not.toHaveBeenCalled();
  });

  it('javascript 链接不可点击', async () => {
    const view = await renderMarkdown('[危险](javascript:alert(1))');
    const literal = view.getByText('[危险](javascript:alert(1))');
    expect(literal).toBeTruthy();
    await fireEvent.press(literal);
    expect(view.queryByTestId('in-app-browser')).toBeNull();
    expect(Linking.openURL).not.toHaveBeenCalled();
  });

  it('[mobile-workspace/browser-scheme-boundary] mailto 继续交给系统', async () => {
    const view = await renderMarkdown('[邮件](mailto:hi@example.com)');
    await fireEvent.press(view.getByText('邮件'));
    expect(view.queryByTestId('in-app-browser')).toBeNull();
    expect(Linking.openURL).toHaveBeenCalledWith('mailto:hi@example.com');
  });
});

describe('[mobile-workspace/assistant-markdown] 助手 Markdown 表格', () => {
  it('两列表格按单元格渲染且不横向滚动', async () => {
    const view = await renderMarkdown(
      ['| 能力 | 说明 |', '| --- | --- |', '| 模型 | 同一界面管理供应商 |'].join('\n'),
    );
    expect(view.getByTestId('markdown-table')).toBeTruthy();
    expect(view.getByTestId('markdown-table-head')).toBeTruthy();
    expect(view.getByTestId('markdown-table-row-0')).toBeTruthy();
    expect(view.getByText('能力')).toBeTruthy();
    expect(view.getByText('同一界面管理供应商')).toBeTruthy();
    expect(view.queryByTestId('markdown-table-scroll')).toBeNull();
  });

  it('三列及以上表格可横向滚动', async () => {
    const view = await renderMarkdown(
      ['| 列一 | 列二 | 列三 |', '| --- | --- | --- |', '| 甲 | 乙 | 丙 |'].join('\n'),
    );
    expect(view.getByTestId('markdown-table-scroll').props.horizontal).toBe(true);
    expect(view.getByText('丙')).toBeTruthy();
  });

  it('空表头不渲染表头行', async () => {
    const view = await renderMarkdown(
      ['| | |', '| --- | --- |', '| 甲 | 乙 |'].join('\n'),
    );
    expect(view.queryByTestId('markdown-table-head')).toBeNull();
    expect(view.getByText('甲')).toBeTruthy();
    expect(view.getByText('乙')).toBeTruthy();
  });
});

describe('[mobile-workspace/local-service-link] 本地服务链接', () => {
  it('回环地址交给电脑打开而不是手机 WebView', async () => {
    const onOpenLocalServiceUrl = jest.fn();
    const view = await render(
      <InAppBrowserProvider>
        <MarkdownView
          text="[本地服务](http://127.0.0.1:5173/)"
          onOpenLocalServiceUrl={onOpenLocalServiceUrl}
        />
      </InAppBrowserProvider>,
    );

    await fireEvent.press(view.getByText(/本地服务/));

    expect(onOpenLocalServiceUrl).toHaveBeenCalledWith('http://127.0.0.1:5173/');
    expect(view.queryByTestId('in-app-browser')).toBeNull();
  });
});
