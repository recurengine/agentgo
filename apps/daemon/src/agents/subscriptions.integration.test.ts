import { describe, expect, it } from 'vitest';
import { OfficialSubscriptionService } from './subscriptions/service.js';
import type { CredentialPorts } from './subscriptions/credentials.js';

const NOW = Date.UTC(2026, 10, 26, 12, 0, 0);
const HOME = '/home/user';

function unsignedJwt(claims: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
  return `${header}.${payload}.signature`;
}

function expSeconds(offset: number): number {
  return Math.floor((NOW + offset) / 1000);
}

function ports(files: Record<string, string>): Partial<CredentialPorts> {
  return {
    platform: 'linux',
    now: () => NOW,
    readFile: async (path) => files[path] ?? null,
    runSecurity: async () => ({ code: 44, stdout: '' }),
  };
}

function fakeFetch(responses: Array<{ status?: number; body: unknown }>): {
  fetch: typeof globalThis.fetch;
  calls: Array<{ url: string; headers: Record<string, string> }>;
} {
  const queue = [...responses];
  const calls: Array<{ url: string; headers: Record<string, string> }> = [];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    const next = queue.shift();
    if (next === undefined) throw new Error(`unexpected fetch: ${String(url)}`);
    calls.push({
      url: String(url),
      headers: (init?.headers as Record<string, string>) ?? {},
    });
    return {
      status: next.status ?? 200,
      text: async () =>
        typeof next.body === 'string' ? next.body : JSON.stringify(next.body),
    } as unknown as Response;
  }) as typeof globalThis.fetch;
  return { fetch: fetchImpl, calls };
}

function service(options: {
  files: Record<string, string>;
  responses: Array<{ status?: number; body: unknown }>;
  installed?: string[];
  loginStatus?: 'authenticated' | 'unauthenticated' | 'unknown';
}): {
  service: OfficialSubscriptionService;
  calls: Array<{ url: string; headers: Record<string, string> }>;
} {
  const fake = fakeFetch(options.responses);
  const installed = options.installed ?? ['claude', 'codex', 'gemini'];
  const instance = new OfficialSubscriptionService({
    env: {},
    osHome: HOME,
    enabled: true,
    isAgentInstalled: (agentId) => installed.includes(agentId),
    loginStatusFor: async () => options.loginStatus ?? 'authenticated',
    fetch: fake.fetch,
    now: () => NOW,
    credentialPorts: ports(options.files),
  });
  return { service: instance, calls: fake.calls };
}

const claudeFile = JSON.stringify({
  claudeAiOauth: {
    accessToken: 'claude-token-sentinel',
    refreshToken: 'refresh',
    expiresAt: NOW + 3_600_000,
  },
});
const codexFile = JSON.stringify({
  auth_mode: 'chatgpt',
  tokens: { access_token: 'codex-token-sentinel', account_id: 'account-1' },
  last_refresh: new Date(NOW - 60_000).toISOString(),
});
const geminiFile = JSON.stringify({
  access_token: 'gemini-token-sentinel',
  refresh_token: 'refresh',
  expiry_date: NOW + 3_600_000,
});

