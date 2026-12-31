#!/usr/bin/env node
import { execFile, spawn } from 'node:child_process';
import { closeSync, existsSync, openSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const args = process.argv.slice(2);

function has(flag) {
  return args.includes(flag);
}

function option(name, fallback) {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] !== undefined ? args[index + 1] : fallback;
}

function usage() {
  console.log(`Usage: pnpm emulator [options]

Quickly start the Android emulator used by agentgo mobile E2E.

Options:
  --avd <name>       AVD name (default: $AGENTGO_ANDROID_AVD or Pixel_10_Pro)
  --headless         Start without a window (faster, no UI)
  --app              Install the release APK and launch agentgo
  --install          Install apps/mobile/android/app/build/outputs/apk/release/app-release.apk
  --launch           Launch com.recurrengine.agentgo on the running emulator
  --apk <path>       APK path used by --install (default: release APK)
  --serial <serial>  Target an already running emulator (e.g. emulator-5554)
  --no-reuse         Start the AVD even if another adb device is connected
  --timeout <ms>     Boot wait timeout (default: 240000)
  --list             List available AVDs
  --stop             Stop the running emulator
  --help             Show this help

Examples:
  pnpm emulator
  pnpm emulator --headless
  pnpm emulator --app
  pnpm emulator --stop
`);
}

function androidSdk() {
  if (process.env.ANDROID_HOME) return process.env.ANDROID_HOME;
  if (process.env.ANDROID_SDK_ROOT) return process.env.ANDROID_SDK_ROOT;
  const candidates = [
    join(homedir(), 'Library', 'Android', 'sdk'),
    join(homedir(), 'Android', 'Sdk'),
  ];
  return candidates.find((candidate) => existsSync(candidate)) ?? candidates[0];
}

const sdk = androidSdk();
const emulator = process.env.AGENTGO_EMULATOR ?? join(sdk, 'emulator', 'emulator');
const adb = process.env.AGENTGO_ADB ?? join(sdk, 'platform-tools', 'adb');
const root = resolve(import.meta.dirname, '..');
const defaultApk = join(root, 'apps', 'mobile', 'android', 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk');

async function run(command, commandArgs, timeout = 30_000) {
  const { stdout } = await execFileAsync(command, commandArgs, {
    timeout,
    maxBuffer: 8 * 1024 * 1024,
  });
  return stdout.trim();
}

async function listAvds() {
  try {
    const output = await run(emulator, ['-list-avds'], 10_000);
    return output.split('\n').map((line) => line.trim()).filter(Boolean);
  } catch {
    throw new Error(`emulator not found at ${emulator}. Set ANDROID_HOME or AGENTGO_EMULATOR.`);
  }
}

async function devices() {
  try {
    const output = await run(adb, ['devices'], 10_000);
    return output
      .split('\n')
      .slice(1)
      .map((line) => line.trim().split(/\s+/))
      .filter((parts) => parts.length >= 2 && parts[0].length > 0)
      .map(([serial, state]) => ({ serial, state }));
  } catch {
    throw new Error(`adb not found at ${adb}. Set ANDROID_HOME or AGENTGO_ADB.`);
  }
}

async function booted(serial) {
  try {
    const value = await run(adb, ['-s', serial, 'shell', 'getprop', 'sys.boot_completed'], 5_000);
    return value === '1';
  } catch {
    return false;
  }
}

async function waitForBoot(serial, timeoutMs) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await booted(serial)) return;
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 1_000));
  }
  throw new Error(`emulator ${serial} did not finish booting within ${timeoutMs}ms`);
}

async function list() {
  const avds = await listAvds();
  if (avds.length === 0) {
    console.log('No AVDs found. Create one in Android Studio > Device Manager.');
    return;
  }
  console.log('Available AVDs:');
  for (const name of avds) console.log(`  ${name}`);
}

