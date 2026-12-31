import { describe, expect, it, vi } from 'vitest';
import { MemoryVault } from '@agentgo/core/testing';
import { ProviderOAuthService, type OAuthCredentialRecord } from './oauth.js';

interface FetchCall {
  url: string;
  form: URLSearchParams;
  headers: Record<string, string>;
  redirect: RequestRedirect | undefined;
  signal: AbortSignal | null | undefined;
}

interface FetchReply {
  status?: number;
  body: unknown;
  delay?: Promise<void>;
}

function fakeFetch(
  handler: (call: FetchCall) => FetchReply | Promise<FetchReply>,
): { fetch: typeof globalThis.fetch; calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  const fetchFn = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const form = new URLSearchParams(String(init?.body ?? ''));
    const headers = Object.fromEntries(
      Object.entries((init?.headers ?? {}) as Record<string, string>).map(([key, value]) => [
        key.toLowerCase(),
        value,
      ]),
    );
    const call = {
      url,
      form,
      headers,
      redirect: init?.redirect,
      signal: init?.signal,
    };
    calls.push(call);
    const reply = await handler(call);
    if (reply.delay !== undefined) await reply.delay;
    return new Response(JSON.stringify(reply.body), {
      status: reply.status ?? 200,
      headers: { 'content-type': 'application/json' },
    });
  });
  return { fetch: fetchFn as unknown as typeof globalThis.fetch, calls };
}

const deviceReply = {
  device_code: 'device-code-1',
  user_code: 'ABCD-EFGH',
  verification_uri: 'https://github.com/login/device',
  expires_in: 900,
  interval: 5,
};

describe('[custom-providers/provider-oauth-device-flow] 设备码登录完成并返回凭据引用', () => {
  it('发起 GitHub Copilot 设备码登录并在授权后保存凭据引用', async () => {
    let now = 1_000_000;
    const tokenReplies = [
      { body: { error: 'authorization_pending' } },
      {
        body: {
          access_token: 'gho-access-token',
          refresh_token: 'gho-refresh-token',
          expires_in: 3600,
        },
      },
    ];
    const fake = fakeFetch((call) => {
      if (call.url === 'https://github.com/login/device/code') {
        return { body: deviceReply };
      }
      if (call.url === 'https://github.com/login/oauth/access_token') {
        return tokenReplies.shift() ?? { body: {} };
      }
      throw new Error(`unexpected url ${call.url}`);
    });
    const vault = new MemoryVault();
    const service = new ProviderOAuthService(vault, { fetch: fake.fetch, now: () => now });

    const started = await service.start('github-copilot');
    expect(started).toMatchObject({
      userCode: 'ABCD-EFGH',
      verificationUri: 'https://github.com/login/device',
      intervalSeconds: 5,
      expiresAt: now + 900_000,
    });
    expect(fake.calls[0]?.url).toBe('https://github.com/login/device/code');
    expect(fake.calls[0]?.form.get('client_id')).toBe('Iv1.b507a08c87ecfe98');
    expect(fake.calls[0]?.form.get('scope')).toBe('read:user');
    expect(fake.calls[0]?.headers['accept']).toBe('application/json');

    const pending = await service.poll(started.loginId);
    expect(pending).toEqual({ status: 'pending', credentialRef: '', intervalSeconds: 5 });

    now += 5_000;
    const authorized = await service.poll(started.loginId);
    expect(authorized.status).toBe('authorized');
    expect(authorized.credentialRef.length).toBeGreaterThan(0);
    expect(JSON.stringify(authorized)).not.toContain('gho-access-token');
    expect(JSON.stringify(authorized)).not.toContain('gho-refresh-token');

    const stored = JSON.parse((await vault.get(authorized.credentialRef)) ?? '{}') as OAuthCredentialRecord;
    expect(stored).toMatchObject({
      kind: 'oauth',
      provider: 'github-copilot',
      accessToken: 'gho-access-token',
      refreshToken: 'gho-refresh-token',
      tokenUrl: 'https://github.com/login/oauth/access_token',
      clientId: 'Iv1.b507a08c87ecfe98',
    });
    expect(await service.resolveCredential(authorized.credentialRef)).toBe('gho-access-token');
    expect(await service.resolveCredential('not-oauth-ref')).toBeNull();
  });

  it('xAI 设备码端点与 scope 正确', async () => {
    const fake = fakeFetch((call) => {
      if (call.url === 'https://auth.x.ai/oauth2/device/code') {
        return {
          body: {
            device_code: 'xai-device',
            user_code: 'XAI-CODE',
            verification_uri: 'https://accounts.x.ai/oauth2/device',
            expires_in: 600,
            interval: 5,
          },
        };
      }
      throw new Error(`unexpected url ${call.url}`);
    });
    const service = new ProviderOAuthService(new MemoryVault(), { fetch: fake.fetch });
    const started = await service.start('xai-oauth');
    expect(started.userCode).toBe('XAI-CODE');
    expect(fake.calls[0]?.form.get('client_id')).toBe('b1a00492-073a-47ea-816f-4c329264a828');
    expect(fake.calls[0]?.form.get('scope')).toContain('grok-cli:access');
    expect(fake.calls[0]?.form.get('scope')).toContain('offline_access');
  });

  it('非 OAuth 预设拒绝发起登录', async () => {
    const service = new ProviderOAuthService(new MemoryVault(), {
      fetch: fakeFetch(() => ({ body: {} })).fetch,
    });
    await expect(service.start('aws-bedrock')).rejects.toMatchObject({
      code: 'invalid_argument',
    });
  });

  it('OAuth HTTP 请求设置超时信号并拒绝重定向', async () => {
    const fake = fakeFetch(() => ({ body: deviceReply }));
    const service = new ProviderOAuthService(new MemoryVault(), { fetch: fake.fetch });
    await service.start('github-copilot');
    expect(fake.calls[0]?.redirect).toBe('error');
    expect(fake.calls[0]?.signal).toBeInstanceOf(AbortSignal);
    expect(fake.calls[0]?.signal?.aborted).toBe(false);
  });
});

