import { execFile, spawn } from 'node:child_process';
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { homedir, hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildMobileLoginCredential } from '@agentgo/core/mobile-login';
import { LoginProvider, LoginStatus } from '@agentgo/proto/server';
import { login, startServer, type ServerProcess } from './server.js';
import { startDaemon, type DaemonProcess } from './daemon.js';
import { repoRoot, runCommand } from './process.js';
import { promisify } from 'node:util';
import { waitFor } from './wait.js';

export const mobileRoot = join(repoRoot, 'apps', 'mobile');
export const mobileApk = join(
  mobileRoot,
  'android',
  'app',
  'build',
  'outputs',
  'apk',
  'release',
  'app-release.apk',
);
export const maestroFlowDir = join(repoRoot, 'tests', 'fixtures', 'maestro');
const execFileAsync = promisify(execFile);

function androidSdk(): string {
  if (process.env.ANDROID_HOME !== undefined) return process.env.ANDROID_HOME;
  if (process.env.ANDROID_SDK_ROOT !== undefined) return process.env.ANDROID_SDK_ROOT;
  return join(homedir(), 'Library', 'Android', 'sdk');
}

function adbPath(): string {
  const configured = process.env.AGENTGO_ADB;
  return configured ?? join(androidSdk(), 'platform-tools', 'adb');
}

function emulatorPath(): string {
  return join(androidSdk(), 'emulator', 'emulator');
}

export async function androidDevice(): Promise<string | null> {
  const result = await runCommand(adbPath(), ['devices'], { timeout: 10_000 }).catch(
    () => null,
  );
  if (result === null || result.code !== 0) return null;
  const serials = result.stdout
    .split('\n')
    .slice(1)
    .map((line) => line.trim().split(/\s+/))
    .filter((parts) => parts[1] === 'device')
    .map((parts) => parts[0])
    .filter((serial): serial is string => serial !== undefined);
  const preferred = process.env.AGENTGO_ANDROID_SERIAL;
  if (preferred !== undefined && serials.includes(preferred)) return preferred;
  // A wireless physical device and a local emulator can both be online. The
  // mobile E2E needs `pm clear`, which some OEM user builds reject, so prefer
  // the emulator unless a serial is explicitly selected.
  return serials.find((serial) => serial.startsWith('emulator-')) ?? serials[0] ?? null;
}

async function waitBooted(serial: string): Promise<boolean> {
  const booted = await runCommand(
    adbPath(),
    ['-s', serial, 'shell', 'getprop', 'sys.boot_completed'],
    { timeout: 5_000 },
  ).catch(() => null);
  return booted?.stdout.trim() === '1';
}

export async function ensureEmulator(): Promise<{ serial: string; started: boolean }> {
  const existing = await androidDevice();
  if (existing !== null) {
    const serial = await waitFor(async () => ((await waitBooted(existing)) ? existing : null), {
      timeout: 240_000,
      interval: 1_000,
      description: 'android emulator boot',
    });
    return { serial, started: false };
  }
  const avd = process.env.AGENTGO_ANDROID_AVD ?? 'Pixel_10_Pro';
  const emulator = emulatorPath();
  const child = spawn(
    emulator,
    [
      '-avd',
      avd,
      '-no-window',
      '-no-audio',
      '-no-boot-anim',
      '-no-snapshot',
      '-gpu',
      'swiftshader_indirect',
    ],
    { detached: true, stdio: 'ignore' },
  );
  child.unref();
  const serial = await waitFor(
    async () => {
      const device = await androidDevice();
      if (device === null) return null;
      return (await waitBooted(device)) ? device : null;
    },
    { timeout: 240_000, interval: 1_000, description: 'android emulator boot' },
  );
  return { serial, started: true };
}