async function stop() {
  const target = option('--serial', undefined);
  const running = (await devices()).filter((device) => device.state === 'device');
  if (target !== undefined) {
    await run(adb, ['-s', target, 'emu', 'kill'], 10_000);
    console.log(`stopped ${target}`);
    return;
  }
  if (running.length === 0) {
    console.log('No running emulator.');
    return;
  }
  for (const device of running) {
    await run(adb, ['-s', device.serial, 'emu', 'kill'], 10_000).catch(() => undefined);
    console.log(`stopped ${device.serial}`);
  }
}

async function installAndLaunch(serial) {
  if (has('--install') || has('--app')) {
    const apk = resolve(option('--apk', defaultApk));
    if (!existsSync(apk)) {
      throw new Error(
        `APK not found: ${apk}\nBuild it first: pnpm --filter @agentgo/mobile build:android`,
      );
    }
    console.log(`installing ${apk}`);
    await run(adb, ['-s', serial, 'install', '-r', apk], 300_000);
    console.log('installed');
  }
  if (has('--launch') || has('--app')) {
    await run(adb, ['-s', serial, 'shell', 'am', 'force-stop', 'com.recurrengine.agentgo'], 10_000).catch(
      () => undefined,
    );
    await run(
      adb,
      ['-s', serial, 'shell', 'am', 'start', '-n', 'com.recurrengine.agentgo/.MainActivity'],
      15_000,
    );
    console.log('launched com.recurrengine.agentgo');
  }
}

async function main() {
  if (has('--help') || has('-h')) {
    usage();
    return;
  }
  if (has('--list')) {
    await list();
    return;
  }
  if (has('--stop')) {
    await stop();
    return;
  }

  const requestedSerial = option('--serial', undefined);
  const existing = (await devices()).filter((device) => device.state === 'device');
  let serial = requestedSerial;
  if (serial === undefined && !has('--no-reuse') && existing.length > 0) {
    serial = existing[0].serial;
    console.log(`emulator already running: ${serial}`);
  }

  if (serial === undefined) {
    const avd = option('--avd', process.env.AGENTGO_ANDROID_AVD ?? 'Pixel_10_Pro');
    const avds = await listAvds();
    if (!avds.includes(avd)) {
      throw new Error(
        `AVD "${avd}" not found. Available: ${avds.join(', ') || '(none)'}\nUse --avd or set AGENTGO_ANDROID_AVD.`,
      );
    }

    const logDir = join(tmpdir(), 'agentgo-emulator');
    await mkdir(logDir, { recursive: true });
    const logFile = join(logDir, `${avd}.log`);
    const emulatorArgs = ['-avd', avd, '-no-audio', '-no-boot-anim'];
    if (has('--headless')) emulatorArgs.push('-no-window');
    const before = new Set((await devices()).map((device) => device.serial));
    const logFd = openSync(logFile, 'a');
    const child = spawn(emulator, emulatorArgs, {
      detached: true,
      stdio: ['ignore', logFd, logFd],
      env: { ...process.env, ANDROID_HOME: sdk, ANDROID_SDK_ROOT: sdk },
    });
    closeSync(logFd);
    child.unref();
    console.log(`starting ${avd}${has('--headless') ? ' (headless)' : ''}...`);
    console.log(`log: ${logFile}`);

    const timeoutMs = Number(option('--timeout', '240000'));
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      const candidate = (await devices()).find(
        (device) => !before.has(device.serial) && device.state === 'device',
      );
      if (candidate !== undefined) {
        serial = candidate.serial;
        break;
      }
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 1_000));
    }
    if (serial === undefined) {
      throw new Error(`emulator did not appear within ${timeoutMs}ms; see ${logFile}`);
    }
    await waitForBoot(serial, timeoutMs);
    console.log(`emulator ready: ${serial}`);
  } else {
    await waitForBoot(serial, Number(option('--timeout', '240000')));
    console.log(`emulator ready: ${serial}`);
  }

  await installAndLaunch(serial);
  console.log(`
device: ${serial}
stop:   pnpm emulator --stop
shell:  ${adb} -s ${serial} shell
`);
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
