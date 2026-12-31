import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface FakeGitHubUser {
  id: number;
  login: string;
  name: string;
  email?: string;
  verified?: boolean;
}

export interface FakeGitHubOptions {
  orgMember?: boolean;
  deny?: boolean;
  expire?: boolean;
  accessToken?: string;
  deviceCode?: string;
}

/**
 * In-process GitHub OAuth App + API fake for server E2E tests.
 */
export class FakeGitHub {
  readonly deviceCode: string;
  readonly accessToken: string;
  url = '';

  private readonly server = createServer((request, response) => {
    void this.handle(request, response);
  });
  private user: FakeGitHubUser = {
    id: 1,
    login: 'octocat',
    name: 'Octo Cat',
    email: 'octocat@example.com',
    verified: true,
  };
  private readonly usersByEmail = new Map<string, FakeGitHubUser>();
  // Unique across concurrently running test files that may share a MySQL DSN.
  private nextUserId = 100_000_000 + Math.floor(Math.random() * 900_000_000);
  private orgMember: boolean;
  private deny: boolean;
  private expire: boolean;
  private pendingPolls = 0;

  constructor(options: FakeGitHubOptions = {}) {
    this.orgMember = options.orgMember ?? true;
    this.deny = options.deny ?? false;
    this.expire = options.expire ?? false;
    this.accessToken = options.accessToken ?? 'gh-access-token-sentinel';
    this.deviceCode = options.deviceCode ?? 'device-code-sentinel';
  }

  async start(): Promise<void> {
    await new Promise<void>((resolve) => {
      this.server.listen(0, '127.0.0.1', () => resolve());
    });
    const address = this.server.address() as AddressInfo;
    this.url = `http://127.0.0.1:${address.port}`;
  }

  async stop(): Promise<void> {
    await new Promise<void>((resolve) => {
      this.server.close(() => resolve());
    });
  }

  setUser(user: Partial<FakeGitHubUser>): void {
    this.user = { ...this.user, ...user };
  }

  /** Use a stable fake GitHub identity for an email (same email -> same user). */
  useEmail(email: string): FakeGitHubUser {
    const normalized = email.trim().toLowerCase();
    const existing = this.usersByEmail.get(normalized);
    if (existing !== undefined) {
      this.user = existing;
      return existing;
    }
    const login = normalized.split('@')[0]?.replace(/[^a-zA-Z0-9-]/g, '-') ?? 'user';
    const user: FakeGitHubUser = {
      id: this.nextUserId++,
      login,
      name: login,
      email: normalized,
      verified: true,
    };
    this.usersByEmail.set(normalized, user);
    this.user = user;
    return user;
  }

  setOrgMember(member: boolean): void {
    this.orgMember = member;
  }

  setDeny(deny: boolean): void {
    this.deny = deny;
  }

  setExpire(expire: boolean): void {
    this.expire = expire;
  }

  setPendingPolls(count: number): void {
    this.pendingPolls = count;
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? '/', this.url);
    if (request.method === 'POST' && url.pathname === '/login/device/code') {
      await readBody(request);
      return json(response, {
        device_code: this.deviceCode,
        user_code: 'ABCD-EFGH',
        verification_uri: 'https://github.com/login/device',
        expires_in: 900,
        interval: 5,
      });
    }
    if (request.method === 'POST' && url.pathname === '/login/oauth/access_token') {
      await readBody(request);
      if (this.deny) return json(response, { error: 'access_denied' });
      if (this.expire) return json(response, { error: 'expired_token' });
      if (this.pendingPolls > 0) {
        this.pendingPolls -= 1;
        return json(response, { error: 'authorization_pending' });
      }
      return json(response, {
        access_token: this.accessToken,
        token_type: 'bearer',
        scope: 'read:user user:email',
      });
    }
    if (request.method === 'GET' && url.pathname === '/user') {
      if (!authorized(request, this.accessToken)) return unauthorized(response);
      return json(response, {
        id: this.user.id,
        login: this.user.login,
        name: this.user.name,
      });
    }
    if (request.method === 'GET' && url.pathname === '/user/emails') {
      if (!authorized(request, this.accessToken)) return unauthorized(response);
      if (this.user.email === undefined || this.user.email.length === 0) {
        return json(response, []);
      }
      return json(response, [
        {
          email: this.user.email,
          primary: true,
          verified: this.user.verified ?? true,
        },
      ]);
    }
    const memberMatch = url.pathname.match(/^\/orgs\/([^/]+)\/members\/([^/]+)$/);
    if (request.method === 'GET' && memberMatch !== null) {
      if (!authorized(request, this.accessToken)) return unauthorized(response);
      if (!this.orgMember || memberMatch[2] !== this.user.login) {
        response.writeHead(404).end();
        return;
      }
      response.writeHead(204).end();
      return;
    }
    response.writeHead(404).end();
  }
}

function authorized(request: IncomingMessage, accessToken: string): boolean {
  return request.headers.authorization === `Bearer ${accessToken}`;
}

function unauthorized(response: ServerResponse): void {
  response.writeHead(401).end();
}

function json(response: ServerResponse, body: unknown): void {
  response.writeHead(200, { 'content-type': 'application/json' });
  response.end(JSON.stringify(body));
}

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let body = '';
    request.setEncoding('utf8');
    request.on('data', (chunk: string) => {
      body += chunk;
    });
    request.on('end', () => resolve(body));
  });
}