export async function installMobileApk(serial: string): Promise<void> {
  try {
    await access(mobileApk);
  } catch {
    throw new Error(
      `mobile APK missing; run \`pnpm --filter @agentgo/mobile prebuild\` and \`pnpm --filter @agentgo/mobile build:android\`: ${mobileApk}`,
    );
  }
  const installed = await runCommand(
    adbPath(),
    ['-s', serial, 'install', '-r', mobileApk],
    { timeout: 120_000 },
  );
  if (installed.code !== 0) {
    throw new Error(`adb install failed: ${installed.stderr || installed.stdout}`);
  }
  await runCommand(
    adbPath(),
    ['-s', serial, 'shell', 'am', 'force-stop', 'com.recurrengine.agentgo'],
    { timeout: 10_000 },
  );
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

async function mobileUiHierarchy(serial: string): Promise<string> {
  await runCommand(
    adbPath(),
    ['-s', serial, 'shell', 'uiautomator', 'dump', '/sdcard/agentgo-ui.xml'],
    { timeout: 15_000 },
  ).catch(() => undefined);
  const result = await runCommand(
    adbPath(),
    ['-s', serial, 'shell', 'cat', '/sdcard/agentgo-ui.xml'],
    { timeout: 10_000 },
  ).catch(() => null);
  return result !== null && result.code === 0 ? result.stdout : '';
}

async function inputMethodShown(serial: string): Promise<boolean> {
  const result = await runCommand(
    adbPath(),
    ['-s', serial, 'shell', 'dumpsys', 'input_method'],
    { timeout: 10_000 },
  ).catch(() => null);
  return result !== null && result.code === 0 && result.stdout.includes('mInputShown=true');
}

async function runMaestroCommand(
  flow: string,
  env: Record<string, string>,
  device?: string,
): Promise<void> {
  const args = [
    'test',
    ...(device === undefined ? [] : ['--device', device]),
    join(maestroFlowDir, flow),
  ];
  for (const [key, value] of Object.entries(env)) {
    args.push('-e', `${key}=${value}`);
  }
  const result = await runCommand(process.env.AGENTGO_MAESTRO ?? 'maestro', args, {
    timeout: 600_000,
    env: { ...process.env, MAESTRO_CLI_NO_ANALYTICS: '1' },
  });
  if (result.code !== 0) {
    throw new Error(`maestro flow failed: ${result.stderr || result.stdout}`);
  }
}

function xmlUnescape(value: string): string {
  return value
    .replaceAll('&amp;', '&')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'");
}

function credentialFieldText(hierarchy: string): string | null {
  const node = /<node[^>]*resource-id="login-credential"[^>]*>/.exec(hierarchy)?.[0];
  if (node === undefined) return null;
  const match = /text="([^"]*)"/.exec(node);
  return match === null || match[1] === undefined ? null : xmlUnescape(match[1]);
}

async function typeCredential(serial: string, credential: string): Promise<void> {
  // The login field is a controlled React Native TextInput; injecting the whole
  // URL in one adb burst drops characters because JS state updates lag behind
  // the key events. Type small chunks with a short settle time instead.
  await runCommand(
    adbPath(),
    ['-s', serial, 'shell', 'input', 'keyevent', 'KEYCODE_MOVE_END'],
    { timeout: 10_000 },
  );
  const chunkSize = 3;
  for (let index = 0; index < credential.length; index += chunkSize) {
    const chunk = credential.slice(index, index + chunkSize);
    await runCommand(
      adbPath(),
      ['-s', serial, 'shell', `input text ${shellQuote(chunk)}`],
      { timeout: 30_000 },
    );
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  const hierarchy = await mobileUiHierarchy(serial);
  const actual = credentialFieldText(hierarchy);
  if (actual !== credential) {
    throw new Error(
      `credential injection mismatch (${actual?.length ?? 0}/${credential.length} chars): ${JSON.stringify(
        actual?.slice(0, 80) ?? null,
      )}`,
    );
  }
}

function copyToHostClipboard(text: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn('pbcopy');
    child.on('error', reject);
    child.on('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`pbcopy exited with ${String(code)}`));
    });
    child.stdin.end(text);
  });
}

