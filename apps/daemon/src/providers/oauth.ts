import type { CredentialVault } from '@agentgo/core/credentials';
import {
  oauthProviderForPreset,
  type PresetOAuthConfig,
  type PresetOAuthProvider,
} from '@agentgo/llm/presets';
import { DaemonError } from '../errors.js';

const DEFAULT_DEVICE_EXPIRES_IN_SECONDS = 15 * 60;
const DEFAULT_POLL_INTERVAL_SECONDS = 5;
const REFRESH_SKEW_MS = 5 * 60 * 1000;
const OAUTH_HTTP_TIMEOUT_MS = 15_000;

export type ProviderOAuthLoginStatus =
  | 'pending'
  | 'slow_down'
  | 'authorized'
  | 'expired'
  | 'denied'
  | 'failed';

export interface StartProviderOAuthResult {
  loginId: string;
  userCode: string;
  verificationUri: string;
  expiresAt: number;
  intervalSeconds: number;
}

export interface PollProviderOAuthResult {
  status: ProviderOAuthLoginStatus;
  credentialRef: string;
  intervalSeconds: number;
}

interface PendingOAuthLogin {
  config: PresetOAuthConfig;
  deviceCode: string;
  intervalSeconds: number;
  expiresAt: number;
  lastPolledAt: number;
}

