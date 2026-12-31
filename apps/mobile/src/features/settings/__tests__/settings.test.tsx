import { Platform } from 'react-native';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import appConfig from '../../../../app.json';
import { renderWithRelay } from '../../../testing/render.js';
import type { ServerAuth } from '@agentgo/client/server';
import type { MobileRelayClient } from '../../../platform/relay';
import { revokeMobileSession } from '../../../platform/auth';
import { SettingsScreen } from '../SettingsScreen';

const noop = (): void => undefined;

const relayOptions = {
  serverUrl: 'http://127.0.0.1:1',
  computerId: 'computer-1',
  getAccessToken: async () => 'token',
  deviceId: 'device-1',
  pairingKey: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
};

function storageRelay(
  initial: { usage: number; session: number },
  options: { failUpdate?: boolean } = {},
): {
  relay: MobileRelayClient;
  calls: Array<{ method: string; params: Record<string, unknown> | undefined }>;
} {
  let usage = initial.usage;
  let session = initial.session;
  const calls: Array<{
    method: string;
    params: Record<string, unknown> | undefined;
  }> = [];
  const settings = (): { usageRetentionMonths: number; sessionRetentionMonths: number } => ({
    usageRetentionMonths: usage,
    sessionRetentionMonths: session,
  });
  const relay = {
    connect: jest.fn(async () => undefined),
    request: jest.fn(async (method: string, params?: Record<string, unknown>) => {
      calls.push({ method, params });
      if (method === 'get_storage_settings') {
        return { settings: settings() };
      }
      if (method === 'update_storage_settings') {
        if (options.failUpdate === true) throw new Error('write failed');
        if (typeof params?.usageRetentionMonths === 'number') {
          usage = params.usageRetentionMonths;
        }
        if (typeof params?.sessionRetentionMonths === 'number') {
          session = params.sessionRetentionMonths;
        }
        return { settings: settings() };
      }
      return {};
    }),
    close: jest.fn(),
  } as unknown as MobileRelayClient;
  return { relay, calls };
}

describe('[mobile-remote-access/logout-revokes] 登出撤销', () => {
  it('先尽力撤销服务端会话，再清除本机令牌', async () => {
    const order: string[] = [];
    const auth = {
      logout: async () => {
        order.push('revoke');
      },
    } as unknown as Pick<ServerAuth, 'logout'>;
    await revokeMobileSession(auth, async () => {
      order.push('clear');
    });
    expect(order).toEqual(['revoke', 'clear']);
  });

  it('撤销失败也继续清除本机令牌', async () => {
    const order: string[] = [];
    const auth = {
      logout: async () => {
        throw new Error('server down');
      },
    } as unknown as Pick<ServerAuth, 'logout'>;
    await revokeMobileSession(auth, async () => {
      order.push('clear');
    });
    expect(order).toEqual(['clear']);
  });
});

describe('[mobile-remote-access/logout] SettingsScreen', () => {
  it('点击退出登录先二次确认，确认后才退出', async () => {
    const onLogout = jest.fn();
    const view = await renderWithRelay(
      <SettingsScreen
        section="user"
        email="me@example.com"
        onLogout={onLogout}
      />,
    );
    expect(view.getByTestId('settings-email')).toHaveTextContent('me@example.com');
    expect(view.queryByTestId('logout-confirm')).toBeNull();

    await fireEvent.press(view.getByTestId('logout'));

    expect(onLogout).not.toHaveBeenCalled();
    expect(view.getByTestId('logout-confirm')).toBeTruthy();

    await fireEvent.press(view.getByTestId('logout-confirm'));
    expect(onLogout).toHaveBeenCalledTimes(1);
    expect(view.queryByTestId('logout-confirm')).toBeNull();
  });
});

describe('[mobile-remote-access/logout-cancel] SettingsScreen', () => {
  it('取消二次确认保持登录状态', async () => {
    const onLogout = jest.fn();
    const view = await renderWithRelay(
      <SettingsScreen
        section="user"
        email="me@example.com"
        onLogout={onLogout}
      />,
    );

    await fireEvent.press(view.getByTestId('logout'));
    await fireEvent.press(view.getByTestId('logout-cancel'));

    expect(onLogout).not.toHaveBeenCalled();
    expect(view.queryByTestId('logout-confirm')).toBeNull();
    expect(view.getByTestId('settings-email')).toHaveTextContent('me@example.com');

    await fireEvent.press(view.getByTestId('logout'));
    await fireEvent.press(view.getByTestId('logout-dialog-backdrop'));

    expect(onLogout).not.toHaveBeenCalled();
    expect(view.queryByTestId('logout-confirm')).toBeNull();
  });
});

