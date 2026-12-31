import { fireEvent, render } from '@testing-library/react-native';
import { applyUpdateCheckResult, initialUpdateState, type UpdateTarget } from '@agentgo/client/updates';
import { UpdateSettingsSection } from '../UpdateSettingsSection';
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
  installUrl: '',
};

describe('[app-updates/manual-check] 手动检查入口', () => {
  it('发现新版本时展示最新版本与升级按钮', async () => {
    const context: UpdateContextValue = {
      state: applyUpdateCheckResult(initialUpdateState('0.1.0'), {
        updateAvailable: true,
        latest: target,
      }),
      supported: true,
      canQuit: true,
      checkNow: jest.fn(async () => {}),
      startUpdate: jest.fn(async () => {}),
      quit: jest.fn(),
    };
    const view = await render(
      <UpdateContext.Provider value={context}>
        <UpdateSettingsSection />
      </UpdateContext.Provider>,
    );
    expect(view.getByTestId('update-latest-version')).toBeTruthy();
    expect(context.checkNow).toHaveBeenCalledTimes(1);
    fireEvent.press(view.getByTestId('update-check-button'));
    expect(context.checkNow).toHaveBeenCalledTimes(2);
    fireEvent.press(view.getByTestId('update-upgrade-button'));
    expect(context.startUpdate).toHaveBeenCalledTimes(1);
  });
});
