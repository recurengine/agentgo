import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { access, chmod, copyFile, mkdtemp, readdir, rename, rm, stat } from 'node:fs/promises';
import { constants, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';

const execFileAsync = promisify(execFile);

export interface InstallUpdateOptions {
  filePath: string;
  format: string;
  execPath: string;
  appImagePath?: string;
  pid: number;
  appBundlePath: string;
  quit(): void;
  relaunch(): void;
}

async function ensureWritable(path: string): Promise<void> {
  try {
    await access(path, constants.W_OK);
  } catch {
    throw new Error(`cannot write to ${path}; move the app to a writable location and retry`);
  }
}

function waitForExitScript(): string {
  return [
    '#!/bin/sh',
    'pid="$1"; dest="$2"; backup="$3"; source="$4"',
    'while kill -0 "$pid" 2>/dev/null; do sleep 0.2; done',
    'rm -rf "$backup"',
    'if [ -e "$dest" ]; then mv "$dest" "$backup" || exit 1; fi',
    'if mv "$source" "$dest"; then',
    '  rm -rf "$backup"',
    '  if [ -n "$5" ]; then chmod +x "$dest" 2>/dev/null || true; fi',
    '  if [ -n "$6" ]; then open "$dest"; else nohup "$dest" >/dev/null 2>&1 & fi',
    '  exit 0',
    'fi',
    'if [ -e "$backup" ]; then mv "$backup" "$dest"; fi',
    'exit 1',
  ].join('\n');
}

async function launchAfterQuit(
  options: InstallUpdateOptions,
  sourcePath: string,
  destination: string,
  backup: string,
  openWithMac: boolean,
  markExecutable: boolean,
): Promise<void> {
  const scriptDir = await mkdtemp(join(tmpdir(), 'agentgo-updater-'));
  const scriptPath = join(scriptDir, 'replace-app.sh');
  const { writeFile } = await import('node:fs/promises');
  await writeFile(scriptPath, waitForExitScript(), { mode: 0o700 });
  const child = spawn(
    '/bin/sh',
    [scriptPath, String(options.pid), destination, backup, sourcePath, markExecutable ? 'exec' : '', openWithMac ? 'open' : ''],
    { detached: true, stdio: 'ignore' },
  );
  child.unref();
  options.quit();
}

async function installMac(options: InstallUpdateOptions): Promise<void> {
  const bundle = options.appBundlePath;
  if (bundle === '' || !existsSync(bundle)) throw new Error('macOS application bundle was not found');
  const parent = dirname(bundle);
  await ensureWritable(parent);
  const staging = await mkdtemp(join(parent, '.agentgo-update-'));
  try {
    await execFileAsync('/usr/bin/ditto', ['-x', '-k', options.filePath, staging]);
    const entries = await readdir(staging);
    const appName = entries.find((name) => name.endsWith('.app'));
    if (appName === undefined) throw new Error('update archive does not contain an application');
    const extracted = join(staging, appName);
    await execFileAsync('/usr/bin/codesign', ['--verify', '--deep', '--strict', extracted]);
    const bundledId = await execFileAsync('/usr/bin/defaults', ['read', join(extracted, 'Contents', 'Info'), 'CFBundleIdentifier']);
    const currentId = await execFileAsync('/usr/bin/defaults', ['read', join(bundle, 'Contents', 'Info'), 'CFBundleIdentifier']);
    if (bundledId.stdout.trim() !== currentId.stdout.trim()) {
      throw new Error('update bundle identifier does not match the installed app');
    }
    const stagedApp = join(parent, `.agentgo-update-${options.pid}.app`);
    await rm(stagedApp, { recursive: true, force: true });
    await rename(extracted, stagedApp);
    await launchAfterQuit(
      options,
      stagedApp,
      bundle,
      join(parent, `.agentgo-backup-${options.pid}.app`),
      true,
      false,
    );
  } catch (error) {
    await rm(staging, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}

async function installWindows(options: InstallUpdateOptions): Promise<void> {
  const child = spawn(options.filePath, ['/S', '--updated'], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  child.unref();
  options.quit();
}

async function installLinuxAppImage(options: InstallUpdateOptions): Promise<void> {
  const destination = options.appImagePath ?? options.execPath;
  if (destination === '' || !existsSync(destination)) throw new Error('AppImage path was not found');
  const parent = dirname(destination);
  await ensureWritable(parent);
  const staged = join(parent, `.agentgo-update-${options.pid}.AppImage`);
  await copyFile(options.filePath, staged);
  await chmod(staged, 0o755);
  await launchAfterQuit(
    options,
    staged,
    destination,
    join(parent, `.agentgo-backup-${options.pid}.AppImage`),
    false,
    true,
  );
}

async function installLinuxDeb(options: InstallUpdateOptions): Promise<void> {
  try {
    await stat(options.filePath);
    await execFileAsync('pkexec', ['dpkg', '-i', options.filePath]);
  } catch (error) {
    throw new Error(`operating system package installation failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  options.relaunch();
  options.quit();
}

export async function installDesktopUpdate(options: InstallUpdateOptions): Promise<void> {
  switch (options.format) {
    case 'zip':
      return installMac(options);
    case 'exe':
      return installWindows(options);
    case 'appimage':
      return installLinuxAppImage(options);
    case 'deb':
      return installLinuxDeb(options);
    default:
      throw new Error(`unsupported update format: ${options.format}`);
  }
}
