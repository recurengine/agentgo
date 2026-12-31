import { fireEvent, render, within } from '@testing-library/react-native';
import { StyleSheet, Text } from 'react-native';
import { AppBar } from '../AppBar';

describe('AppBar 中间槽位', () => {
  it('有 center 时渲染标题、状态与右操作', async () => {
    const view = await render(
      <AppBar
        title="会话"
        center={<Text testID="center">在线</Text>}
        right={<Text testID="right">＋</Text>}
        testID="tab-app-bar"
      />,
    );
    expect(view.getByTestId('tab-app-bar')).toBeTruthy();
    expect(view.getByTestId('app-bar-title')).toHaveTextContent('会话');
    expect(view.getByTestId('center')).toBeTruthy();
    expect(view.getByTestId('right')).toBeTruthy();
    expect(view.queryByTestId('app-bar-back')).toBeNull();
  });

  it('无 center 时保留标题、右操作与返回', async () => {
    const onBack = jest.fn();
    const view = await render(
      <AppBar
        title="设置 · 通用"
        right={<Text testID="right">视图</Text>}
        onBack={onBack}
      />,
    );
    expect(view.getByTestId('app-bar-title')).toHaveTextContent('设置 · 通用');
    expect(view.getByTestId('right')).toBeTruthy();
    await fireEvent.press(view.getByTestId('app-bar-back'));
    expect(onBack).toHaveBeenCalledTimes(1);
  });
});

describe('AppBar 副标题', () => {
  it('标题下方渲染附加信息，并支持中部省略长标题', async () => {
    const view = await render(
      <AppBar
        title="a/very/long/path/file.ts"
        titleEllipsizeMode="middle"
        subtitle={<Text testID="subtitle">M +1</Text>}
        onBack={() => undefined}
      />,
    );
    expect(view.getByTestId('app-bar-title')).toHaveTextContent('a/very/long/path/file.ts');
    expect(view.getByTestId('app-bar-title').props.ellipsizeMode).toBe('middle');
    expect(view.getByTestId('app-bar-subtitle')).toHaveTextContent('M +1');
    expect(view.getByTestId('app-bar-back')).toBeTruthy();
  });
});

describe('[mobile-workspace/appbar-sync-indicator] AppBar 网络刷新指示', () => {
  it('loading 时在有/无 center 布局下渲染指示，false 时不渲染', async () => {
    const withCenter = await render(
      <AppBar
        title="项目"
        center={<Text testID="center">在线</Text>}
        loading
        testID="tab-app-bar"
      />,
    );
    expect(within(withCenter.getByTestId('tab-app-bar')).getByTestId('app-bar-loading')).toBeTruthy();

    const withoutCenter = await render(
      <AppBar title="项目" loading right={<Text testID="right">＋</Text>} />,
    );
    const overlay = withoutCenter.getByTestId('app-bar-loading-center');
    const spinner = within(overlay).getByTestId('app-bar-loading');
    expect(spinner.props.accessibilityRole).toBe('progressbar');
    expect(
      within(withoutCenter.getByTestId('app-bar-right')).queryByTestId('app-bar-loading'),
    ).toBeNull();
    expect(overlay.props.pointerEvents).toBe('none');
    expect(StyleSheet.flatten(overlay.props.style)).toMatchObject({
      position: 'absolute',
      alignItems: 'center',
      justifyContent: 'center',
    });
    expect(withoutCenter.getByTestId('right')).toBeTruthy();

    const loadingOnly = await render(<AppBar title="项目" loading />);
    expect(loadingOnly.getByTestId('app-bar-loading-center')).toBeTruthy();
    expect(loadingOnly.queryByTestId('app-bar-right')).toBeNull();

    const idle = await render(<AppBar title="项目" />);
    expect(idle.queryByTestId('app-bar-loading')).toBeNull();
    expect(idle.queryByTestId('app-bar-right')).toBeNull();
  });
});

describe('[mobile-workspace/session-loading-in-project-row] 会话页刷新指示不遮挡标题', () => {
  it('传入 project 时在项目名行水平居中显示指示且不再覆盖标题', async () => {
    const view = await render(<AppBar title="会话" project="Demo" loading />);
    const overlay = view.getByTestId('app-bar-loading-project');
    expect(within(overlay).getByTestId('app-bar-loading')).toBeTruthy();
    expect(overlay.props.pointerEvents).toBe('none');
    expect(StyleSheet.flatten(overlay.props.style)).toMatchObject({
      position: 'absolute',
      left: 0,
      right: 0,
      alignItems: 'center',
      justifyContent: 'center',
      paddingTop: 21,
    });
    expect(view.queryByTestId('app-bar-loading-center')).toBeNull();
    expect(view.getByTestId('app-bar-project')).toHaveTextContent('Demo');

    const placeholder = await render(<AppBar title="会话" project="" loading />);
    expect(
      within(placeholder.getByTestId('app-bar-loading-project')).getByTestId('app-bar-loading'),
    ).toBeTruthy();

    const idle = await render(<AppBar title="会话" project="Demo" />);
    expect(idle.queryByTestId('app-bar-loading')).toBeNull();
  });
});

describe('[mobile-workspace/session-header-stable] AppBar 项目名紧凑布局', () => {
  it('未传 project 时保持大号单行标题且无项目行', async () => {
    const view = await render(<AppBar title="会话" />);
    expect(StyleSheet.flatten(view.getByTestId('app-bar-title').props.style).fontSize).toBe(20);
    expect(view.queryByTestId('app-bar-project')).toBeNull();
  });

  it('传入空 project 即使用紧凑标题并保留项目行占位', async () => {
    const view = await render(<AppBar title="会话" project="" />);
    expect(StyleSheet.flatten(view.getByTestId('app-bar-title').props.style).fontSize).toBe(16);
    const project = view.getByTestId('app-bar-project');
    expect(project.props.children).toBe('');
    expect(StyleSheet.flatten(project.props.style).minHeight).toBe(15);
  });

  it('传入项目名时显示在标题下方', async () => {
    const view = await render(<AppBar title="会话" project="Demo" />);
    expect(StyleSheet.flatten(view.getByTestId('app-bar-title').props.style).fontSize).toBe(16);
    expect(view.getByTestId('app-bar-project')).toHaveTextContent('Demo');
  });
});
