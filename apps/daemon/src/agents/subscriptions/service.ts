import { createInflightCache } from '@agentgo/core/async';
import type { NativeAuthStatus } from '@agentgo/llm/model';
import {
  queryClaudeOfficialUsage,
  queryCodexOfficialUsage,
  queryGeminiOfficialUsage,
  UsageFailure,
  UsageTransportError,
  type UsageHttp,
  type UsageReason,
  type UsageReport,
} from '@agentgo/llm/usage';
import type { UsageSnapshot } from '../../usage/snapshot.js';
import { createUsageHttp } from '../../providers/usage/http.js';
import { findAgentBinary } from '../binary.js';
import { KNOWN_AGENTS } from '../catalog.js';
import {
  readClaudeCredential,
  readCodexCredential,
  readGeminiCredential,
  type ClaudeCredential,
  type CodexCredential,
  type CredentialPorts,
  type GeminiCredential,
} from './credentials.js';

const SUPPORTED_AGENTS = [
  { id: 'claude', name: 'Claude Code', provider: 'Anthropic' },
  { id: 'codex', name: 'Codex', provider: 'ChatGPT' },
  { id: 'gemini', name: 'Gemini CLI', provider: 'Google Gemini' },
] as const;

type SupportedAgentId = (typeof SUPPORTED_AGENTS)[number]['id'];
type CredentialValue = ClaudeCredential | CodexCredential | GeminiCredential;

const DEFAULT_TTL_MS = 60_000;
const DEFAULT_STALE_MS = 10 * 60_000;
const DEFAULT_CREDENTIAL_TTL_MS = 5 * 60_000;

export interface OfficialSubscriptionView {
  agentId: string;
  agentName: string;
  providerName: string;
  installed: boolean;
  authenticated: boolean;
  subscriptionLogin: boolean;
  loginStatus: NativeAuthStatus;
  planName: string;
}

export interface OfficialSubscriptionServiceOptions {
  env: NodeJS.ProcessEnv;
  osHome: string;
  isAgentInstalled?: (agentId: string) => boolean;
  loginStatusFor?: (agentId: string) => Promise<NativeAuthStatus>;
  fetch?: typeof globalThis.fetch;
  now?: () => number;
  credentialPorts?: Partial<CredentialPorts>;
  ttl?: number;
  stale?: number;
  credentialTtl?: number;
  http?: UsageHttp;
  /** 测试 seam：显式启用/禁用；未设置时按 env 判断。 */
  enabled?: boolean;
}

interface UsageCacheEntry {
  snapshot: UsageSnapshot;
  queriedAt: number;
  lastSuccess?: { usage: UsageReport; fetchedAt: number };
  lastSuccessAt?: number;
}

interface CredentialCacheEntry {
  value: CredentialValue;
  readAt: number;
}

function isSupported(agentId: string): agentId is SupportedAgentId {
  return SUPPORTED_AGENTS.some((agent) => agent.id === agentId);
}

function meta(agentId: string): (typeof SUPPORTED_AGENTS)[number] | undefined {
  return SUPPORTED_AGENTS.find((agent) => agent.id === agentId);
}

function unavailable(agentId: string, reason: UsageReason): UsageSnapshot {
  return {
    ref: { kind: 'official_subscription', id: agentId },
    usage: { state: 'unavailable', reason, amounts: [], windows: [] },
    fetchedAt: 0,
    stale: false,
  };
}

export class OfficialSubscriptionService {
  private readonly http: UsageHttp;
  private readonly now: () => number;
  private readonly ttl: number;
  private readonly stale: number;
  private readonly credentialTtl: number;
  private readonly usageCache = new Map<string, UsageCacheEntry>();
  private readonly credentialCache = new Map<string, CredentialCacheEntry>();
  private readonly inflight = createInflightCache<string, UsageSnapshot>();