export interface OAuthCredentialRecord {
  kind: 'oauth';
  provider: PresetOAuthProvider;
  accessToken: string;
  refreshToken?: string;
  expiresAt?: number;
  tokenUrl?: string;
  clientId?: string;
  userAgent?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stringValue(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function numberValue(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Number(value.trim());
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

type CredentialRecordParse =
  | { kind: 'oauth'; record: OAuthCredentialRecord }
  | { kind: 'plain' }
  | { kind: 'invalid' };

function parseCredentialRecord(raw: string): CredentialRecordParse {
  if (!raw.startsWith('{')) return { kind: 'plain' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { kind: 'plain' };
  }
  if (!isRecord(parsed) || parsed['kind'] !== 'oauth') return { kind: 'plain' };
  const accessToken = stringValue(parsed['accessToken']);
  const provider = parsed['provider'];
  if (
    accessToken === null ||
    (provider !== 'github-copilot' && provider !== 'xai-oauth')
  ) {
    return { kind: 'invalid' };
  }
  const refreshToken = stringValue(parsed['refreshToken']);
  const expiresAt = numberValue(parsed['expiresAt']);
  const tokenUrl = stringValue(parsed['tokenUrl']);
  const clientId = stringValue(parsed['clientId']);
  const userAgent = stringValue(parsed['userAgent']);
  return {
    kind: 'oauth',
    record: {
      kind: 'oauth',
      provider,
      accessToken,
      ...(refreshToken === null ? {} : { refreshToken }),
      ...(expiresAt === null ? {} : { expiresAt }),
      ...(tokenUrl === null ? {} : { tokenUrl }),
      ...(clientId === null ? {} : { clientId }),
      ...(userAgent === null ? {} : { userAgent }),
    },
  };
}

interface FetchResult {
  ok: boolean;
  status: number;
  body: Record<string, unknown>;
}

export interface ProviderOAuthServiceOptions {
  fetch?: typeof globalThis.fetch;
  now?: () => number;
}

/**
 * Owns provider-preset OAuth device flows and resolves stored OAuth credentials
 * into short-lived upstream access tokens. Tokens stay inside the vault and
 * never cross the RPC boundary or enter logs.
 */
export class ProviderOAuthService {
  private readonly vault: CredentialVault;
  private readonly fetchImpl: typeof globalThis.fetch;
  private readonly now: () => number;
  private readonly pending = new Map<string, PendingOAuthLogin>();
  private readonly refreshing = new Map<string, Promise<string | null>>();

  constructor(vault: CredentialVault, options: ProviderOAuthServiceOptions = {}) {
    this.vault = vault;
    this.fetchImpl = options.fetch ?? globalThis.fetch;
    this.now = options.now ?? Date.now;
  }

  private async postForm(
    config: Pick<PresetOAuthConfig, 'userAgent'>,
    url: string,
    fields: Record<string, string>,
  ): Promise<FetchResult> {
    const response = await this.fetchImpl(url, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/x-www-form-urlencoded',
        'user-agent': config.userAgent,
      },
      body: new URLSearchParams(fields).toString(),
      redirect: 'error',
      signal: AbortSignal.timeout(OAUTH_HTTP_TIMEOUT_MS),
    });
    const text = await response.text();
    let body: Record<string, unknown> = {};
    try {
      const parsed: unknown = JSON.parse(text);
      if (isRecord(parsed)) body = parsed;
    } catch {
      // Non-JSON error pages are treated as an empty OAuth reply.
    }
    return { ok: response.ok, status: response.status, body };
  }

  private cleanupPending(): void {
    const now = this.now();
    for (const [loginId, pending] of this.pending) {
      if (now >= pending.expiresAt) this.pending.delete(loginId);
    }
  }

  async start(presetId: string): Promise<StartProviderOAuthResult> {
    const config = oauthProviderForPreset(presetId);
    if (config === null) {
      throw new DaemonError('invalid_argument', `preset ${presetId} does not use OAuth`);
    }
    this.cleanupPending();
    let result: FetchResult;
    try {
      result = await this.postForm(config, config.deviceAuthorizationUrl, {
        client_id: config.clientId,
        scope: config.scopes.join(' '),
      });
    } catch {
      throw new DaemonError('failed_precondition', 'provider OAuth service unavailable');
    }
    const deviceCode = stringValue(result.body['device_code']);
    const userCode = stringValue(result.body['user_code']);
    const verificationUri =
      stringValue(result.body['verification_uri']) ??
      stringValue(result.body['verification_url']) ??
      stringValue(result.body['verification_uri_complete']);
    if (!result.ok || deviceCode === null || userCode === null || verificationUri === null) {
      throw new DaemonError('failed_precondition', 'provider OAuth device authorization failed');
    }
    const expiresIn = numberValue(result.body['expires_in']);
    const interval = numberValue(result.body['interval']);
    const now = this.now();
    const expiresAt =
      now + (expiresIn !== null && expiresIn > 0 ? expiresIn : DEFAULT_DEVICE_EXPIRES_IN_SECONDS) * 1000;
    const intervalSeconds = Math.max(
      1,
      Math.floor(interval !== null && interval > 0 ? interval : DEFAULT_POLL_INTERVAL_SECONDS),
    );
    const loginId = globalThis.crypto.randomUUID();
    this.pending.set(loginId, {
      config,
      deviceCode,
      intervalSeconds,
      expiresAt,
      lastPolledAt: 0,
    });
    return { loginId, userCode, verificationUri, expiresAt, intervalSeconds };
  }

  async poll(loginId: string): Promise<PollProviderOAuthResult> {
    const pending = this.pending.get(loginId);
    if (pending === undefined) {
      return { status: 'expired', credentialRef: '', intervalSeconds: 0 };
    }
    const now = this.now();
    if (now >= pending.expiresAt) {
      this.pending.delete(loginId);
      return { status: 'expired', credentialRef: '', intervalSeconds: 0 };
    }
    if (
      pending.lastPolledAt !== 0 &&
      now < pending.lastPolledAt + pending.intervalSeconds * 1000
    ) {
      return {
        status: 'pending',
        credentialRef: '',
        intervalSeconds: pending.intervalSeconds,
      };
    }
    pending.lastPolledAt = now;
    let result: FetchResult;
    try {
      result = await this.postForm(pending.config, pending.config.tokenUrl, {
        client_id: pending.config.clientId,
        device_code: pending.deviceCode,
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      });
    } catch {
      return {
        status: 'pending',
        credentialRef: '',
        intervalSeconds: pending.intervalSeconds,
      };
    }
    const accessToken = stringValue(result.body['access_token']);
    if (accessToken !== null) {
      const refreshToken = stringValue(result.body['refresh_token']);
      const expiresIn = numberValue(result.body['expires_in']);
      const record: OAuthCredentialRecord = {
        kind: 'oauth',
        provider: pending.config.provider,
        accessToken,
        ...(refreshToken === null ? {} : { refreshToken }),
        ...(expiresIn !== null && expiresIn > 0
          ? { expiresAt: now + expiresIn * 1000 }
          : {}),
        tokenUrl: pending.config.tokenUrl,
        clientId: pending.config.clientId,
        userAgent: pending.config.userAgent,
      };
      const credentialRef = await this.vault.put(JSON.stringify(record));
      this.pending.delete(loginId);
      return {
        status: 'authorized',
        credentialRef,
        intervalSeconds: 0,
      };
    }
    const error = stringValue(result.body['error']);
    if (error === 'authorization_pending') {
      return {
        status: 'pending',
        credentialRef: '',
        intervalSeconds: pending.intervalSeconds,
      };
    }
    if (error === 'slow_down') {
      const advertised = numberValue(result.body['interval']);
      const nextInterval = Math.max(
        pending.intervalSeconds + 5,
        advertised !== null && advertised > 0 ? Math.floor(advertised) : 0,
      );
      pending.intervalSeconds = nextInterval;
      return { status: 'slow_down', credentialRef: '', intervalSeconds: nextInterval };
    }
    this.pending.delete(loginId);
    if (error === 'expired_token') {
      return { status: 'expired', credentialRef: '', intervalSeconds: 0 };
    }
    if (error === 'access_denied') {
      return { status: 'denied', credentialRef: '', intervalSeconds: 0 };
    }
    return { status: 'failed', credentialRef: '', intervalSeconds: 0 };
  }

  async resolveCredential(keyRef: string): Promise<string | null> {
    const raw = await this.vault.get(keyRef);
    if (raw === null) return null;
    const parsed = parseCredentialRecord(raw);
    if (parsed.kind === 'invalid') return null;
    if (parsed.kind === 'plain') return raw;
    const record = parsed.record;
    const now = this.now();
    const needsRefresh =
      record.expiresAt !== undefined &&
      record.expiresAt > 0 &&
      now + REFRESH_SKEW_MS >= record.expiresAt;
    if (!needsRefresh) return record.accessToken;
    const existing = this.refreshing.get(keyRef);
    if (existing !== undefined) return existing;
    const pending = this.refreshCredential(keyRef, record).finally(() => {
      this.refreshing.delete(keyRef);
    });
    this.refreshing.set(keyRef, pending);
    return pending;
  }

  private async refreshCredential(
    keyRef: string,
    record: OAuthCredentialRecord,
  ): Promise<string | null> {
    const now = this.now();
    const stillValid = record.expiresAt !== undefined && record.expiresAt > now;
    if (
      record.refreshToken === undefined ||
      record.tokenUrl === undefined ||
      record.clientId === undefined
    ) {
      return stillValid ? record.accessToken : null;
    }
    let result: FetchResult;
    try {
      result = await this.postForm(
        { userAgent: record.userAgent ?? 'agentgo/1.0' },
        record.tokenUrl,
        {
          client_id: record.clientId,
          grant_type: 'refresh_token',
          refresh_token: record.refreshToken,
        },
      );
    } catch {
      return stillValid ? record.accessToken : null;
    }
    const accessToken = stringValue(result.body['access_token']);
    if (accessToken === null) {
      return stillValid ? record.accessToken : null;
    }
    const refreshToken = stringValue(result.body['refresh_token']) ?? record.refreshToken;
    const expiresIn = numberValue(result.body['expires_in']);
    const next: OAuthCredentialRecord = {
      kind: record.kind,
      provider: record.provider,
      accessToken,
      refreshToken,
      ...(expiresIn !== null && expiresIn > 0
        ? { expiresAt: now + expiresIn * 1000 }
        : {}),
      tokenUrl: record.tokenUrl,
      clientId: record.clientId,
      ...(record.userAgent === undefined ? {} : { userAgent: record.userAgent }),
    };
    await this.vault.update(keyRef, JSON.stringify(next));
    return accessToken;
  }
}
