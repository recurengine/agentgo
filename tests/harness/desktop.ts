import { execFile } from 'node:child_process';
import { access, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright';
import { repoRoot } from './process.js';
import { cliPath, seedPath, startDaemon, type DaemonProcess } from './daemon.js';
import { createTempHome } from './temp-home.js';
import type { TempHome } from './temp-home.js';

const execFileAsync = promisify(execFile);

export const desktopRoot = join(repoRoot, 'apps', 'desktop');
export const desktopMain = join(desktopRoot, 'out', 'main', 'index.js');
export const desktopRenderer = join(desktopRoot, 'out', 'renderer', 'index.html');

export interface LaunchDesktopOptions {
  home: string;
  env?: NodeJS.ProcessEnv;
}

export interface LaunchedDesktop {
  app: ElectronApplication;
  page: Page;
}

export interface DesktopProcess {
  daemon: DaemonProcess;
  app: ElectronApplication;
  page: Page;
  home: string;
  projectPath: string | null;
  capture(): Promise<void>;
  close(): Promise<void>;
}

async function assertBuilt(): Promise<void> {
  try {
    await access(desktopMain);
    await access(desktopRenderer);
    await access(cliPath);
    await access(join(seedPath, 'main.js'));
  } catch {
    throw new Error('desktop build artifacts missing; run `pnpm build` before tests');
  }
}

export async function launchDesktop(options: LaunchDesktopOptions): Promise<LaunchedDesktop> {
  const app = await electron.launch({
    args: [desktopRoot],
    env: {
      ...process.env,
      AGENTGO_E2E: '1',
      AGENTGO_CLI_PATH: cliPath,
      ...options.env,
      AGENTGO_HOME: options.home,
    },
    timeout: 30_000,
  });
  const page = await app.firstWindow();
  await page.waitForSelector('[data-testid="app"], [data-testid="daemon-error"]', {
    timeout: 30_000,
  });
  return { app, page };
}

export interface StartDesktopOptions {
  scenario?: string;
  env?: Record<string, string>;
  seedProject?: boolean;
}

async function seedProject(daemon: DaemonProcess): Promise<string> {
  const path = join(daemon.home, 'e2e-project');
  await mkdir(path, { recursive: true });
  await execFileAsync('git', ['init', '-b', 'main'], { cwd: path });
  await execFileAsync('git', ['config', 'user.email', 'e2e@example.com'], { cwd: path });
  await execFileAsync('git', ['config', 'user.name', 'E2E'], { cwd: path });
  await writeFile(join(path, 'README.md'), '# e2e project\n');
  await execFileAsync('git', ['add', '.'], { cwd: path });
  await execFileAsync('git', ['commit', '-m', 'init'], { cwd: path });
  await daemon.client.addProject({ path });
  return path;
}

export async function startDesktop(options: StartDesktopOptions = {}): Promise<DesktopProcess> {
  await assertBuilt();
  const daemon = await startDaemon({
    scenario: options.scenario ?? 'happy',
    env: options.env ?? {},
  });
  let launched: LaunchedDesktop;
  let projectPath: string | null = null;
  try {
    if (options.seedProject !== false) {
      projectPath = await seedProject(daemon);
    }
    launched = await launchDesktop({ home: daemon.home, env: daemon.env });
  } catch (error) {
    await daemon.cleanup();
    throw error;
  }
  let closed = false;
  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    await launched.app.close().catch(() => undefined);
    await daemon.cleanup();
  };
  return {
    daemon,
    app: launched.app,
    page: launched.page,
    home: daemon.home,
    projectPath,
    async capture() {
      const directory = join(repoRoot, 'test-results', 'desktop-daemon', `${Date.now()}`);
      await mkdir(directory, { recursive: true }).catch(() => undefined);
      await launched.page
        .screenshot({ path: join(directory, 'screenshot.png'), fullPage: true })
        .catch(() => undefined);
    },
    close,
  };
}

export async function startProjectSession(page: Page): Promise<void> {
  await page.getByTestId('new-session').click();
  await page.getByTestId('project-session-dialog').waitFor();
  await page.getByTestId('project-sync-worktree').uncheck();
  await page.getByTestId('create-project-session').click();
  await page.locator('[data-testid^="session-"]').first().waitFor();
  await page.getByTestId('chat-input').waitFor();
}

export async function startDesktopWithoutDaemon(): Promise<{
  home: TempHome;
  launched: LaunchedDesktop;
  close(): Promise<void>;
}> {
  await assertBuilt();
  const home = await createTempHome();
  const launched = await launchDesktop({
    home: home.home,
    env: {
      ...process.env,
      AGENTGO_HOME: home.home,
      AGENTGO_CLI_PATH: join(home.home, 'missing-cli.js'),
    },
  });
  return {
    home,
    launched,
    async close() {
      await launched.app.close().catch(() => undefined);
      await home.cleanup();
    },
  };
}
