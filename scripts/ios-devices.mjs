#!/usr/bin/env node
/**
 * iOS 设备选择辅助脚本，供根目录 `dev-ios.sh` 使用。
 *
 * 用法：
 *   node scripts/ios-devices.mjs list-simulators
 *   node scripts/ios-devices.mjs list-devices
 *   node scripts/ios-devices.mjs resolve-simulator [名称|UDID]
 *   node scripts/ios-devices.mjs resolve-device [名称|UDID]
 *
 * list-* 输出 TSV：udid \t 名称 \t 状态 [\t 连接方式/运行时]。
 * resolve-* 输出单个 UDID；无法唯一确定时以非零状态退出并输出可诊断信息。
 *
 * `xcrun devicectl` 在 Xcode 26+ 也会列出模拟器（transportType 为 sameMachine），
 * 这里按 platform=iOS 且排除模拟器，只保留已配对的有线/网络真机。
 */
import { execFileSync } from 'node:child_process';

const [, , command, ...rest] = process.argv;

function die(message) {
  console.error(`error: ${message}`);
  process.exit(1);
}

function run(file, args) {
  try {
    return execFileSync(file, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (error) {
    const stderr = error.stderr?.toString().trim();
    die(`${file} ${args.join(' ')} 执行失败${stderr ? `：${stderr}` : ''}`);
  }
}

function listSimulators() {
  const json = JSON.parse(run('xcrun', ['simctl', 'list', 'devices', 'available', '--json']));
  const entries = [];
  for (const [runtime, devices] of Object.entries(json.devices ?? {})) {
    for (const device of devices) {
      if (!device.isAvailable) continue;
      entries.push({
        udid: device.udid,
        name: device.name,
        state: device.state,
        runtime: runtime.replace('com.apple.CoreSimulator.SimRuntime.', ''),
      });
    }
  }
  return entries;
}

function listPhysicalDevices() {
  const json = JSON.parse(
    run('xcrun', ['devicectl', 'list', 'devices', '--json-output', '-', '--quiet']),
  );
  const entries = [];
  for (const device of json.result?.devices ?? []) {
    const props = device.deviceProperties ?? {};
    const hardware = device.hardwareProperties ?? {};
    const connection = device.connectionProperties ?? {};
    if (hardware.platform !== 'iOS') continue;
    if (connection.transportType === 'sameMachine') continue;
    if (props.provider === 'com.apple.CoreSimulator.SimulatorCoreDevicePlugin') continue;
    entries.push({
      udid: hardware.udid,
      name: props.name ?? hardware.udid,
      state: props.bootState ?? 'unknown',
      connection: connection.transportType ?? 'unknown',
      paired: connection.pairingState === 'paired',
    });
  }
  return entries;
}

function matchEntry(entries, query) {
  const lower = query.toLowerCase();
  return (
    entries.find((entry) => entry.udid.toLowerCase() === lower) ??
    entries.find((entry) => entry.name === query) ??
    entries.find((entry) => entry.name.toLowerCase() === lower)
  );
}

function formatEntries(entries) {
  return entries.map((entry) => `  ${entry.name}  ${entry.udid}`).join('\n');
}

function resolveSimulator(query) {
  const simulators = listSimulators();
  if (query) {
    const found = matchEntry(simulators, query);
    if (!found) {
      die(`未找到模拟器 "${query}"。可用模拟器：\n${formatEntries(simulators)}`);
    }
    return found;
  }
  const booted = simulators.filter((entry) => entry.state === 'Booted');
  if (booted.length > 0) return booted[0];
  const envQuery = process.env.AGENTGO_IOS_SIMULATOR;
  if (envQuery) {
    const found = matchEntry(simulators, envQuery);
    if (!found) {
      die(
        `AGENTGO_IOS_SIMULATOR 指定的模拟器 "${envQuery}" 不存在。可用模拟器：\n${formatEntries(simulators)}`,
      );
    }
    return found;
  }
  const preferred =
    simulators.find((entry) => entry.name === 'iPhone 17 Pro') ??
    simulators.find((entry) => entry.name.startsWith('iPhone'));
  if (!preferred) die('没有可用的 iOS 模拟器；先在 Xcode 中安装模拟器运行时。');
  return preferred;
}

function resolveDevice(query) {
  const devices = listPhysicalDevices();
  if (query) {
    const found = matchEntry(devices, query);
    if (!found) {
      die(`未找到 iOS 真机 "${query}"。已配对设备：\n${formatEntries(devices)}`);
    }
    if (!found.paired) die(`设备 "${found.name}" 未配对；请在 Xcode 中配对后重试。`);
    return found;
  }
  const connected = devices.filter((entry) => entry.paired && entry.connection !== 'unknown');
  if (connected.length === 0) {
    die(
      `没有已连接的 iOS 真机。已配对设备：\n${formatEntries(devices)}\n请用 USB 连接 iPhone 或使用 --simulator。`,
    );
  }
  if (connected.length > 1) {
    die(`检测到多台已连接真机，请用 --device <UDID|名称> 指定：\n${formatEntries(connected)}`);
  }
  return connected[0];
}

switch (command) {
  case 'list-simulators':
    for (const entry of listSimulators()) {
      console.log([entry.udid, entry.name, entry.state, entry.runtime].join('\t'));
    }
    break;
  case 'list-devices':
    for (const entry of listPhysicalDevices()) {
      console.log([entry.udid, entry.name, entry.state, entry.connection].join('\t'));
    }
    break;
  case 'resolve-simulator':
    console.log(resolveSimulator(rest[0]).udid);
    break;
  case 'resolve-device':
    console.log(resolveDevice(rest[0]).udid);
    break;
  default:
    console.error(
      'usage: node scripts/ios-devices.mjs list-simulators|list-devices|resolve-simulator [名称|UDID]|resolve-device [名称|UDID]',
    );
    process.exit(2);
}