async function pasteCredential(serial: string, credential: string): Promise<boolean> {
  if (process.platform !== 'darwin') return false;
  try {
    // The emulator mirrors the host clipboard only when its window gains focus,
    // so move focus away, copy, then bring the emulator to the front.
    await runCommand('osascript', ['-e', 'tell application "Finder" to activate'], {
      timeout: 10_000,
    });
    await copyToHostClipboard(credential);
    await runCommand(
      'osascript',
      [
        '-e',
        'tell application "System Events" to set frontmost of first process whose name contains "qemu" to true',
      ],
      { timeout: 10_000 },
    );
    await new Promise((resolve) => setTimeout(resolve, 700));
    const hierarchy = await mobileUiHierarchy(serial);
    const match = /resource-id="login-credential-paste"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(
      hierarchy,
    );
    if (match === null) return false;
    const [, left, top, right, bottom] = match;
    const x = Math.floor((Number(left) + Number(right)) / 2);
    const y = Math.floor((Number(top) + Number(bottom)) / 2);
    await runCommand(
      adbPath(),
      ['-s', serial, 'shell', 'input', 'tap', String(x), String(y)],
      { timeout: 10_000 },
    );
    await new Promise((resolve) => setTimeout(resolve, 700));
    const after = await mobileUiHierarchy(serial);
    return credentialFieldText(after) === credential;
  } catch {
    return false;
  }
}

/**
 * Launch the app through Maestro (which reliably waits for the login screen),
 * then fill the credential field.
 *
 * Preferred path: copy the credential to the host clipboard and use the app's
 * paste button (the emulator mirrors the host clipboard when focused). If that
 * is unavailable, fall back to typing through adb in small chunks, because the
 * controlled React Native TextInput drops characters from fast input bursts.
 */
async function prepareMobileLogin(serial: string, credential: string): Promise<void> {
  await runMaestroCommand('login-launch.yaml', {}, serial);
  if (await pasteCredential(serial, credential)) return;
  await runMaestroCommand('login-launch.yaml', {}, serial);
  await waitFor(
    async () => {
      const hierarchy = await mobileUiHierarchy(serial);
      const match = /resource-id="login-credential"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(
        hierarchy,
      );
      if (match === null) return null;
      const [, left, top, right, bottom] = match;
      const x = Math.floor((Number(left) + Number(right)) / 2);
      const y = Math.floor((Number(top) + Number(bottom)) / 2);
      await runCommand(
        adbPath(),
        ['-s', serial, 'shell', 'input', 'tap', String(x), String(y)],
        { timeout: 10_000 },
      );
      return (await inputMethodShown(serial)) ? true : null;
    },
    { timeout: 30_000, interval: 1_000, description: 'mobile credential focus' },
  );
  await new Promise((resolve) => setTimeout(resolve, 500));
  await typeCredential(serial, credential);
  await runCommand(adbPath(), ['-s', serial, 'shell', 'input', 'keyevent', '4'], {
    timeout: 10_000,
  });
}

export async function pressAndroidKey(serial: string, keyCode: number): Promise<void> {
  const result = await runCommand(
    adbPath(),
    ['-s', serial, 'shell', 'input', 'keyevent', String(keyCode)],
    { timeout: 10_000 },
  );
  if (result.code !== 0) {
    throw new Error(`adb keyevent failed: ${result.stderr || result.stdout}`);
  }
}

export async function runMaestroFlow(
  flow: string,
  env: Record<string, string>,
  device?: string,
): Promise<void> {
  if (env.LOGIN_CREDENTIAL === undefined) {
    await runMaestroCommand(flow, env, device);
    return;
  }
  const serial = device ?? (await ensureEmulator()).serial;
  await prepareMobileLogin(serial, env.LOGIN_CREDENTIAL);
  const flowEnv = { ...env };
  delete flowEnv.LOGIN_CREDENTIAL;
  await runMaestroCommand(flow, flowEnv, serial);
}

