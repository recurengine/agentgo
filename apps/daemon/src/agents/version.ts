import { isNewerVersion } from '@agentgo/config/version';

export { isNewerVersion };

const SEMVER_PATTERN = /\bv?(\d+)\.(\d+)\.(\d+)((?:[-+][0-9A-Za-z.+-]+)?)\b/;

export function parseSemver(value: string): [number, number, number] | null {
  const match = value.match(SEMVER_PATTERN);
  if (match === null) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/**
 * 从 CLI `--version` 输出中提取纯语义化版本号。
 *
 * 不同 Agent 的版本输出带有不同的前缀/后缀，例如 `codex-cli 0.172.0`、
 * `2.1.332 (Claude Code)`。展示与比较只使用版本号本身，保留 prerelease/build 后缀。
 */
export function extractVersion(value: string): string | null {
  const match = value.match(SEMVER_PATTERN);
  if (match === null) return null;
  return `${match[1]}.${match[2]}.${match[3]}${match[4]}`;
}
