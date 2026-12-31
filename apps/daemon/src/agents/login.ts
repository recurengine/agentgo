import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { createInflightCache } from '@agentgo/core/async';
import { parseJsonObject } from '@agentgo/core/json';
import type { NativeAuthStatus } from '@agentgo/llm/model';
import { buildClaudeEnv } from '@agentgo/provider-claude';
import { buildCodexConfig } from '@agentgo/provider-codex';
import { findAgentBinary, findSpawnableClaudeBinary } from './binary.js';

const execFileAsync = promisify(execFile);

export interface NativeAuthProbe {
  statusFor(agentId: string, options?: { refresh?: boolean }): Promise<NativeAuthStatus>;
  invalidate(agentId?: string): void;
}

export interface LoginCommandResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

export interface NativeAuthProbePorts {
  findBinary(binary: string): string | null;
  findClaudeBinary(): string | null;
  run(
    file: string,
    args: readonly string[],
    options: { timeout: number; env: NodeJS.ProcessEnv },
  ): Promise<LoginCommandResult>;
  readFile(path: string): Promise<string | null>;
  now(): number;
}

export interface NativeAuthProbeOptions {
  env: NodeJS.ProcessEnv;
  home?: string;
  ttl?: number;
  timeout?: number;
  ports?: Partial<NativeAuthProbePorts>;
}

interface CacheEntry {
  status: NativeAuthStatus;
  at: number;
}

function isDisabled(env: NodeJS.ProcessEnv): boolean {
  if (env.AGENTGO_LOGIN_PROBE === 'off') return true;
  if ((env.AGENTGO_FAKE_AGENT ?? '').length > 0) return true;
  return env.AGENTGO_REAL_AGENTS === '0';
}

function nonEmpty(value: string | undefined): boolean {
  return value !== undefined && value.trim().length > 0;
}

