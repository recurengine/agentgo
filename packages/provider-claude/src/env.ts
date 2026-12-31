import { addLoopbackNoProxy, gatewayAgentDir, type GatewayTurnInfo } from '@agentgo/provider';
import { CLAUDE_CODE_ROUTE_ENV, NATIVE_KEEP_ANTHROPIC } from './scrub-constants.js';

export interface ClaudeEnvInput {
  home: string;
  sessionId: string;
  route: 'native' | 'gateway';
  gateway?: GatewayTurnInfo;
  baseEnv?: NodeJS.ProcessEnv;
}

export interface ClaudeEnvResult {
  env: NodeJS.ProcessEnv;
  configDir: string | null;
}

function deleteByPrefix(env: NodeJS.ProcessEnv, prefix: string, keep: Set<string>): void {
  for (const key of Object.keys(env)) {
    if (key.startsWith(prefix) && !keep.has(key)) delete env[key];
  }
}

/**
 * Native route: official direct only. Relay endpoints, auth tokens, model
 * remaps and cloud-provider switches must not leak into the child process.
 */
function scrubNativeOverrides(env: NodeJS.ProcessEnv): void {
  deleteByPrefix(env, 'ANTHROPIC_', NATIVE_KEEP_ANTHROPIC);
  for (const key of CLAUDE_CODE_ROUTE_ENV) delete env[key];
}

/**
 * Gateway route: the child must only hold the gateway URL and short-lived
 * token. Every upstream credential and endpoint override is removed.
 */
function scrubGatewayOverrides(env: NodeJS.ProcessEnv): void {
  deleteByPrefix(env, 'ANTHROPIC_', new Set());
  for (const key of CLAUDE_CODE_ROUTE_ENV) delete env[key];
  delete env.CLAUDE_CODE_OAUTH_TOKEN;
}

export function buildClaudeEnv(input: ClaudeEnvInput): ClaudeEnvResult {
  const env: NodeJS.ProcessEnv = { ...(input.baseEnv ?? process.env) };
  if (input.route === 'gateway' && input.gateway !== undefined) {
    const configDir = gatewayAgentDir(input.home, 'claude', input.sessionId);
    scrubGatewayOverrides(env);
    env.CLAUDE_CONFIG_DIR = configDir;
    env.ANTHROPIC_BASE_URL = input.gateway.url;
    env.ANTHROPIC_AUTH_TOKEN = input.gateway.token;
    addLoopbackNoProxy(env);
    return { env, configDir };
  }
  // Native route must keep the user's Claude config so keychain/oauth login is
  // available; endpoints come from the official CLI defaults, never from
  // relay overrides injected through the environment.
  scrubNativeOverrides(env);
  return { env, configDir: null };
}