export interface MobileEnvironment {
  server: ServerProcess;
  daemon: DaemonProcess;
  serial: string;
  email: string;
  userToken: string;
  computerId: string;
  computerName: string;
  sessionId: string;
  loginCredential: string;
  emulatorUrl: string;
  projectId: string | null;
  projectName: string | null;
  close(): Promise<void>;
}

export interface StartMobileEnvironmentOptions {
  scenario?: string;
  emulatorStarted?: boolean;
  workspace?: boolean;
}

export async function startMobileEnvironment(
  options: StartMobileEnvironmentOptions = {},
): Promise<MobileEnvironment> {
  const emulator = await ensureEmulator();
  const server = await startServer({ lan: true });
  const email = `mobile-${Date.now()}@example.com`;
  const { token } = await login(server, email);
  const daemon = await startDaemon({ scenario: options.scenario ?? 'slow' });
  server.github.useEmail(email);
  await daemon.client.cloud.setServerConfig(server.baseUrl);
  const loginStart = await daemon.client.cloud.startLogin({ provider: LoginProvider.GITHUB });
  const loginPoll = await daemon.client.cloud.pollLogin({
    loginSessionId: loginStart.loginSessionId,
  });
  if (loginPoll.status !== LoginStatus.AUTHORIZED || loginPoll.user === undefined) {
    throw new Error(`daemon cloud login did not complete (status ${loginPoll.status})`);
  }
  const extraPaths: string[] = [];
  try {
    let projectId: string | null = null;
    let projectName: string | null = null;
    if (options.workspace === true) {
      const projectDir = await mkdtemp(join(tmpdir(), 'agentgo-mobile-project-'));
      extraPaths.push(projectDir);
      await execFileAsync('git', ['init', '-b', 'main'], { cwd: projectDir });
      await execFileAsync('git', ['config', 'user.email', 'e2e@example.com'], { cwd: projectDir });
      await execFileAsync('git', ['config', 'user.name', 'E2E'], { cwd: projectDir });
      await writeFile(join(projectDir, 'README.md'), '# mobile project\n');
      await execFileAsync('git', ['add', '.'], { cwd: projectDir });
      await execFileAsync('git', ['commit', '-m', 'init'], { cwd: projectDir });
      const project = await daemon.client.addProject({ path: projectDir });
      projectId = project.project?.id ?? null;
      projectName = project.project?.name ?? null;
    }
    await daemon.client.setMobileRelay({ enabled: true });
    const info = await daemon.client.getMobileRelayInfo({});
    const clients = server.client(token);
    const credential = await clients.mobile.createLoginCredential({ computerId: info.computerId });
    const created = await daemon.client.createSession({ agentId: 'fake-agent' });
    if (created.session === undefined) throw new Error('failed to create mobile test session');
    const url = new URL(server.baseUrl);
    await runCommand(
      adbPath(),
      ['-s', emulator.serial, 'reverse', `tcp:${url.port}`, `tcp:${url.port}`],
      { timeout: 10_000 },
    );
    return {
      server,
      daemon,
      serial: emulator.serial,
      email,
      userToken: token,
      computerId: info.computerId.toString(),
      computerName: hostname(),
      sessionId: created.session.id,
      loginCredential: buildMobileLoginCredential({
        serverUrl: server.baseUrl,
        credential: credential.credential,
        pairingKey: info.pairingKey,
      }),
      emulatorUrl: server.baseUrl,
      projectId,
      projectName,
      async close() {
        await daemon.cleanup();
        await server.stop();
        await Promise.all(extraPaths.map((path) => rm(path, { recursive: true, force: true })));
      },
    };
  } catch (error) {
    await daemon.cleanup();
    await server.stop();
    await Promise.all(extraPaths.map((path) => rm(path, { recursive: true, force: true })));
    throw error;
  }
}