function nestedString(value: unknown, ...path: string[]): string | undefined {
  let current: unknown = value;
  for (const key of path) {
    if (typeof current !== 'object' || current === null) return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return typeof current === 'string' ? current : undefined;
}

function hasRefreshToken(text: string): boolean {
  const parsed = parseJsonObject(text);
  if (parsed === null) {
    // Credential files are JSON; a malformed file is not evidence of login.
    return false;
  }
  return nonEmpty(typeof parsed.refresh_token === 'string' ? parsed.refresh_token : undefined);
}

function defaultPorts(env: NodeJS.ProcessEnv): NativeAuthProbePorts {
  return {
    findBinary: (binary) => findAgentBinary(binary, env),
    findClaudeBinary: () => findSpawnableClaudeBinary(env) ?? findAgentBinary('claude', env),
    async run(file, args, options) {
      try {
        const { stdout, stderr } = await execFileAsync(file, [...args], {
          timeout: options.timeout,
          env: options.env,
          maxBuffer: 1024 * 1024,
        });
        return { code: 0, stdout: String(stdout), stderr: String(stderr) };
      } catch (error) {
        const failure = error as {
          code?: number | string;
          stdout?: string;
          stderr?: string;
        };
        return {
          code: typeof failure.code === 'number' ? failure.code : null,
          stdout: failure.stdout ?? '',
          stderr: failure.stderr ?? '',
        };
      }
    },
    async readFile(path) {
      try {
        return await readFile(path, 'utf8');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw error;
      }
    },
    now: () => Date.now(),
  };
}

function claudeStatus(
  result: LoginCommandResult,
): NativeAuthStatus {
  if (result.code === null) return 'unknown';
  const parsed = parseJsonObject(result.stdout);
  if (parsed === null) return 'unknown';
  if (parsed.loggedIn === true) return 'authenticated';
  if (parsed.loggedIn === false) return 'unauthenticated';
  return 'unknown';
}

function codexStatus(result: LoginCommandResult): NativeAuthStatus {
  const output = `${result.stdout}\n${result.stderr}`.toLowerCase();
  if (/not logged in|logged out|not authenticated/.test(output)) {
    return 'unauthenticated';
  }
  if (/logged in/.test(output)) return 'authenticated';
  return 'unknown';
}

async function probeClaude(
  ports: NativeAuthProbePorts,
  env: NodeJS.ProcessEnv,
  home: string,
  timeout: number,
): Promise<NativeAuthStatus> {
  const binary = ports.findClaudeBinary();
  if (binary === null) return 'unknown';
  // Match the native runtime environment: relay endpoints/tokens and model
  // remaps are removed, and user settings are excluded from auth status.
  const sanitized = buildClaudeEnv({
    home,
    sessionId: 'login-probe',
    route: 'native',
    baseEnv: env,
  }).env;
  const result = await ports.run(
    binary,
    ['--setting-sources', '', 'auth', 'status', '--json'],
    { timeout: timeout, env: sanitized },
  );
  return claudeStatus(result);
}

async function probeCodex(
  ports: NativeAuthProbePorts,
  env: NodeJS.ProcessEnv,
  home: string,
  timeout: number,
): Promise<NativeAuthStatus> {
  const binary = ports.findBinary('codex');
  if (binary === null) return 'unknown';
  const sanitized = buildCodexConfig({
    home,
    sessionId: 'login-probe',
    route: 'native',
    modelId: 'default',
    baseEnv: env,
  }).env;
  const result = await ports.run(binary, ['login', 'status'], {
    timeout: timeout,
    env: sanitized,
  });
  return codexStatus(result);
}

async function probeKimi(
  ports: NativeAuthProbePorts,
  env: NodeJS.ProcessEnv,
  home: string,
): Promise<NativeAuthStatus> {
  const dir = nonEmpty(env.KIMI_CODE_HOME) ? env.KIMI_CODE_HOME! : join(home, '.kimi-code');
  const text = await ports.readFile(join(dir, 'credentials', 'kimi-code.json'));
  if (text === null) return 'unauthenticated';
  return hasRefreshToken(text) ? 'authenticated' : 'unauthenticated';
}

function qwenEnvAuthenticated(env: NodeJS.ProcessEnv): boolean {
  return (
    nonEmpty(env.QWEN_OAUTH) ||
    nonEmpty(env.DASHSCOPE_API_KEY) ||
    nonEmpty(env.BAILIAN_CODING_PLAN_API_KEY) ||
    nonEmpty(env.BAILIAN_TOKEN_PLAN_API_KEY)
  );
}

async function probeQwen(
  ports: NativeAuthProbePorts,
  env: NodeJS.ProcessEnv,
  home: string,
): Promise<NativeAuthStatus> {
  if (qwenEnvAuthenticated(env)) return 'authenticated';
  const dir = nonEmpty(env.QWEN_HOME) ? env.QWEN_HOME! : join(home, '.qwen');
  const [settingsText, oauthText, subscriptionText] = await Promise.all([
    ports.readFile(join(dir, 'settings.json')),
    ports.readFile(join(dir, 'oauth_creds.json')),
    ports.readFile(join(dir, 'subscription_credentials.json')),
  ]);
  const selectedType =
    settingsText === null
      ? undefined
      : nestedString(parseJsonObject(settingsText), 'security', 'auth', 'selectedType');
  if (selectedType === 'qwen-oauth' || selectedType === 'qwen-subscription') {
    const credential = selectedType === 'qwen-subscription' ? subscriptionText : oauthText;
    if (credential === null) return 'unauthenticated';
    const parsed = parseJsonObject(credential);
    if (parsed === null) return 'unknown';
    if (selectedType === 'qwen-subscription') {
      return nonEmpty(typeof parsed.baseUrl === 'string' ? parsed.baseUrl : undefined)
        ? 'authenticated'
        : 'unknown';
    }
    return hasRefreshToken(credential) ? 'authenticated' : 'unknown';
  }
  if (selectedType !== undefined) return 'unknown';
  if (settingsText === null && oauthText === null && subscriptionText === null) {
    return 'unauthenticated';
  }
  return 'unknown';
}

async function probeDeepseek(
  ports: NativeAuthProbePorts,
  env: NodeJS.ProcessEnv,
  home: string,
): Promise<NativeAuthStatus> {
  if (nonEmpty(env.DEEPSEEK_API_KEY)) return 'authenticated';
  const dir = nonEmpty(env.DSH_HOME) ? env.DSH_HOME! : join(home, '.dsh');
  const text = await ports.readFile(join(dir, '.credentials.yaml'));
  if (text === null) return 'unauthenticated';
  if (/DEEPSEEK_API_KEY\s*:|deepseek-account-platform/.test(text)) {
    return 'authenticated';
  }
  return 'unknown';
}

async function probeOpencode(
  ports: NativeAuthProbePorts,
  env: NodeJS.ProcessEnv,
  home: string,
): Promise<NativeAuthStatus> {
  if (nonEmpty(env.OPENAI_API_KEY)) return 'authenticated';
  const authContent = nonEmpty(env.OPENCODE_AUTH_CONTENT)
    ? env.OPENCODE_AUTH_CONTENT!
    : null;
  const dataHome = nonEmpty(env.XDG_DATA_HOME)
    ? env.XDG_DATA_HOME!
    : join(home, '.local', 'share');
  const candidates = [
    join(dataHome, 'opencode', 'auth.json'),
    join(home, 'Library', 'Application Support', 'opencode', 'auth.json'),
  ];
  let text = authContent;
  for (const candidate of candidates) {
    if (text !== null) break;
    text = await ports.readFile(candidate);
  }
  if (text === null) return 'unauthenticated';
  const parsed = parseJsonObject(text);
  if (parsed === null) return 'unknown';
  return Object.prototype.hasOwnProperty.call(parsed, 'openai')
    ? 'authenticated'
    : 'unauthenticated';
}

async function probeGemini(
  ports: NativeAuthProbePorts,
  env: NodeJS.ProcessEnv,
  home: string,
): Promise<NativeAuthStatus> {
  if (nonEmpty(env.GEMINI_API_KEY) || nonEmpty(env.GOOGLE_API_KEY)) {
    return 'authenticated';
  }
  if (env.GOOGLE_GENAI_USE_VERTEXAI === 'true' && nonEmpty(env.GOOGLE_CLOUD_PROJECT)) {
    return 'authenticated';
  }
  const dir = nonEmpty(env.GEMINI_CLI_HOME) ? env.GEMINI_CLI_HOME! : join(home, '.gemini');
  const [settingsText, oauthText] = await Promise.all([
    ports.readFile(join(dir, 'settings.json')),
    ports.readFile(join(dir, 'oauth_creds.json')),
  ]);
  const selectedType =
    settingsText === null
      ? undefined
      : nestedString(parseJsonObject(settingsText), 'security', 'auth', 'selectedType');
  if (selectedType === 'oauth-personal' && oauthText !== null) {
    return hasRefreshToken(oauthText) ? 'authenticated' : 'unknown';
  }
  // Gemini may keep OAuth/API keys in the OS keychain or an encrypted file;
  // these are not reliably inspectable, so never report unauthenticated.
  return 'unknown';
}

export function createNativeAuthProbe(
  options: NativeAuthProbeOptions,
): NativeAuthProbe {
  const home = options.home ?? homedir();
  const ttl = options.ttl ?? 30_000;
  const timeout = options.timeout ?? 3_000;
  const ports: NativeAuthProbePorts = {
    ...defaultPorts(options.env),
    ...options.ports,
  };
  const disabled = isDisabled(options.env);
  const cache = new Map<string, CacheEntry>();
  const inflight = createInflightCache<string, NativeAuthStatus>();

  async function probe(agentId: string): Promise<NativeAuthStatus> {
    try {
      switch (agentId) {
        case 'claude':
          return await probeClaude(ports, options.env, home, timeout);
        case 'codex':
          return await probeCodex(ports, options.env, home, timeout);
        case 'kimi':
          return await probeKimi(ports, options.env, home);
        case 'qwen':
          return await probeQwen(ports, options.env, home);
        case 'deepseek':
          return await probeDeepseek(ports, options.env, home);
        case 'opencode':
          return await probeOpencode(ports, options.env, home);
        case 'gemini':
          return await probeGemini(ports, options.env, home);
        default:
          return 'unknown';
      }
    } catch {
      return 'unknown';
    }
  }

  return {
    async statusFor(agentId, statusOptions = {}) {
      if (disabled) return 'unknown';
      if (statusOptions.refresh === true) cache.delete(agentId);
      const cached = cache.get(agentId);
      if (cached !== undefined && ports.now() - cached.at < ttl) {
        return cached.status;
      }
      const pending = inflight.get(agentId);
      if (pending !== undefined) return pending;
      return inflight.run(agentId, () =>
        probe(agentId)
          .catch((): NativeAuthStatus => 'unknown')
          .then((status) => {
            cache.set(agentId, { status, at: ports.now() });
            return status;
          }),
      );
    },
    invalidate(agentId) {
      if (agentId === undefined) {
        cache.clear();
        return;
      }
      cache.delete(agentId);
    },
  };
}