describe('[mobile-workspace/settings-groups] 设置分组内容互斥', () => {
  it('只渲染当前分组内容', async () => {
    const general = await renderWithRelay(
      <SettingsScreen
        section="general"
        email="me@example.com"
        onLogout={noop}
      />,
    );
    expect(general.getByTestId('settings-group-general')).toBeTruthy();
    expect(general.getByTestId('theme-system')).toBeTruthy();
    expect(general.getByText('简体中文')).toBeTruthy();
    expect(general.queryByTestId('computer-computer-1')).toBeNull();
    expect(general.queryByTestId('logout')).toBeNull();
    expect(general.queryByTestId('settings-email')).toBeNull();
    expect(general.queryByTestId('settings-group-user')).toBeNull();

    const user = await renderWithRelay(
      <SettingsScreen
        section="user"
        email="me@example.com"
        onLogout={noop}
      />,
    );
    expect(user.getByTestId('settings-group-user')).toBeTruthy();
    expect(user.getByTestId('settings-email')).toHaveTextContent('me@example.com');
    expect(user.getByTestId('logout')).toBeTruthy();
    expect(user.queryByTestId('computer-computer-1')).toBeNull();
    expect(user.queryByTestId('theme-system')).toBeNull();
    expect(user.queryByTestId('settings-group-general')).toBeNull();

    const computer = await renderWithRelay(
      <SettingsScreen
        section="computer"
        email="me@example.com"
        onLogout={noop}
        computers={[
          { id: 'computer-1', name: 'Desktop', pairingKey: 'pairing-key-1', online: true },
        ]}
        activeComputerId="computer-1"
      />,
    );
    expect(computer.getByTestId('settings-group-computer')).toBeTruthy();
    expect(computer.getByTestId('computer-computer-1')).toBeTruthy();
    expect(computer.getByTestId('computer-current-computer-1')).toHaveTextContent('当前');
    expect(computer.queryByTestId('theme-system')).toBeNull();
    expect(computer.queryByTestId('settings-email')).toBeNull();
    expect(computer.queryByTestId('settings-group-user')).toBeNull();

    const storage = await renderWithRelay(
      <SettingsScreen section="storage" email="me@example.com" onLogout={noop} />,
    );
    expect(storage.getByTestId('settings-group-storage')).toBeTruthy();
    expect(storage.getByTestId('storage-no-computer')).toBeTruthy();
    expect(storage.queryByTestId('theme-system')).toBeNull();
    expect(storage.queryByTestId('settings-email')).toBeNull();
    expect(storage.queryByTestId('settings-group-user')).toBeNull();

    const about = await renderWithRelay(
      <SettingsScreen section="about" email="me@example.com" onLogout={noop} />,
    );
    expect(about.getByTestId('settings-group-about')).toBeTruthy();
    expect(about.getByText(`v${appConfig.expo.version}`)).toBeTruthy();
    expect(about.queryByTestId('computer-computer-1')).toBeNull();
    expect(about.queryByTestId('settings-email')).toBeNull();
    expect(about.queryByTestId('theme-system')).toBeNull();
    expect(about.queryByTestId('settings-group-user')).toBeNull();
  });
});

describe('[mobile-workspace/settings-tool-blocks] 显示工具调用块偏好', () => {
  it('默认关闭并可切换', async () => {
    const onChange = jest.fn();
    const view = await renderWithRelay(
      <SettingsScreen
        section="general"
        email="me@example.com"
        onLogout={noop}
        showToolCallBlocks={false}
        onShowToolCallBlocksChange={onChange}
      />,
    );
    expect(view.getByText('显示工具调用块')).toBeTruthy();
    expect(view.getByText(/读\/搜索始终折叠为摘要/)).toBeTruthy();
    const toggle = view.getByTestId('show-tool-call-blocks-toggle');
    expect(toggle.props.accessibilityState).toEqual({ checked: false });
    await fireEvent.press(toggle);
    expect(onChange).toHaveBeenCalledWith(true);

    const enabled = await renderWithRelay(
      <SettingsScreen
        section="general"
        email="me@example.com"
        onLogout={noop}
        showToolCallBlocks
        onShowToolCallBlocksChange={onChange}
      />,
    );
    expect(
      enabled.getByTestId('show-tool-call-blocks-toggle').props.accessibilityState,
    ).toEqual({ checked: true });
  });
});

