import { describe, expect, it } from 'vitest';
import {
  createNativeAuthProbe,
  type LoginCommandResult,
  type NativeAuthProbePorts,
} from './login.js';

interface FakePorts extends NativeAuthProbePorts {
  files: Map<string, string>;
  commands: Array<{ file: string; args: readonly string[]; env: NodeJS.ProcessEnv }>;
  setTime(ms: number): void;
}

function fakePorts(
  options: {
    binaries?: Record<string, string>;
    files?: Record<string, string>;
    run?: (
      file: string,
      args: readonly string[],
      env: NodeJS.ProcessEnv,
    ) => Promise<LoginCommandResult>;
  } = {},
): FakePorts {
  let now = 1_000;
  const files = new Map(Object.entries(options.files ?? {}));
  const commands: FakePorts['commands'] = [];
  const binaries = options.binaries ?? {};
  return {
    files,
    commands,
    findBinary: (binary) => binaries[binary] ?? null,
    findClaudeBinary: () => binaries.claude ?? null,
    async run(file, args, runOptions) {
      commands.push({ file, args, env: runOptions.env });
      if (options.run !== undefined) return options.run(file, args, runOptions.env);
      return { code: 0, stdout: '', stderr: '' };
    },
    async readFile(path) {
      return files.get(path) ?? null;
    },
    now: () => now,
    setTime(ms) {
      now = ms;
    },
  };
}

describe('[agents-management/login-status-probe] 登录态探测', () => {
  it('claude 以排除 user settings 的方式探测登录态', async () => {
    const ports = fakePorts({
      binaries: { claude: '/bin/claude' },
      run: async () => ({
        code: 0,
        stdout: JSON.stringify({ loggedIn: true }),
        stderr: '',
      }),
    });
    const probe = createNativeAuthProbe({
      env: { PATH: '/bin', ANTHROPIC_BASE_URL: 'https://relay.example.com' },
      home: '/home/user',
      ports,
    });
    await expect(probe.statusFor('claude')).resolves.toBe('authenticated');
    expect(ports.commands[0]?.args).toEqual([
      '--setting-sources',
      '',
      'auth',
      'status',
      '--json',
    ]);
    expect(ports.commands[0]?.env.ANTHROPIC_BASE_URL).toBeUndefined();
  });

  it('claude 未登录与未知输出', async () => {
    const loggedOut = fakePorts({
      binaries: { claude: '/bin/claude' },
      run: async () => ({
        code: 0,
        stdout: JSON.stringify({ loggedIn: false }),
        stderr: '',
      }),
    });
    await expect(
      createNativeAuthProbe({ env: {}, home: '/home/user', ports: loggedOut }).statusFor(
        'claude',
      ),
    ).resolves.toBe('unauthenticated');

    const malformed = fakePorts({
      binaries: { claude: '/bin/claude' },
      run: async () => ({ code: 0, stdout: 'not json', stderr: '' }),
    });
    await expect(
      createNativeAuthProbe({ env: {}, home: '/home/user', ports: malformed }).statusFor(
        'claude',
      ),
    ).resolves.toBe('unknown');
  });

  it('codex 解析 login status 文本', async () => {
    const inPorts = fakePorts({
      binaries: { codex: '/bin/codex' },
      run: async () => ({ code: 0, stdout: 'Logged in using ChatGPT', stderr: '' }),
    });
    await expect(
      createNativeAuthProbe({ env: {}, home: '/home/user', ports: inPorts }).statusFor('codex'),
    ).resolves.toBe('authenticated');

    const outPorts = fakePorts({
      binaries: { codex: '/bin/codex' },
      run: async () => ({ code: 1, stdout: 'Not logged in', stderr: '' }),
    });
    await expect(
      createNativeAuthProbe({ env: {}, home: '/home/user', ports: outPorts }).statusFor('codex'),
    ).resolves.toBe('unauthenticated');
  });

  it('kimi 读取隔离凭据文件', async () => {
    const ports = fakePorts({
      files: {
        '/home/user/.kimi-code/credentials/kimi-code.json': JSON.stringify({
          refresh_token: 'refresh',
        }),
      },
    });
    await expect(
      createNativeAuthProbe({ env: {}, home: '/home/user', ports }).statusFor('kimi'),
    ).resolves.toBe('authenticated');

    const missing = fakePorts();
    await expect(
      createNativeAuthProbe({ env: {}, home: '/home/user', ports: missing }).statusFor('kimi'),
    ).resolves.toBe('unauthenticated');
  });

  it('qwen / deepseek / opencode 凭据存在性', async () => {
    const qwen = fakePorts({
      files: {
        '/home/user/.qwen/settings.json': JSON.stringify({
          security: { auth: { selectedType: 'qwen-oauth' } },
        }),
        '/home/user/.qwen/oauth_creds.json': JSON.stringify({ refresh_token: 'refresh' }),
      },
    });
    await expect(
      createNativeAuthProbe({ env: {}, home: '/home/user', ports: qwen }).statusFor('qwen'),
    ).resolves.toBe('authenticated');

    const deepseek = fakePorts({
      files: {
        '/home/user/.dsh/.credentials.yaml': 'refs:\n  DEEPSEEK_API_KEY: secret\n',
      },
    });
    await expect(
      createNativeAuthProbe({ env: {}, home: '/home/user', ports: deepseek }).statusFor(
        'deepseek',
      ),
    ).resolves.toBe('authenticated');

    const opencode = fakePorts({
      files: {
        '/home/user/.local/share/opencode/auth.json': JSON.stringify({
          openai: { type: 'api' },
        }),
      },
    });
    await expect(
      createNativeAuthProbe({ env: {}, home: '/home/user', ports: opencode }).statusFor(
        'opencode',
      ),
    ).resolves.toBe('authenticated');
  });

  it('二进制缺失、探测异常与关闭开关均返回 unknown', async () => {
    const missing = fakePorts();
    await expect(
      createNativeAuthProbe({ env: {}, home: '/home/user', ports: missing }).statusFor(
        'claude',
      ),
    ).resolves.toBe('unknown');

    const failing = fakePorts({
      binaries: { claude: '/bin/claude' },
      run: async () => {
        throw new Error('probe failed');
      },
    });
    await expect(
      createNativeAuthProbe({ env: {}, home: '/home/user', ports: failing }).statusFor(
        'claude',
      ),
    ).resolves.toBe('unknown');

    const disabled = fakePorts({ binaries: { claude: '/bin/claude' } });
    await expect(
      createNativeAuthProbe({
        env: { AGENTGO_LOGIN_PROBE: 'off' },
        home: '/home/user',
        ports: disabled,
      }).statusFor('claude'),
    ).resolves.toBe('unknown');
    expect(disabled.commands).toHaveLength(0);
  });

  it('缓存、失效与刷新', async () => {
    let calls = 0;
    const ports = fakePorts({
      binaries: { claude: '/bin/claude' },
      run: async () => {
        calls += 1;
        return {
          code: 0,
          stdout: JSON.stringify({ loggedIn: false }),
          stderr: '',
        };
      },
    });
    const probe = createNativeAuthProbe({
      env: {},
      home: '/home/user',
      ttl: 30_000,
      ports,
    });
    await probe.statusFor('claude');
    await probe.statusFor('claude');
    expect(calls).toBe(1);

    ports.setTime(2_000_000);
    await probe.statusFor('claude');
    expect(calls).toBe(2);

    probe.invalidate('claude');
    await probe.statusFor('claude');
    expect(calls).toBe(3);

    await probe.statusFor('claude', { refresh: true });
    expect(calls).toBe(4);
  });
});
