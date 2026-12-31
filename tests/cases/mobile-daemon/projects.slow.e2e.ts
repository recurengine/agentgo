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

describe('[mobile-workspace/project-session] 移动项目页', () => {
  it('底部导航到项目并创建 worktree 会话', async () => {
    const environment: MobileEnvironment = await startMobileEnvironment({
      scenario: 'slow',
      workspace: true,
    });
    onTestFailed(async () => {
      await environment.daemon.capture();
    });
    try {
      expect(environment.projectId).not.toBeNull();
      await runMaestroFlow(
        'projects-worktree.yaml',
        {
          LOGIN_CREDENTIAL: environment.loginCredential,
          PROJECT_ID: environment.projectId ?? '',
        },
        environment.serial,
      );
    } finally {
      await environment.close();
    }
  }, 600_000);
});
