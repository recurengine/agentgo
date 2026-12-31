import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { createServerClients, type ServerClients } from '@agentgo/client/server';
import { LoginProvider, LoginStatus } from '@agentgo/proto/server';
import { FakeGitHub } from './github.js';
import { repoRoot } from './process.js';
import { waitFor } from './wait.js';

const execFileAsync = promisify(execFile);

export interface ServerProcess {
  baseUrl: string;
  dsn: string;
  anonymous: ServerClients;
  github: FakeGitHub;
  client(token?: string): ServerClients;
  logs(): string;
  stop(): Promise<void>;
}

interface MysqlHandle {
  dsn: string;
  stop(): Promise<void>;
}

async function runDocker(args: string[], timeout = 120_000): Promise<string> {
  const { stdout } = await execFileAsync('docker', args, { timeout: timeout });
  return stdout.trim();
}

function canConnect(port: number, timeout = 1_000): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection({ host: '127.0.0.1', port });
    let settled = false;
    const finish = (connected: boolean): void => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(connected);
    };
    socket.setTimeout(timeout);
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
    socket.once('timeout', () => finish(false));
  });
}

async function startMysql(): Promise<MysqlHandle> {
  const external = process.env.AGENTGO_TEST_MYSQL_DSN;
  if (external !== undefined && external.length > 0) {
    return { dsn: external, async stop() {} };
  }
  try {
    await runDocker(['info', '--format', '{{.ServerVersion}}'], 10_000);
  } catch {
    throw new Error(
      'MySQL is required for daemon-server E2E; set AGENTGO_TEST_MYSQL_DSN or start Docker',
    );
  }
  const name = `agentgo-e2e-mysql-${process.pid}-${randomBytes(4).toString('hex')}`;
  const password = randomBytes(12).toString('hex');
  await runDocker([
    'run',
    '-d',
    '--rm',
    '--name',
    name,
    '-e',
    `MYSQL_ROOT_PASSWORD=${password}`,
    '-e',
    'MYSQL_DATABASE=agentgo',
    '-p',
    '127.0.0.1::3306',
    'mysql:8.4',
  ]);
  const stop = async (): Promise<void> => {
    await runDocker(['rm', '-f', '-v', name], 30_000).catch(() => undefined);
  };
  try {
    // mysqladmin's default ping uses the container socket, which can answer
    // before TCP/the application database is ready. Probe over TCP and run a
    // real query so the Go server never races MySQL initialization.
    await waitFor(
      async () => {
        try {
          await runDocker(
            [
              'exec',
              name,
              'mysqladmin',
              'ping',
              '-h',
              '127.0.0.1',
              '--protocol=TCP',
              '-uroot',
              `-p${password}`,
              '--silent',
            ],
            5_000,
          );
          await runDocker(
            [
              'exec',
              name,
              'mysql',
              '-h',
              '127.0.0.1',
              '--protocol=TCP',
              '-uroot',
              `-p${password}`,
              '-e',
              'SELECT 1',
              'agentgo',
            ],
            5_000,
          );
          return true;
        } catch {
          return false;
        }
      },
      { timeout: 120_000, interval: 500, description: 'mysql ready' },
    );
    const portOutput = await runDocker(['port', name, '3306/tcp']);
    const port = Number(portOutput.split(':').pop());
    if (!Number.isInteger(port) || port <= 0) throw new Error(`invalid mysql port: ${portOutput}`);
    await waitFor(
      async () => ((await canConnect(port)) ? true : null),
      { timeout: 60_000, interval: 250, description: 'mysql host port' },
    );
    return {
      dsn: `root:${password}@tcp(127.0.0.1:${port})/agentgo?charset=utf8mb4&parseTime=True&loc=Local`,
      stop,
    };
  } catch (error) {
    await stop();
    throw error;
  }
}

