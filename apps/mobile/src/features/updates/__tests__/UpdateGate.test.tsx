import { fireEvent, render } from '@testing-library/react-native';
import { applyForcedCheckResult, initialUpdateState, type UpdateTarget } from '@agentgo/client/updates';
import { UpdateGate } from '../UpdateGate';
import { UpdateContext, type UpdateContextValue } from '../update-context';

const target: UpdateTarget = {
  version: '0.2.0',
  tag: 'v0.2.0',
  arch: 'arm64',
  format: 'apk',
  fileName: 'agentgo.apk',
  sizeBytes: 100,
  sha256: 'a'.repeat(64),
  downloadUrl: 'https://downloads.example.com/agentgo.apk',
  installUrl: 'https://apps.apple.com/app/id1',
};

function value(overrides: Partial<UpdateContextValue> = {}): UpdateContextValue {
  return {
    state: initialUpdateState('0.1.0'),
    supported: true,
    canQuit: true,
    checkNow: jest.fn(async () => {}),
    startUpdate: jest.fn(async () => {}),
    quit: jest.fn(),
    ...overrides,
  };
}

describe('[app-updates/forced-gate] 强制升级门禁', () => {
  it('必须升级时只提供升级和退出，没有取消入口', async () => {
    const context = value({
      state: applyForcedCheckResult(initialUpdateState('0.1.0'), {
        required: true,
        latest: target,
      }),
    });
    const view = await render(
      <UpdateContext.Provider value={context}>
        <UpdateGate />
      </UpdateContext.Provider>,
    );
    expect(view.getByTestId('update-required-modal')).toBeTruthy();
    expect(view.queryByText('稍后')).toBeNull();
    fireEvent.press(view.getByTestId('update-required-action'));
    expect(context.startUpdate).toHaveBeenCalledTimes(1);
    fireEvent.press(view.getByTestId('update-required-quit'));
    expect(context.quit).toHaveBeenCalledTimes(1);
  });

  it('后台检查进行中不显示启动遮罩或门禁', async () => {
    const context = value({
      state: { ...initialUpdateState('0.1.0'), status: 'checking' },
    });
    const view = await render(
      <UpdateContext.Provider value={context}>
        <UpdateGate />
      </UpdateContext.Provider>,
    );
    expect(view.queryByTestId('update-startup-checking')).toBeNull();
    expect(view.queryByTestId('update-required-modal')).toBeNull();
  });

  it('启动检查失败放行后不显示门禁', async () => {
    const context = value({
      state: { ...initialUpdateState('0.1.0'), status: 'error', error: 'offline' },
    });
    const view = await render(
      <UpdateContext.Provider value={context}>
        <UpdateGate />
      </UpdateContext.Provider>,
    );
    expect(view.queryByTestId('update-required-modal')).toBeNull();
  });
});