describe('[mobile-workspace/settings-computer-entry] 设置中的电脑列表', () => {
  const computers = [
    { id: 'computer-1', name: 'Desktop', pairingKey: 'pairing-key-1', online: true },
    { id: 'computer-2', name: 'Laptop', pairingKey: 'pairing-key-2', online: false },
  ];

  it('直接展示电脑列表、在线状态与当前标记，不展示分组标题与操作按钮', async () => {
    const onRefreshComputers = jest.fn();
    const view = await renderWithRelay(
      <SettingsScreen
        section="computer"
        email="me@example.com"
        onLogout={noop}
        computers={computers}
        activeComputerId="computer-1"
        onRefreshComputers={onRefreshComputers}
      />,
    );

    expect(view.getByText('Desktop')).toBeTruthy();
    expect(view.getByText('Laptop')).toBeTruthy();
    expect(view.getByText('在线')).toBeTruthy();
    expect(view.getByText('离线')).toBeTruthy();
    expect(view.getByTestId('computer-current-computer-1')).toHaveTextContent('当前');
    expect(view.queryByTestId('computer-current-computer-2')).toBeNull();
    expect(view.queryByText('配对电脑')).toBeNull();
    expect(view.queryByTestId('add-computer')).toBeNull();
    expect(view.queryByTestId('refresh-computers')).toBeNull();

    fireEvent(view.getByTestId('computers-refresh'), 'accessibilityTap');
    expect(onRefreshComputers).toHaveBeenCalledTimes(1);
  });

  it('未配对电脑时展示添加引导且不渲染电脑行', async () => {
    const view = await renderWithRelay(
      <SettingsScreen
        section="computer"
        email="me@example.com"
        onLogout={noop}
        computers={[]}
      />,
    );

    expect(view.getByText('还没有配对电脑')).toBeTruthy();
    expect(view.queryByTestId('computer-computer-1')).toBeNull();
  });

  it('刷新失败时展示错误信息', async () => {
    const view = await render(
      <SettingsScreen
        section="computer"
        email="me@example.com"
        onLogout={noop}
        computers={computers}
        computersError="刷新失败"
      />,
    );

    expect(view.getByTestId('computers-error')).toHaveTextContent('刷新失败');
  });
});

describe('[mobile-workspace/settings-computer-switch] 设置内切换电脑', () => {
  it('点击非当前电脑触发切换，点击当前电脑不重复切换', async () => {
    const onSelectComputer = jest.fn();
    const view = await renderWithRelay(
      <SettingsScreen
        section="computer"
        email="me@example.com"
        onLogout={noop}
        computers={[
          { id: 'computer-1', name: 'Desktop', pairingKey: 'pairing-key-1', online: true },
          { id: 'computer-2', name: 'Laptop', pairingKey: 'pairing-key-2', online: true },
        ]}
        activeComputerId="computer-1"
        onSelectComputer={onSelectComputer}
      />,
    );

    await fireEvent.press(view.getByTestId('computer-computer-2'));
    expect(onSelectComputer).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'computer-2' }),
    );

    await fireEvent.press(view.getByTestId('computer-computer-1'));
    expect(onSelectComputer).toHaveBeenCalledTimes(1);
  });
});

describe('[mobile-workspace/settings-about-build-info] 关于页构建信息', () => {
  const buildInfo = {
    schemaVersion: 1,
    version: '0.1.0',
    commit: '32f5491d3e4a5b6c7d8e9f0a1b2c3d4e5f607182',
    commitShort: '32f5491d3e4a',
    branch: 'dev',
    buildTime: '2026-11-30T16:45:12+08:00',
    dirty: false,
  };

  it('展示注入的 Git 版本与构建时间', async () => {
    const about = await renderWithRelay(
      <SettingsScreen
        section="about"
        email="me@example.com"
        onLogout={noop}
        buildInfo={buildInfo}
      />,
    );
    expect(about.getByTestId('settings-about-version')).toHaveTextContent('v0.1.0');
    expect(about.getByTestId('settings-about-commit')).toHaveTextContent(
      /dev @ 32f5491d3e4a/,
    );
    expect(about.getByTestId('settings-about-build-time')).toHaveTextContent(
      /2026-11-30T16:45:12\+08:00/,
    );
    expect(about.getByTestId('settings-app-icon')).toBeTruthy();
  });

  it('无注入时显示开发环境', async () => {
    const about = await renderWithRelay(
      <SettingsScreen section="about" email="me@example.com" onLogout={noop} buildInfo={null} />,
    );
    expect(about.getByTestId('settings-about-commit')).toHaveTextContent(/开发环境/);
    expect(about.getByTestId('settings-about-build-time')).toHaveTextContent(/开发环境/);
    expect(about.getByTestId('settings-about-version')).toHaveTextContent(`v${appConfig.expo.version}`);
  });
});

