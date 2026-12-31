import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest';
import {
  ensureEmulator,
  installMobileApk,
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

describe('[mobile-remote-access/continue-chat] 手机远程配对与继续对话', () => {
  it('登录→配对→选择电脑与会话→发送并看到流式结果', async () => {
    const environment: MobileEnvironment = await startMobileEnvironment({ scenario: 'slow' });
    onTestFailed(async () => {
      await environment.daemon.capture();
    });
    try {
      expect(environment.loginCredential).toContain('agentgo://login?');
      await runMaestroFlow(
        'pair-and-chat.yaml',
        { LOGIN_CREDENTIAL: environment.loginCredential },
        environment.serial,
      );
    } finally {
      await environment.close();
    }
  }, 600_000);
});
