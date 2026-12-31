import { readFile } from 'node:fs/promises';
import { isRecord } from '@agentgo/core/json';
import { join } from 'node:path';
import { CLAUDE_CODE_ROUTE_ENV, NATIVE_KEEP_ANTHROPIC } from './scrub-constants.js';

export interface ClaudeSettingsGuardInput {
  cwd: string;
  route: 'native' | 'gateway';
}

const GATEWAY_AUTH_SETTINGS = [
  'apiKeyHelper',
  'awsAuthRefresh',
  'awsCredentialExport',
  'gcpAuthRefresh',
] as const;

function isOverrideKey(key: string, route: 'native' | 'gateway'): boolean {
  if (key.startsWith('ANTHROPIC_')) {
    if (route === 'native' && NATIVE_KEEP_ANTHROPIC.has(key)) return false;
    return true;
  }
  if ((CLAUDE_CODE_ROUTE_ENV as readonly string[]).includes(key)) return true;
  if (key === 'CLAUDE_CODE_OAUTH_TOKEN') return route === 'gateway';
  return false;
}

async function readSettings(path: string): Promise<Record<string, unknown> | null> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(text);
    return isRecord(parsed) ? parsed : null;
  } catch {
    // Malformed settings are Claude Code's own failure mode; only explicit
    // overrides are our concern.
    return null;
  }
}

/**
 * Detect project/local Claude settings that would redirect native traffic or
 * bypass the embedded gateway. Returns offending key names/paths only; never
 * values. Callers fail closed with `agent_no_endpoint_override`.
 */
export async function findClaudeSettingsOverrides(
  input: ClaudeSettingsGuardInput,
): Promise<string[]> {
  const findings = new Set<string>();
  for (const file of ['settings.json', 'settings.local.json']) {
    const settings = await readSettings(join(input.cwd, '.claude', file));
    if (settings === null) continue;
    const env = settings.env;
    if (isRecord(env)) {
      for (const key of Object.keys(env)) {
        if (isOverrideKey(key, input.route)) findings.add(`${file}:env.${key}`);
      }
    }
    if (input.route === 'gateway') {
      for (const key of GATEWAY_AUTH_SETTINGS) {
        if (Object.prototype.hasOwnProperty.call(settings, key)) {
          findings.add(`${file}:${key}`);
        }
      }
    }
  }
  return [...findings];
}