async function serverBinary(): Promise<string> {
  const configured = process.env.AGENTGO_SERVER_BIN;
  if (configured !== undefined && configured.length > 0) return configured;
  const binary = join(repoRoot, 'dist', 'agentgod');
  await mkdir(join(repoRoot, 'dist'), { recursive: true });
  await execFileAsync('go', ['build', '-o', binary, './cmd/server'], {
    cwd: join(repoRoot, 'apps', 'server'),
    timeout: 120_000,
  });
  return binary;
}

async function hostLanAddress(): Promise<string> {
  const { stdout } = await execFileAsync(
    process.execPath,
    [join(repoRoot, 'scripts', 'lan-ip.mjs')],
    { timeout: 10_000 },
  );
  const address = stdout.trim();
  return address.length > 0 ? address : '127.0.0.1';
}

export async function startServer(
  options: { allowedOrg?: string; lan?: boolean } = {},
): Promise<ServerProcess> {
  const mysql = await startMysql();
  const binary = await serverBinary();
  const github = new FakeGitHub();
  await github.start();
  const bindHost = options.lan === true ? await hostLanAddress() : '127.0.0.1';
  const child = spawn(binary, [], {
    env: {
      ...process.env,
      AGENTGO_SERVER_DSN: mysql.dsn,
      AGENTGO_SERVER_ADDR: `${bindHost}:0`,
      AGENTGO_GITHUB_CLIENT_ID: 'test-client-id',
      AGENTGO_GITHUB_OAUTH_BASE_URL: github.url,
      AGENTGO_GITHUB_API_BASE_URL: github.url,
      ...(options.allowedOrg === undefined
        ? {}
        : { AGENTGO_GITHUB_ALLOWED_ORG: options.allowedOrg }),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    stdout += chunk;
  });
  child.stderr.on('data', (chunk: string) => {
    stderr += chunk;
  });
  let stopped = false;
  const stop = async (): Promise<void> => {
    if (stopped) return;
    stopped = true;
    child.kill('SIGTERM');
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 5_000);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
    await github.stop();
    await mysql.stop();
  };
  try {
    const address = await waitFor(
      () => {
        const match = stdout.match(/AGENTGO_SERVER_ADDR=([^\s]+)/);
        return match?.[1] ?? null;
      },
      { timeout: 30_000, interval: 50, description: 'server address' },
    );
    const baseUrl = `http://${address}`;
    await waitFor(
      async () => {
        try {
          const response = await fetch(`${baseUrl}/healthz`);
          return response.ok ? true : null;
        } catch {
          return null;
        }
      },
      { timeout: 30_000, interval: 100, description: 'server health' },
    );
    return {
      baseUrl,
      dsn: mysql.dsn,
      anonymous: createServerClients({ baseUrl }),
      github,
      client(token?: string): ServerClients {
        return createServerClients({
          baseUrl,
          ...(token === undefined ? {} : { token }),
        });
      },
      logs(): string {
        return stdout;
      },
      stop,
    };
  } catch (error) {
    await stop();
    throw new Error(
      `Go server failed to start: ${error instanceof Error ? error.message : String(error)}\n${stderr}`,
    );
  }
}

export async function login(
  server: ServerProcess,
  email: string,
): Promise<{ token: string; refreshToken: string; userId: bigint; clients: ServerClients }> {
  server.github.useEmail(email);
  const anonymous = server.client();
  const start = await anonymous.auth.login({ provider: LoginProvider.GITHUB });
  const response = await anonymous.auth.pollLogin({ loginSessionId: start.loginSessionId });
  const accessToken = response.tokens?.accessToken ?? '';
  const refreshToken = response.tokens?.refreshToken ?? '';
  if (
    response.status !== LoginStatus.AUTHORIZED ||
    accessToken.length === 0 ||
    refreshToken.length === 0 ||
    response.user === undefined
  ) {
    throw new Error(`login did not complete (status ${response.status})`);
  }
  return {
    token: accessToken,
    refreshToken,
    userId: response.user.id,
    clients: server.client(accessToken),
  };
}
