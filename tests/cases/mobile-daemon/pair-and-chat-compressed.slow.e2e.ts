import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest';
import {
  ensureEmulator,
  installMobileApk,
  pressAndroidKey,
  runMaestroFlow,
  startMobileEnvironment,
  type MobileEnvironment,
} from '../../harness/index.js';

let serial = '';

beforeAll(async () => {
  serial = (await ensureEmulator()).serial;
  await installMobileApk(serial);
}, 600_000);

afterAll(() => undefined);

describe('[mobile-remote-access/relay-compressed-payload] 手机压缩收发', () => {
  it('压缩后的请求和大段会话事件经原生 zstd 双向传输后正常显示', async () => {
    const environment: MobileEnvironment = await startMobileEnvironment({ scenario: 'large' });
    onTestFailed(async () => {
      await environment.daemon.capture();
    });
    try {
      const message = 'abcdefghij'.repeat(90);
      await runMaestroFlow(
        'pair-and-open-chat-input.yaml',
        {
          LOGIN_CREDENTIAL: environment.loginCredential,
          MESSAGE: message,
        },
        environment.serial,
      );
      // KEYCODE_PASTE inserts the prepared text as one edit; typing 900
      // characters through Maestro exceeds its per-command timeout.
      await pressAndroidKey(environment.serial, 279);
      await runMaestroFlow('pair-send-chat-input.yaml', {}, environment.serial);
    } finally {
      await environment.close();
    }
  }, 600_000);
});