describe('[provider-usage/official-subscriptions] 官方订阅额度', () => {
  it('Claude 官方订阅额度且不泄漏 token', async () => {
    const { service: instance, calls } = service({
      files: { [`${HOME}/.claude/.credentials.json`]: claudeFile },
      responses: [
        {
          body: {
            five_hour: { utilization: 30, resets_at: '2026-11-26T15:00:00Z' },
            seven_day: { utilization: 55, resets_at: '2026-11-30T00:00:00Z' },
          },
        },
      ],
    });
    const report = await instance.getUsage('claude');
    expect(report.usage.state).toBe('available');
    expect(report.usage.windows.map((item) => item.id)).toEqual([
      'five_hour',
      'seven_day',
    ]);
    expect(calls[0]?.url).toBe('https://api.anthropic.com/api/oauth/usage');
    expect(calls[0]?.headers.authorization).toBe('Bearer claude-token-sentinel');
    expect(JSON.stringify(report)).not.toContain('claude-token-sentinel');
  });

  it('Codex 官方订阅额度、计划名与账号头', async () => {
    const { service: instance, calls } = service({
      files: { [`${HOME}/.codex/auth.json`]: codexFile },
      responses: [
        {
          body: {
            plan_type: 'pro',
            rate_limit: {
              primary_window: {
                used_percent: 25,
                limit_window_seconds: 18000,
                reset_at: 1_796_000_000,
              },
            },
          },
        },
      ],
    });
    const report = await instance.getUsage('codex');
    expect(report.usage.planName).toBe('Pro 200');
    expect(report.usage.windows[0]?.id).toBe('five_hour');
    expect(calls[0]?.headers['chatgpt-account-id']).toBe('account-1');
  });

  it('Codex access token 未过期时不按 last_refresh 误报过期', async () => {
    const accessToken = unsignedJwt({ exp: expSeconds(3_600_000) });
    const file = JSON.stringify({
      auth_mode: 'chatgpt',
      tokens: {
        access_token: accessToken,
        id_token: unsignedJwt({ exp: expSeconds(-3_600_000) }),
        account_id: 'account-1',
      },
      last_refresh: new Date(NOW - 9 * 24 * 60 * 60 * 1000).toISOString(),
    });
    const { service: instance, calls } = service({
      files: { [`${HOME}/.codex/auth.json`]: file },
      responses: [
        {
          body: {
            plan_type: 'plus',
            rate_limit: {
              primary_window: { used_percent: 2, limit_window_seconds: 18000 },
            },
          },
        },
      ],
    });
    const report = await instance.getUsage('codex');
    expect(report.usage.state).toBe('available');
    expect(report.usage.planName).toBe('Plus');
    expect(calls).toHaveLength(1);
    expect(calls[0]?.headers.authorization).toBe(`Bearer ${accessToken}`);
  });

  it('Codex access token 已过期返回 credential_expired 且不请求上游', async () => {
    const file = JSON.stringify({
      auth_mode: 'chatgpt',
      tokens: {
        access_token: unsignedJwt({ exp: expSeconds(-60_000) }),
        account_id: 'account-1',
      },
      last_refresh: new Date(NOW - 60_000).toISOString(),
    });
    const { service: instance, calls } = service({
      files: { [`${HOME}/.codex/auth.json`]: file },
      responses: [],
    });
    const report = await instance.getUsage('codex');
    expect(report.usage).toMatchObject({ reason: 'credential_expired' });
    expect(calls).toHaveLength(0);
  });

  it('Codex opaque token 保留 last_refresh 8 天回退', async () => {
    const file = JSON.stringify({
      auth_mode: 'chatgpt',
      tokens: { access_token: 'opaque-codex-token', account_id: 'account-1' },
      last_refresh: new Date(NOW - 9 * 24 * 60 * 60 * 1000).toISOString(),
    });
    const { service: instance, calls } = service({
      files: { [`${HOME}/.codex/auth.json`]: file },
      responses: [],
    });
    const report = await instance.getUsage('codex');
    expect(report.usage).toMatchObject({ reason: 'credential_expired' });
    expect(calls).toHaveLength(0);
  });

  it('Gemini 官方订阅额度', async () => {
    const { service: instance, calls } = service({
      files: { [`${HOME}/.gemini/oauth_creds.json`]: geminiFile },
      responses: [
        { body: { cloudaicompanionProject: 'project-1' } },
        {
          body: {
            buckets: [
              { modelId: 'gemini-pro', remainingFraction: 0.4 },
              { modelId: 'gemini-flash', remainingFraction: 0.8 },
            ],
          },
        },
      ],
    });
    const report = await instance.getUsage('gemini');
    expect(report.usage.windows.map((item) => [item.id, item.usedPercent])).toEqual([
      ['gemini_pro', 60],
      ['gemini_flash', 20],
    ]);
    expect(calls).toHaveLength(2);
  });

  it('未登录/无凭据返回稳定原因', async () => {
    const { service: instance } = service({
      files: {},
      responses: [],
      loginStatus: 'unauthenticated',
    });
    const report = await instance.getUsage('claude');
    expect(report.usage).toMatchObject({
      state: 'unavailable',
      reason: 'agent_not_authenticated',
    });
  });

  it('凭据过期不发起请求', async () => {
    const expired = JSON.stringify({
      claudeAiOauth: {
        accessToken: 'expired-token',
        expiresAt: NOW - 60_000,
      },
    });
    const { service: instance, calls } = service({
      files: { [`${HOME}/.claude/.credentials.json`]: expired },
      responses: [],
    });
    const report = await instance.getUsage('claude');
    expect(report.usage).toMatchObject({ reason: 'credential_expired' });
    expect(calls).toHaveLength(0);
  });

  it('Codex API Key 登录返回非订阅登录', async () => {
    const apiKeyFile = JSON.stringify({ auth_mode: 'apikey', tokens: {} });
    const { service: instance, calls } = service({
      files: { [`${HOME}/.codex/auth.json`]: apiKeyFile },
      responses: [],
    });
    const report = await instance.getUsage('codex');
    expect(report.usage).toMatchObject({ reason: 'not_subscription_login' });
    expect(calls).toHaveLength(0);
  });

  it('list 只返回已安装 Agent，未登录仍可见', async () => {
    const { service: instance } = service({
      files: {},
      responses: [],
      installed: ['claude', 'gemini'],
      loginStatus: 'unauthenticated',
    });
    const list = await instance.list();
    expect(list.map((item) => item.agentId)).toEqual(['claude', 'gemini']);
    expect(list[0]?.authenticated).toBe(false);
    expect(list[0]?.installed).toBe(true);
  });

  it('刷新失败保留上次成功值', async () => {
    const { service: instance } = service({
      files: { [`${HOME}/.claude/.credentials.json`]: claudeFile },
      responses: [
        { body: { five_hour: { utilization: 10 } } },
        { status: 500, body: {} },
      ],
    });
    await instance.getUsage('claude');
    // 凭证缓存与 usage 缓存都基于 now()；直接 invalidate usage 后再查仍受 TTL 影响，
    // 用 refresh 绕过 TTL 触发第二次请求。
    const stale = await instance.getUsage('claude', true);
    expect(stale.stale).toBe(true);
    expect(stale.staleReason).toBe('upstream_error');
    expect(stale.usage.windows[0]?.id).toBe('five_hour');
  });
});
