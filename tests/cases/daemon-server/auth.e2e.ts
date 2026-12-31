import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ConnectError } from '@connectrpc/connect';
import { serverError } from '@agentgo/client/errors';
import { LoginProvider, LoginStatus, ServerErrorCode } from '@agentgo/proto/server';
import { login, startServer, type ServerProcess } from '../../harness/index.js';

let server: ServerProcess;

beforeAll(async () => {
  server = await startServer();
});

afterAll(async () => {
  await server.stop();
});

describe('[accounts-auth] 服务端登录边界', () => {
  it('[accounts-auth/github-login-authorized] GitHub 登录、查询用户与登出撤销令牌', async () => {
    const email = `auth-${Date.now()}@example.com`;
    const { clients, token, userId } = await login(server, email);
    expect(token.length).toBeGreaterThan(32);
    const claims = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')) as {
      kind?: string;
    };
    expect(claims.kind).toBe('daemon');
    const user = await clients.auth.getUser({});
    expect(user.user?.email).toBe(email);
    expect(user.user?.id).toBe(userId);

    await clients.auth.logout({});
    let error: unknown;
    try {
      await clients.auth.getUser({});
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(ConnectError);
    expect(serverError(error)?.code).toBe(ServerErrorCode.UNAUTHENTICATED);
  });

  it('[accounts-auth/token-required] 未认证请求被拒绝', async () => {
    let error: unknown;
    try {
      await server.client().auth.getUser({});
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(ConnectError);
    expect(serverError(error)?.code).toBe(ServerErrorCode.UNAUTHENTICATED);
  });

  it('[accounts-auth/github-no-email] 无已验证邮箱也能登录并创建无邮箱用户', async () => {
    server.github.setUser({ id: 9001, login: 'no-email', name: 'No Mail', email: '' });
    const anonymous = server.client();
    const start = await anonymous.auth.login({ provider: LoginProvider.GITHUB });
    const poll = await anonymous.auth.pollLogin({ loginSessionId: start.loginSessionId });
    expect(poll.status).toBe(LoginStatus.AUTHORIZED);
    expect(poll.tokens?.accessToken.length ?? 0).toBeGreaterThan(32);
    expect(poll.user?.email ?? '').toBe('');
  });

  it('[accounts-auth/github-secrets-not-logged] 日志不包含设备码、GitHub 令牌或登录会话 ID', async () => {
    const email = `logs-${Date.now()}@example.com`;
    server.github.useEmail(email);
    const anonymous = server.client();
    const start = await anonymous.auth.login({ provider: LoginProvider.GITHUB });
    const poll = await anonymous.auth.pollLogin({ loginSessionId: start.loginSessionId });
    expect(poll.status).toBe(LoginStatus.AUTHORIZED);
    const logs = server.logs();
    expect(logs).not.toContain(server.github.deviceCode);
    expect(logs).not.toContain(server.github.accessToken);
    expect(logs).not.toContain(start.loginSessionId);
  });

  it('[accounts-auth/github-org-denied] 组织限制：非成员被拒绝，成员通过', async () => {
    const restricted = await startServer({ allowedOrg: 'acme' });
    try {
      const anonymous = restricted.client();
      restricted.github.setUser({ id: 9101, login: 'outsider', name: 'Outsider', email: `outsider-${Date.now()}@example.com` });
      restricted.github.setOrgMember(false);
      const deniedStart = await anonymous.auth.login({
        provider: LoginProvider.GITHUB,
      });
      const denied = await anonymous.auth.pollLogin({
        loginSessionId: deniedStart.loginSessionId,
      });
      expect(denied.status).toBe(LoginStatus.ORG_NOT_ALLOWED);
      expect(denied.tokens?.accessToken ?? '').toBe('');

      restricted.github.setUser({
        id: 9102,
        login: 'member',
        name: 'Member',
        email: `member-${Date.now()}@example.com`,
      });
      restricted.github.setOrgMember(true);
      const allowedStart = await anonymous.auth.login({
        provider: LoginProvider.GITHUB,
      });
      const allowed = await anonymous.auth.pollLogin({
        loginSessionId: allowedStart.loginSessionId,
      });
      expect(allowed.status).toBe(LoginStatus.AUTHORIZED);
      expect(allowed.tokens?.accessToken.length ?? 0).toBeGreaterThan(32);
    } finally {
      await restricted.stop();
    }
  });
});