describe('[mobile-workspace/settings-storage] 存储分组', () => {
  it('经当前电脑中继读取并分别更新两项保留时间', async () => {
    const { relay, calls } = storageRelay({ usage: 3, session: 6 });
    const view = await renderWithRelay(
      <SettingsScreen
        section="storage"
        email="me@example.com"
        onLogout={noop}
        computers={[
          {
            id: 'computer-1',
            name: 'Desktop',
            pairingKey: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
            online: true,
          },
        ]}
        activeComputerId="computer-1"
        relayOptions={relayOptions}
        createRelay={() => relay}
      />,
    );

    await waitFor(() =>
      expect(view.getByTestId('usage-retention-value')).toHaveTextContent('3 个月'),
    );
    expect(view.getByTestId('session-retention-value')).toHaveTextContent('6 个月');
    expect(view.getByText(/当前电脑：Desktop/)).toBeTruthy();

    await fireEvent.press(view.getByTestId('usage-retention-row'));
    await fireEvent.press(view.getByTestId('usage-retention-option-12'));
    await waitFor(() =>
      expect(view.getByTestId('usage-retention-value')).toHaveTextContent('12 个月'),
    );
    expect(view.getByTestId('session-retention-value')).toHaveTextContent('6 个月');
    expect(calls).toContainEqual({
      method: 'update_storage_settings',
      params: { usageRetentionMonths: 12 },
    });

    await fireEvent.press(view.getByTestId('session-retention-row'));
    await fireEvent.press(view.getByTestId('session-retention-option-0'));
    await waitFor(() =>
      expect(view.getByTestId('session-retention-value')).toHaveTextContent('永久'),
    );
    expect(view.getByTestId('usage-retention-value')).toHaveTextContent('12 个月');
    expect(calls).toContainEqual({
      method: 'update_storage_settings',
      params: { sessionRetentionMonths: 0 },
    });
  });

  it('未配置时两项默认永久', async () => {
    const { relay } = storageRelay({ usage: 0, session: 0 });
    const view = await renderWithRelay(
      <SettingsScreen
        section="storage"
        email="me@example.com"
        onLogout={noop}
        relayOptions={relayOptions}
        createRelay={() => relay}
      />,
    );
    await waitFor(() =>
      expect(view.getByTestId('usage-retention-value')).toHaveTextContent('永久'),
    );
    expect(view.getByTestId('session-retention-value')).toHaveTextContent('永久');
  });

  it('保存失败保留旧值并提示', async () => {
    const { relay } = storageRelay({ usage: 3, session: 6 }, { failUpdate: true });
    const view = await renderWithRelay(
      <SettingsScreen
        section="storage"
        email="me@example.com"
        onLogout={noop}
        relayOptions={relayOptions}
        createRelay={() => relay}
      />,
    );
    await waitFor(() =>
      expect(view.getByTestId('usage-retention-value')).toHaveTextContent('3 个月'),
    );

    await fireEvent.press(view.getByTestId('session-retention-row'));
    await fireEvent.press(view.getByTestId('session-retention-option-12'));
    await waitFor(() =>
      expect(view.getByTestId('storage-retention-error')).toHaveTextContent(
        '保存存储设置失败，已保留原值',
      ),
    );
    expect(view.getByTestId('usage-retention-value')).toHaveTextContent('3 个月');
    expect(view.getByTestId('session-retention-value')).toHaveTextContent('6 个月');
  });
});

describe('[mobile-workspace/settings-storage-no-computer] 无活动电脑时不可用', () => {
  it('不展示可编辑行且不发起请求', async () => {
    const view = await renderWithRelay(
      <SettingsScreen section="storage" email="me@example.com" onLogout={noop} />,
    );
    expect(view.getByTestId('storage-no-computer')).toBeTruthy();
    expect(view.queryByTestId('usage-retention-row')).toBeNull();
    expect(view.queryByTestId('session-retention-row')).toBeNull();
    expect(view.queryByTestId('storage-retention-error')).toBeNull();
  });
});

describe('[mobile-workspace/preview-cache-default] 本地预览缓存上限', () => {
  it('默认 2 GB，可切换为 512 MB 并回调', async () => {
    const onChange = jest.fn();
    const view = await renderWithRelay(
      <SettingsScreen
        section="storage"
        email="me@example.com"
        onLogout={noop}
        previewCacheMaxBytes={2 * 1024 ** 3}
        onPreviewCacheMaxBytesChange={onChange}
      />,
    );
    expect(view.getByTestId('preview-cache-value')).toHaveTextContent('2 GB');
    await fireEvent.press(view.getByTestId('preview-cache-row'));
    await fireEvent.press(view.getByTestId(`preview-cache-option-${512 * 1024 ** 2}`));
    expect(onChange).toHaveBeenCalledWith(512 * 1024 ** 2);
  });

  it('未注入时显示默认 2 GB 且无需连接电脑', async () => {
    const view = await renderWithRelay(
      <SettingsScreen section="storage" email="me@example.com" onLogout={noop} />,
    );
    expect(view.getByTestId('preview-cache-value')).toHaveTextContent('2 GB');
  });
});