describe('[custom-providers/provider-oauth-token-refresh] OAuth 令牌刷新与轮换持久化', () => {
  it('过期后刷新并原位保存轮换后的 refresh token，且并发刷新合并单次请求', async () => {
    const now = 10_000_000;
    const vault = new MemoryVault();
    const credentialRef = await vault.put(
      JSON.stringify({
        kind: 'oauth',
        provider: 'xai-oauth',
        accessToken: 'old-access',
        refreshToken: 'old-refresh',
        expiresAt: now - 1_000,
        tokenUrl: 'https://auth.x.ai/oauth2/token',
        clientId: 'client-1',
        userAgent: 'agentgo/1.0',
      } satisfies OAuthCredentialRecord),
    );
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fake = fakeFetch((call) => {
      if (call.url !== 'https://auth.x.ai/oauth2/token') {
        throw new Error(`unexpected url ${call.url}`);
      }
      return {
        body: {
          access_token: 'new-access',
          refresh_token: 'new-refresh',
          expires_in: 21600,
        },
        delay: gate,
      };
    });
    const service = new ProviderOAuthService(vault, { fetch: fake.fetch, now: () => now });

    const first = service.resolveCredential(credentialRef);
    const second = service.resolveCredential(credentialRef);
    await vi.waitFor(() => expect(fake.calls.length).toBe(1));
    release();
    expect(await Promise.all([first, second])).toEqual(['new-access', 'new-access']);
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]?.form.get('grant_type')).toBe('refresh_token');
    expect(fake.calls[0]?.form.get('refresh_token')).toBe('old-refresh');
    expect(fake.calls[0]?.form.get('client_id')).toBe('client-1');

    const stored = JSON.parse((await vault.get(credentialRef)) ?? '{}') as OAuthCredentialRecord;
    expect(stored.accessToken).toBe('new-access');
    expect(stored.refreshToken).toBe('new-refresh');
    expect(stored.expiresAt).toBe(now + 21_600_000);

    expect(await service.resolveCredential(credentialRef)).toBe('new-access');
    expect(fake.calls).toHaveLength(1);
  });

  it('普通 API Key 原样返回，刷新失败且已过期时返回 null', async () => {
    const vault = new MemoryVault();
    const plainRef = await vault.put('sk-plain-key');
    const fake = fakeFetch(() => ({ body: { error: 'invalid_grant' }, status: 400 }));
    const service = new ProviderOAuthService(vault, { fetch: fake.fetch, now: () => 1_000_000 });
    expect(await service.resolveCredential(plainRef)).toBe('sk-plain-key');

    const expiredRef = await vault.put(
      JSON.stringify({
        kind: 'oauth',
        provider: 'xai-oauth',
        accessToken: 'expired-access',
        refreshToken: 'refresh-token',
        expiresAt: 1,
        tokenUrl: 'https://auth.x.ai/oauth2/token',
        clientId: 'client-1',
      } satisfies OAuthCredentialRecord),
    );
    expect(await service.resolveCredential(expiredRef)).toBeNull();
  });

  it('无效的 kind:oauth 记录返回 null，非 OAuth JSON 仍原样返回', async () => {
    const vault = new MemoryVault();
    const missingToken = await vault.put(
      JSON.stringify({ kind: 'oauth', provider: 'xai-oauth', refreshToken: 'secret' }),
    );
    const unknownProvider = await vault.put(
      JSON.stringify({ kind: 'oauth', provider: 'future-provider', accessToken: 'access' }),
    );
    const plainJson = await vault.put('{"apiKey":"sk-inside-json"}');
    const service = new ProviderOAuthService(vault, {
      fetch: fakeFetch(() => ({ body: {} })).fetch,
    });

    expect(await service.resolveCredential(missingToken)).toBeNull();
    expect(await service.resolveCredential(unknownProvider)).toBeNull();
    expect(await service.resolveCredential(plainJson)).toBe('{"apiKey":"sk-inside-json"}');
  });

  it('刷新响应缺少 expires_in 时清除旧的过期时间，不重复刷新', async () => {
    const now = 10_000_000;
    const vault = new MemoryVault();
    const credentialRef = await vault.put(
      JSON.stringify({
        kind: 'oauth',
        provider: 'xai-oauth',
        accessToken: 'old-access',
        refreshToken: 'old-refresh',
        expiresAt: now - 1_000,
        tokenUrl: 'https://auth.x.ai/oauth2/token',
        clientId: 'client-1',
      } satisfies OAuthCredentialRecord),
    );
    const fake = fakeFetch((call) => {
      if (call.url !== 'https://auth.x.ai/oauth2/token') {
        throw new Error(`unexpected url ${call.url}`);
      }
      return {
        body: {
          access_token: 'new-access',
          refresh_token: 'new-refresh',
        },
      };
    });
    const service = new ProviderOAuthService(vault, { fetch: fake.fetch, now: () => now });

    expect(await service.resolveCredential(credentialRef)).toBe('new-access');
    expect(fake.calls).toHaveLength(1);
    const stored = JSON.parse((await vault.get(credentialRef)) ?? '{}') as OAuthCredentialRecord;
    expect(stored.accessToken).toBe('new-access');
    expect(stored.refreshToken).toBe('new-refresh');
    expect(stored.expiresAt).toBeUndefined();

    expect(await service.resolveCredential(credentialRef)).toBe('new-access');
    expect(fake.calls).toHaveLength(1);
  });

  it('数字字符串形式的 expires_in 与 interval 在登录和刷新中都被解析', async () => {
    let now = 1_000_000;
    const vault = new MemoryVault();
    const fake = fakeFetch((call) => {
      if (call.url === 'https://github.com/login/device/code') {
        return { body: { ...deviceReply, expires_in: '900', interval: '5' } };
      }
      if (call.form.get('grant_type') === 'refresh_token') {
        return {
          body: {
            access_token: 'refreshed-access',
            refresh_token: 'refreshed-refresh',
            expires_in: '7200',
          },
        };
      }
      return {
        body: {
          access_token: 'string-expiry-access',
          refresh_token: 'string-expiry-refresh',
          expires_in: '3600',
        },
      };
    });
    const service = new ProviderOAuthService(vault, { fetch: fake.fetch, now: () => now });

    const started = await service.start('github-copilot');
    expect(started.expiresAt).toBe(now + 900_000);
    expect(started.intervalSeconds).toBe(5);
    now += 5_000;
    const authorized = await service.poll(started.loginId);
    expect(authorized.status).toBe('authorized');
    const stored = JSON.parse(
      (await vault.get(authorized.credentialRef)) ?? '{}',
    ) as OAuthCredentialRecord;
    expect(stored.expiresAt).toBe(now + 3_600_000);

    now += 3_600_000;
    expect(await service.resolveCredential(authorized.credentialRef)).toBe('refreshed-access');
    const refreshed = JSON.parse(
      (await vault.get(authorized.credentialRef)) ?? '{}',
    ) as OAuthCredentialRecord;
    expect(refreshed.expiresAt).toBe(now + 7_200_000);
  });
});

