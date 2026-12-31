import { readFileSync } from 'node:fs';

declare const __AGENTGO_DAEMON_VERSION__: string | undefined;

interface SeedManifest {
  version?: unknown;
  buildId?: unknown;
}

function readJsonFile(url: URL): SeedManifest | null {
  try {
    const parsed: unknown = JSON.parse(readFileSync(url, 'utf8'));
    return typeof parsed === 'object' && parsed !== null ? (parsed as SeedManifest) : null;
  } catch {
    return null;
  }
}

// 打包后的 Daemon 以 versions/<version>/main.js 运行，manifest 与其同目录；
// 源码/测试环境则回退到包自身的 package.json。
const manifest = readJsonFile(new URL('./package.json', import.meta.url)) ??
  readJsonFile(new URL('../package.json', import.meta.url));

const manifestVersion =
  typeof manifest?.version === 'string' && manifest.version.length > 0 ? manifest.version : null;
const definedVersion =
  typeof __AGENTGO_DAEMON_VERSION__ === 'string' && __AGENTGO_DAEMON_VERSION__.length > 0
    ? __AGENTGO_DAEMON_VERSION__
    : null;

export const DAEMON_VERSION = manifestVersion ?? definedVersion ?? '1.0.0';
export const DAEMON_BUILD_ID = typeof manifest?.buildId === 'string' ? manifest.buildId : '';
export const PROTOCOL_VERSION = 1;