  constructor(private readonly options: OfficialSubscriptionServiceOptions) {
    this.http =
      options.http ??
      createUsageHttp({
        ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
      });
    this.now = options.now ?? Date.now;
    this.ttl = options.ttl ?? DEFAULT_TTL_MS;
    this.stale = options.stale ?? DEFAULT_STALE_MS;
    this.credentialTtl = options.credentialTtl ?? DEFAULT_CREDENTIAL_TTL_MS;
  }

  private disabled(): boolean {
    if (this.options.enabled !== undefined) return !this.options.enabled;
    return (
      this.options.env.AGENTGO_LOGIN_PROBE === 'off' ||
      (this.options.env.AGENTGO_FAKE_AGENT ?? '').length > 0
    );
  }

  private installed(agentId: SupportedAgentId): boolean {
    if (this.options.isAgentInstalled !== undefined) {
      return this.options.isAgentInstalled(agentId);
    }
    const agent = KNOWN_AGENTS.find((item) => item.id === agentId);
    return agent !== undefined && findAgentBinary(agent.binary, this.options.env) !== null;
  }

  async list(): Promise<OfficialSubscriptionView[]> {
    if (this.disabled()) return [];
    const views: OfficialSubscriptionView[] = [];
    for (const agent of SUPPORTED_AGENTS) {
      if (!this.installed(agent.id)) continue;
      const loginStatus = await this.loginStatus(agent.id);
      const cached = this.credentialCache.get(agent.id)?.value;
      const subscriptionLogin =
        cached !== undefined && cached.status !== 'not_subscription' && cached.status !== 'missing';
      const planName = this.usageCache.get(agent.id)?.snapshot.usage.planName ?? '';
      views.push({
        agentId: agent.id,
        agentName: agent.name,
        providerName: agent.provider,
        installed: true,
        authenticated: loginStatus === 'authenticated',
        subscriptionLogin,
        loginStatus,
        planName,
      });
    }
    return views;
  }

  private async loginStatus(agentId: SupportedAgentId): Promise<NativeAuthStatus> {
    if (this.options.loginStatusFor === undefined) return 'unknown';
    try {
      return await this.options.loginStatusFor(agentId);
    } catch {
      return 'unknown';
    }
  }

  async listUsages(refresh = false): Promise<UsageSnapshot[]> {
    if (this.disabled()) return [];
    const agents = SUPPORTED_AGENTS.filter((agent) => this.installed(agent.id));
    return await Promise.all(
      agents.map(async (agent) => {
        try {
          return await this.getUsage(agent.id, refresh);
        } catch {
          return unavailable(agent.id, 'upstream_error');
        }
      }),
    );
  }

  async getUsage(agentId: string, refresh = false): Promise<UsageSnapshot> {
    if (!isSupported(agentId)) return unavailable(agentId, 'unsupported_provider');
    if (!this.installed(agentId)) return unavailable(agentId, 'unsupported_provider');
    if (this.disabled()) return unavailable(agentId, 'agent_not_authenticated');
    return this.inflight.run(agentId, () => this.query(agentId, refresh), {
      replace: refresh,
    });
  }

  private async query(agentId: SupportedAgentId, refresh: boolean): Promise<UsageSnapshot> {
    const now = this.now();
    const cached = this.usageCache.get(agentId);
    if (!refresh && cached !== undefined && now - cached.queriedAt < this.ttl) {
      return cached.snapshot;
    }

    const loginStatus = await this.loginStatus(agentId);
    if (loginStatus === 'unauthenticated') {
      return this.failed(agentId, cached, 'agent_not_authenticated');
    }
    const credential = await this.credential(agentId);
    if (credential.status === 'missing') {
      return this.failed(agentId, cached, 'credential_missing');
    }
    if (credential.status === 'not_subscription') {
      return this.failed(agentId, cached, 'not_subscription_login');
    }
    if (credential.status === 'parse_error') {
      return this.failed(agentId, cached, 'credential_missing');
    }
    if (credential.status === 'expired') {
      return this.failed(agentId, cached, 'credential_expired');
    }

    try {
      const usage = await this.queryUsage(agentId, credential);
      const snapshot: UsageSnapshot = {
        ref: { kind: 'official_subscription', id: agentId },
        usage,
        fetchedAt: now,
        stale: false,
      };
      this.usageCache.set(agentId, {
        snapshot,
        queriedAt: now,
        lastSuccess: { usage, fetchedAt: now },
        lastSuccessAt: now,
      });
      return snapshot;
    } catch (error) {
      const reason = this.reasonFor(error);
      if (reason === 'credential_expired') this.credentialCache.delete(agentId);
      return this.failed(agentId, cached, reason);
    }
  }