describe('[custom-providers/provider-oauth-terminal-states] 设备码登录终态', () => {
  it('返回 expired / denied / failed 且不生成凭据引用', async () => {
    for (const [error, expected] of [
      ['expired_token', 'expired'],
      ['access_denied', 'denied'],
      ['invalid_grant', 'failed'],
    ] as const) {
      let now = 1_000_000;
      const vault = new MemoryVault();
      const fake = fakeFetch((call) => {
        if (call.url === 'https://github.com/login/device/code') {
          return { body: { ...deviceReply, interval: 1 } };
        }
        return { body: { error } };
      });
      const service = new ProviderOAuthService(vault, { fetch: fake.fetch, now: () => now });
      const started = await service.start('github-copilot');
      now += 1_000;
      const result = await service.poll(started.loginId);
      expect(result).toEqual({ status: expected, credentialRef: '', intervalSeconds: 0 });
      expect(await vault.get('')).toBeNull();
    }
  });

  it('未知登录标识返回 expired，设备码过期后返回 expired', async () => {
    let now = 1_000_000;
    const fake = fakeFetch(() => ({ body: deviceReply }));
    const service = new ProviderOAuthService(new MemoryVault(), {
      fetch: fake.fetch,
      now: () => now,
    });
    expect(await service.poll('missing')).toEqual({
      status: 'expired',
      credentialRef: '',
      intervalSeconds: 0,
    });
    const started = await service.start('github-copilot');
    now += 901_000;
    expect((await service.poll(started.loginId)).status).toBe('expired');
  });
});
