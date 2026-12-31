import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { parseJsonObject } from '@agentgo/core/json';

const execFileAsync = promisify(execFile);

export type CredentialStatus =
  | 'valid'
  | 'expired'
  | 'missing'
  | 'parse_error'
  | 'not_subscription';

export interface ClaudeCredential {
  status: CredentialStatus;
  accessToken?: string;
  message?: string;
}

export interface CodexCredential {
  status: CredentialStatus;
  accessToken?: string;
  accountId?: string;
  message?: string;
}

export interface GeminiCredential {
  status: CredentialStatus;
  accessToken?: string;
  message?: string;
}

export interface SecurityResult {
  code: number | null;
  stdout: string;
  stderr?: string;
}

export interface CredentialPorts {
  platform: NodeJS.Platform;
  readFile(path: string): Promise<string | null>;
  runSecurity(args: readonly string[]): Promise<SecurityResult>;
  now(): number;
}

export interface CredentialOptions {
  env: NodeJS.ProcessEnv;
  osHome: string;
  ports?: Partial<CredentialPorts>;
}

function defaultPorts(): CredentialPorts {
  return {
    platform: process.platform,
    async readFile(path) {
      try {
        return await readFile(path, 'utf8');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw error;
      }
    },
    async runSecurity(args) {
      try {
        const { stdout, stderr } = await execFileAsync('security', [...args], {
          timeout: 5_000,
          maxBuffer: 1024 * 1024,
        });
        return { code: 0, stdout: String(stdout), stderr: String(stderr) };
      } catch (error) {
        const failure = error as { code?: number | string; stdout?: string; stderr?: string };
        return {
          code: typeof failure.code === 'number' ? failure.code : null,
          stdout: failure.stdout ?? '',
          stderr: failure.stderr ?? '',
        };
      }
    },
    now: () => Date.now(),
  };
}

function portsFor(options: CredentialOptions): CredentialPorts {
  return { ...defaultPorts(), ...options.ports };
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value : null;
}

function toEpoch(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value < 1_000_000_000_000 ? value * 1000 : value;
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function isExpired(value: unknown, now: number): boolean {
  const ms = toEpoch(value);
  return ms !== null && ms <= now;
}

function claudePath(options: CredentialOptions): string {
  const configured = options.env.CLAUDE_CONFIG_DIR;
  return configured !== undefined && configured.length > 0
    ? join(configured, '.credentials.json')
    : join(options.osHome, '.claude', '.credentials.json');
}

function codexPath(options: CredentialOptions): string {
  const configured = options.env.CODEX_HOME;
  return configured !== undefined && configured.length > 0
    ? join(configured, 'auth.json')
    : join(options.osHome, '.codex', 'auth.json');
}

function geminiPath(options: CredentialOptions): string {
  const configured = options.env.GEMINI_CLI_HOME;
  return configured !== undefined && configured.length > 0
    ? join(configured, 'oauth_creds.json')
    : join(options.osHome, '.gemini', 'oauth_creds.json');
}

function parseClaude(text: string, now: number): ClaudeCredential {
  const body = parseJsonObject(text);
  if (body === null) return { status: 'parse_error', message: 'invalid credentials json' };
  const entry =
    (typeof body.claudeAiOauth === 'object' && body.claudeAiOauth !== null
      ? (body.claudeAiOauth as Record<string, unknown>)
      : null) ??
    (typeof body['claude.ai_oauth'] === 'object' && body['claude.ai_oauth'] !== null
      ? (body['claude.ai_oauth'] as Record<string, unknown>)
      : null);
  if (entry === null) return { status: 'parse_error', message: 'no oauth entry' };
  const accessToken = asString(entry.accessToken);
  if (accessToken === null) return { status: 'parse_error', message: 'accessToken missing' };
  if (isExpired(entry.expiresAt, now)) {
    return { status: 'expired', accessToken, message: 'access token expired' };
  }
  return { status: 'valid', accessToken };
}

function codexAccount(codexHome: string): string {
  const canonical = (() => {
    try {
      return realpathSync(codexHome);
    } catch {
      return codexHome;
    }
  })();
  const hash = createHash('sha256').update(canonical).digest('hex');
  return `cli|${hash.slice(0, 16)}`;
}

const CODEX_STALE_REFRESH_MS = 8 * 24 * 60 * 60 * 1000;

/**
 * 只读解码 JWT payload，不校验签名。Codex 的 access token 是 3 段 JWS；
 * opaque token 或无法解析时返回 null，由 last_refresh 回退规则兜底。
 */
function jwtExpiry(token: string): number | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const segment = parts[1];
  if (segment === undefined || segment.length === 0) return null;
  try {
    const payload = parseJsonObject(Buffer.from(segment, 'base64url').toString('utf8'));
    return payload === null ? null : toEpoch(payload.exp);
  } catch {
    return null;
  }
}

