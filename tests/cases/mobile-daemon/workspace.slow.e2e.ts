import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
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

describe('[mobile-workspace/lazy-transfer] 工作区按需传输', () => {
  it('摘要计数、变更/文件列表与内容按需加载', async () => {
    const environment: MobileEnvironment = await startMobileEnvironment({
      scenario: 'slow',
      workspace: true,
    });
    onTestFailed(async () => {
      await environment.daemon.capture();
    });
    try {
      expect(environment.projectId).not.toBeNull();
      const created = await environment.daemon.client.createProjectSession({
        projectId: environment.projectId ?? '',
        baseBranch: 'main',
        newBranch: 'mobile/workspace-e2e',
        worktreeName: 'mobile-workspace-e2e',
        agentId: 'fake-agent',
      });
      const session = created.session;
      expect(session?.id).toBeTruthy();
      const workspace = session?.projectPath ?? '';
      expect(workspace.length).toBeGreaterThan(0);

      await writeFile(join(workspace, 'README.md'), '# mobile project\nchanged from e2e\n');
      await writeFile(join(workspace, 'new.txt'), 'hello from mobile\n');

      await runMaestroFlow(
        'workspace.yaml',
        {
          LOGIN_CREDENTIAL: environment.loginCredential,
          SESSION_ID: session?.id ?? '',
        },
        environment.serial,
      );
    } finally {
      await environment.close();
    }
  }, 900_000);
});