  private async queryUsage(
    agentId: SupportedAgentId,
    credential: CredentialValue,
  ): Promise<UsageReport> {
    if (agentId === 'claude') {
      return queryClaudeOfficialUsage(credential.accessToken ?? '', this.http);
    }
    if (agentId === 'codex') {
      return queryCodexOfficialUsage(
        credential.accessToken ?? '',
        'accountId' in credential ? credential.accountId : undefined,
        this.http,
      );
    }
    return queryGeminiOfficialUsage(credential.accessToken ?? '', this.http);
  }

  private reasonFor(error: unknown): UsageReason {
    if (error instanceof UsageFailure) return error.reason;
    if (error instanceof UsageTransportError) return error.reason;
    return 'upstream_error';
  }

  private async credential(agentId: SupportedAgentId): Promise<CredentialValue> {
    const now = this.now();
    const cached = this.credentialCache.get(agentId);
    if (cached !== undefined && now - cached.readAt < this.credentialTtl) {
      return cached.value;
    }
    const options = {
      env: this.options.env,
      osHome: this.options.osHome,
      ...(this.options.credentialPorts === undefined
        ? {}
        : { ports: this.options.credentialPorts }),
    };
    const value: CredentialValue =
      agentId === 'claude'
        ? await readClaudeCredential(options)
        : agentId === 'codex'
          ? await readCodexCredential(options)
          : await readGeminiCredential(options);
    this.credentialCache.set(agentId, { value, readAt: now });
    return value;
  }

  private failed(
    agentId: string,
    cached: UsageCacheEntry | undefined,
    reason: UsageReason,
  ): UsageSnapshot {
    const now = this.now();
    if (
      cached?.lastSuccess !== undefined &&
      cached.lastSuccessAt !== undefined &&
      now - cached.lastSuccessAt <= this.stale
    ) {
      const snapshot: UsageSnapshot = {
        ref: { kind: 'official_subscription', id: agentId },
        usage: cached.lastSuccess.usage,
        fetchedAt: cached.lastSuccess.fetchedAt,
        stale: true,
        staleReason: reason,
      };
      this.usageCache.set(agentId, {
        snapshot,
        queriedAt: now,
        lastSuccess: cached.lastSuccess,
        lastSuccessAt: cached.lastSuccessAt,
      });
      return snapshot;
    }
    const usage: UsageReport = { state: 'unavailable', reason, amounts: [], windows: [] };
    const snapshot: UsageSnapshot = {
      ref: { kind: 'official_subscription', id: agentId },
      usage,
      fetchedAt: now,
      stale: false,
    };
    this.usageCache.set(agentId, { snapshot, queriedAt: now });
    return snapshot;
  }

  invalidate(agentId?: string): void {
    if (agentId === undefined) {
      this.usageCache.clear();
      this.credentialCache.clear();
      return;
    }
    this.usageCache.delete(agentId);
    this.credentialCache.delete(agentId);
  }

  /** 供 UI 显示：当前已安装的受支持 Agent 元数据。 */
  supportedAgentMeta(agentId: string): { name: string; provider: string } | null {
    const agent = meta(agentId);
    return agent === undefined ? null : { name: agent.name, provider: agent.provider };
  }
}