function parseCodex(text: string, now: number): CodexCredential {
  const body = parseJsonObject(text);
  if (body === null) return { status: 'parse_error', message: 'invalid codex auth json' };
  if (asString(body.auth_mode) !== 'chatgpt') {
    return { status: 'not_subscription', message: 'codex is not using chatgpt oauth' };
  }
  const tokens =
    typeof body.tokens === 'object' && body.tokens !== null
      ? (body.tokens as Record<string, unknown>)
      : null;
  if (tokens === null) return { status: 'parse_error', message: 'no codex tokens' };
  const accessToken = asString(tokens.access_token);
  if (accessToken === null) return { status: 'parse_error', message: 'access_token missing' };
  const accountId = asString(tokens.account_id);
  const account = accountId === null ? {} : { accountId };

  // Codex CLI 以 access token JWT 的 exp 为准；last_refresh 的 8 天规则只用于
  // 没有 exp claim 的 opaque token。不要改用 id_token（其 exp 很短，会误报过期）。
  const expiresAt = jwtExpiry(accessToken);
  if (expiresAt !== null) {
    if (expiresAt <= now) {
      return {
        status: 'expired',
        accessToken,
        ...account,
        message: 'codex access token expired',
      };
    }
    return { status: 'valid', accessToken, ...account };
  }

  const lastRefresh = toEpoch(body.last_refresh);
  if (lastRefresh !== null && now - lastRefresh > CODEX_STALE_REFRESH_MS) {
    return {
      status: 'expired',
      accessToken,
      ...account,
      message: 'codex token may be stale',
    };
  }
  return { status: 'valid', accessToken, ...account };
}

function parseGeminiFile(text: string, now: number): GeminiCredential {
  const body = parseJsonObject(text);
  if (body === null) return { status: 'parse_error', message: 'invalid gemini credentials json' };
  const accessToken = asString(body.access_token);
  if (accessToken === null) return { status: 'parse_error', message: 'access_token missing' };
  if (isExpired(body.expiry_date, now)) {
    return {
      status: 'expired',
      accessToken,
      message: '请运行 gemini 刷新登录',
    };
  }
  return { status: 'valid', accessToken };
}

function parseGeminiKeychain(text: string, now: number): GeminiCredential {
  const body = parseJsonObject(text);
  if (body === null) return parseGeminiFile(text, now);
  const token =
    typeof body.token === 'object' && body.token !== null
      ? (body.token as Record<string, unknown>)
      : null;
  if (token === null) return parseGeminiFile(text, now);
  const accessToken = asString(token.accessToken);
  if (accessToken === null) return { status: 'parse_error', message: 'accessToken missing' };
  if (isExpired(token.expiresAt, now)) {
    return {
      status: 'expired',
      accessToken,
      message: '请运行 gemini 刷新登录',
    };
  }
  return { status: 'valid', accessToken };
}

export async function readClaudeCredential(
  options: CredentialOptions,
): Promise<ClaudeCredential> {
  const ports = portsFor(options);
  const now = ports.now();
  const text = await ports.readFile(claudePath(options));
  if (text !== null) return parseClaude(text, now);
  if (ports.platform !== 'darwin') return { status: 'missing' };

  const accounts: Array<string | undefined> = [];
  const user = options.env.USER;
  if (user !== undefined && user.length > 0) accounts.push(user);
  accounts.push(undefined);
  for (const account of accounts) {
    const args: string[] = ['find-generic-password', '-s', 'Claude Code-credentials'];
    if (account !== undefined) args.push('-a', account);
    args.push('-w');
    const result = await ports.runSecurity(args);
    if (result.code === 44) continue;
    if (result.code !== 0 || result.stdout.trim().length === 0) continue;
    return parseClaude(result.stdout.trim(), now);
  }
  return { status: 'missing' };
}

export async function readCodexCredential(
  options: CredentialOptions,
): Promise<CodexCredential> {
  const ports = portsFor(options);
  const now = ports.now();
  const text = await ports.readFile(codexPath(options));
  if (text !== null) return parseCodex(text, now);
  if (ports.platform !== 'darwin') return { status: 'missing' };

  const codexHome =
    options.env.CODEX_HOME !== undefined && options.env.CODEX_HOME.length > 0
      ? options.env.CODEX_HOME
      : join(options.osHome, '.codex');
  const result = await ports.runSecurity([
    'find-generic-password',
    '-s',
    'Codex Auth',
    '-a',
    codexAccount(codexHome),
    '-w',
  ]);
  if (result.code !== 0 || result.stdout.trim().length === 0) {
    return { status: 'missing' };
  }
  return parseCodex(result.stdout.trim(), now);
}

export async function readGeminiCredential(
  options: CredentialOptions,
): Promise<GeminiCredential> {
  const ports = portsFor(options);
  const now = ports.now();
  const text = await ports.readFile(geminiPath(options));
  if (text !== null) return parseGeminiFile(text, now);
  if (ports.platform !== 'darwin') return { status: 'missing' };

  const result = await ports.runSecurity([
    'find-generic-password',
    '-s',
    'gemini-cli-oauth',
    '-a',
    'main-account',
    '-w',
  ]);
  if (result.code !== 0 || result.stdout.trim().length === 0) {
    return { status: 'missing' };
  }
  return parseGeminiKeychain(result.stdout.trim(), now);
}
