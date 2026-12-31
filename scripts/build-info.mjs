#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));

export const BUILD_INFO_SCHEMA_VERSION = 1;

function pad(value, width = 2) {
  return String(value).padStart(width, '0');
}

/**
 * Format a Date as an ISO-8601 local timestamp with a numeric offset
 * (`2026-11-30T16:45:12+08:00`). `timezoneOffsetMinutes` mirrors
 * `Date#getTimezoneOffset` (positive west of UTC) and exists so tests do not
 * depend on the machine timezone.
 */
export function formatBuildTime(date = new Date(), timezoneOffsetMinutes) {
  const offset = timezoneOffsetMinutes ?? date.getTimezoneOffset();
  const sign = offset <= 0 ? '+' : '-';
  const total = Math.abs(offset);
  const offsetHours = Math.floor(total / 60);
  const offsetMinutes = total % 60;
  const local = new Date(date.getTime() - offset * 60_000);
  return [
    `${local.getUTCFullYear()}-${pad(local.getUTCMonth() + 1)}-${pad(local.getUTCDate())}`,
    `T${pad(local.getUTCHours())}:${pad(local.getUTCMinutes())}:${pad(local.getUTCSeconds())}`,
    `${sign}${pad(offsetHours)}:${pad(offsetMinutes)}`,
  ].join('');
}

export function buildInfoFromParts({ version, commit, branch, dirty, now = new Date() }) {
  if (typeof version !== 'string' || version.length === 0) {
    throw new Error('build info requires a non-empty version');
  }
  if (typeof commit !== 'string' || !/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(commit)) {
    throw new Error(`build info requires a full git commit, got ${String(commit)}`);
  }
  return {
    schemaVersion: BUILD_INFO_SCHEMA_VERSION,
    version,
    commit,
    commitShort: commit.slice(0, 12),
    branch: branch === '' || branch === undefined ? 'detached' : branch,
    buildTime: formatBuildTime(now),
    dirty: dirty === true,
  };
}

export function releaseTag(info) {
  return `v${info.version}-${info.commitShort}${info.dirty ? '-dirty' : ''}`;
}

export function buildArtifactStem(info) {
  return `agentgo-${info.version}-${info.commitShort}${info.dirty ? '-dirty' : ''}`;
}

export function androidArtifactName(info) {
  return `${buildArtifactStem(info)}-android.apk`;
}

export function iosArtifactName(info) {
  return `${buildArtifactStem(info)}-ios.ipa`;
}

export function desktopArtifactTemplate(info) {
  return `${buildArtifactStem(info)}-\${os}-\${arch}.\${ext}`;
}

export function desktopArtifactName(info, os, arch, ext) {
  return `${buildArtifactStem(info)}-${os}-${arch}.${ext}`;
}

export function standaloneArtifactName(info, platform, arch) {
  return `${buildArtifactStem(info)}-${platform}-${arch}-standalone.tar.gz`;
}

/** Single-quote a value for safe `eval` consumption by bash. */
export function shellQuote(value) {
  const escaped = String(value).replaceAll("'", "'\\''");
  return `'${escaped}'`;
}

export function buildInfoShell(info) {
  const json = JSON.stringify(info);
  const entries = [
    ['AGENTGO_BUILD_INFO_JSON', json],
    ['AGENTGO_BUILD_SCHEMA_VERSION', String(info.schemaVersion)],
    ['AGENTGO_BUILD_VERSION', info.version],
    ['AGENTGO_BUILD_COMMIT', info.commit],
    ['AGENTGO_BUILD_COMMIT_SHORT', info.commitShort],
    ['AGENTGO_BUILD_BRANCH', info.branch],
    ['AGENTGO_BUILD_TIME', info.buildTime],
    ['AGENTGO_BUILD_DIRTY', String(info.dirty)],
    ['AGENTGO_RELEASE_TAG', releaseTag(info)],
    ['AGENTGO_ANDROID_ARTIFACT_NAME', androidArtifactName(info)],
    ['AGENTGO_IOS_ARTIFACT_NAME', iosArtifactName(info)],
    ['AGENTGO_ARTIFACT_STEM', buildArtifactStem(info)],
    ['AGENTGO_DESKTOP_ARTIFACT_TEMPLATE', desktopArtifactTemplate(info)],
  ];
  return `${entries.map(([key, value]) => `${key}=${shellQuote(value)}`).join('\n')}\n`;
}

function git(root, args) {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

export function computeBuildInfo({ root = repoRoot, now = new Date() } = {}) {
  const packageJson = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const commit = git(root, ['rev-parse', 'HEAD']);
  const branch = git(root, ['rev-parse', '--abbrev-ref', 'HEAD']);
  const dirty = git(root, ['status', '--porcelain']).length > 0;
  return buildInfoFromParts({
    version: packageJson.version,
    commit,
    branch,
    dirty,
    now,
  });
}

function usage() {
  console.log(`Usage: node scripts/build-info.mjs [options]

计算本次发布构建的版本、Git 提交、分支、构建时间与未提交标记。

Options:
  --root <path>   仓库根目录（默认脚本所在仓库）
  --out <path>    同时把 JSON 写入文件
  --json          stdout 输出 JSON（默认）
  --shell         stdout 输出可安全 eval 的 shell 变量
  -h, --help      显示帮助`);
}

function main(argv) {
  let root = repoRoot;
  let outfile = null;
  let mode = 'json';
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    switch (arg) {
      case '--root':
        index += 1;
        if (argv[index] === undefined) throw new Error('--root 需要路径');
        root = resolve(argv[index]);
        break;
      case '--out':
        index += 1;
        if (argv[index] === undefined) throw new Error('--out 需要路径');
        outfile = resolve(argv[index]);
        break;
      case '--json':
        mode = 'json';
        break;
      case '--shell':
        mode = 'shell';
        break;
      case '-h':
      case '--help':
        usage();
        return;
      default:
        throw new Error(`未知参数：${arg}`);
    }
  }

  const info = computeBuildInfo({ root });
  if (outfile !== null) {
    mkdirSync(dirname(outfile), { recursive: true });
    writeFileSync(outfile, `${JSON.stringify(info, null, 2)}\n`);
  }
  process.stdout.write(mode === 'shell' ? buildInfoShell(info) : `${JSON.stringify(info)}\n`);
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`error: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
