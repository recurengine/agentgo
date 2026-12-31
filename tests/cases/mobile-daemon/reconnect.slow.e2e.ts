import { beforeAll, describe, expect, it, onTestFailed } from 'vitest';
import {
  ensureEmulator,
  installMobileApk,
  runMaestroFlow,
  startMobileEnvironment,
  type MobileEnvironment,
} from '../../harness/index.js';

beforeAll(async () => {
  const emulator = await ensureEmulator();
  await installMobileApk(emulator.serial);
}, 600_000);

describe('[mobile-remote-access/reconnect] 手机断线重连与游标补齐', () => {
  it('turn 运行中关闭并重启应用后显示最终结果', async () => {
    const environment: MobileEnvironment = await startMobileEnvironment({
      scenario: 'mobile-slow',
    });
    onTestFailed(async () => {
      await environment.daemon.capture();
    });
    try {
      expect(environment.sessionId).toBeTruthy();
      await runMaestroFlow(
        'reconnect.yaml',
        { LOGIN_CREDENTIAL: environment.loginCredential },
        environment.serial,
      );
    } finally {
      await environment.close();
    }
  }, 600_000);
});
