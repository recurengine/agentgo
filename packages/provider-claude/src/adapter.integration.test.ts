import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ContextBundle } from '@agentgo/core/context';
import type {
  AgentCommandQuery,
  AgentEvent,
  NativeContextRef,
  TurnAttachmentInput,
  TurnInput,
} from '@agentgo/provider';
import { ClaudeProviderAdapter } from './adapter.js';
import type {
  ClaudeQueryImpl,
  ClaudeQueryParams,
  ClaudeQueryStream,
} from './adapter.js';
import type { ClaudeMessage, ClaudeSlashCommand } from './messages.js';

const homes: string[] = [];

afterEach(async () => {
  await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })));
});

async function setup(queryImpl: ClaudeQueryImpl, sessionId = 'session-1') {
  const home = await mkdtemp(join(tmpdir(), 'agentgo-claude-'));
  homes.push(home);
  const adapter = new ClaudeProviderAdapter({ home, queryImpl });
  await adapter.openSession({ sessionId, workspacePath: home });
  return { adapter, home, sessionId };
}

function turnInput(sessionId: string, overrides: Partial<TurnInput> = {}): TurnInput {
  return {
    sessionId,
    turnId: 'turn-1',
    agentId: 'claude',
    input: 'hello',
    modelRef: { providerId: 'anthropic', modelId: 'default' },
    effort: 'medium',
    route: 'native',
    ...overrides,
  };
}

function collect(iterable: AsyncIterable<AgentEvent>) {
  const events: AgentEvent[] = [];
  const done = (async () => {
    for await (const event of iterable) events.push(event);
    return events;
  })();
  return { events, done };
}

function nativeRef(
  sessionId: string,
  nativeSessionId: string,
  workspacePath: string,
): NativeContextRef {
  return {
    logicalSessionId: sessionId,
    agentId: 'claude',
    route: 'native',
    nativeSessionId,
    kind: 'claude-jsonl',
    workspacePath,
    coveredThroughSeq: 0,
  };
}

async function waitFor(condition: () => boolean, timeout = 5_000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('waitFor timeout');
}

const happyMessages: ClaudeMessage[] = [
  { type: 'system', subtype: 'init', session_id: 'claude-session-1' },
  { type: 'assistant', message: { content: [{ type: 'text', text: 'hello ' }, { type: 'text', text: 'world' }] } },
  { type: 'result', subtype: 'success', result: 'hello world', usage: { input_tokens: 3, output_tokens: 2 } },
];

describe('[claude-adapter/stream-events] 流式事件', () => {
  it('产生 delta、usage 与 completed，且传入模型/effort', async () => {
    let captured: ClaudeQueryParams | null = null;
    const queryImpl: ClaudeQueryImpl = async function* (params) {
      captured = params;
      for (const message of happyMessages) yield message;
    };
    const { adapter, sessionId } = await setup(queryImpl);
    try {
      const events = (
        await collect(
          adapter.startTurn(
            turnInput(sessionId, {
              modelRef: { providerId: 'anthropic', modelId: 'claude-sonnet-5' },
              effort: 'high',
            }),
          ),
        ).done
      ).filter((event) => event.type !== 'native_context');
      expect(events).toEqual([
        { type: 'delta', text: 'hello ', provider: 'anthropic' },
        { type: 'delta', text: 'world', provider: 'anthropic' },
        { type: 'usage', inputTokens: 3, outputTokens: 2, requestCount: 1 },
        { type: 'completed', text: 'hello world' },
      ]);
      const params = capturedParams(captured);
      expect(params?.options.model).toBe('claude-sonnet-5');
      expect(params?.options.effort).toBe('high');
      expect(params?.options.settingSources).toEqual(['project', 'local']);
    } finally {
      await adapter.close();
    }
  });
});

describe('[claude-adapter/usage-progress] 运行中实时用量进度', () => {
  it('assistant usage 发出 usage_progress，权威 usage 仍只来自 result', async () => {
    const queryImpl: ClaudeQueryImpl = async function* () {
      yield {
        type: 'assistant',
        message: {
          id: 'msg-a',
          content: [{ type: 'text', text: 'working' }],
          usage: { input_tokens: 2, output_tokens: 4 },
        },
      } as ClaudeMessage;
      yield {
        type: 'assistant',
        message: {
          id: 'msg-a',
          content: [{ type: 'text', text: 'working' }],
          usage: { input_tokens: 2, output_tokens: 4 },
        },
      } as ClaudeMessage;
      yield {
        type: 'assistant',
        message: {
          id: 'msg-b',
          content: [{ type: 'text', text: 'done' }],
          usage: { input_tokens: 3, output_tokens: 6 },
        },
      } as ClaudeMessage;
      yield {
        type: 'result',
        subtype: 'success',
        result: 'done',
        num_turns: 2,
        usage: { input_tokens: 5, output_tokens: 10 },
      } as ClaudeMessage;
    };
    const { adapter, sessionId } = await setup(queryImpl);
    try {
      const events = (
        await collect(adapter.startTurn(turnInput(sessionId))).done
      ).filter((event) => event.type !== 'native_context');
      expect(events.filter((event) => event.type === 'usage_progress')).toEqual([
        { type: 'usage_progress', inputTokens: 2, outputTokens: 4 },
        { type: 'usage_progress', inputTokens: 3, outputTokens: 6 },
      ]);
      expect(events.filter((event) => event.type === 'usage')).toEqual([
        { type: 'usage', inputTokens: 5, outputTokens: 10, requestCount: 2 },
      ]);
    } finally {
      await adapter.close();
    }
  });

  it('thinking_tokens 估算实时转发，assistant 实际用量替换估算不重复相加', async () => {
    const queryImpl: ClaudeQueryImpl = async function* () {
      yield {
        type: 'system',
        subtype: 'thinking_tokens',
        estimated_tokens: 3,
        estimated_tokens_delta: 3,
      } as ClaudeMessage;
      yield {
        type: 'system',
        subtype: 'thinking_tokens',
        estimated_tokens: 5,
        estimated_tokens_delta: 2,
      } as ClaudeMessage;
      yield {
        type: 'assistant',
        message: {
          id: 'msg-a',
          content: [{ type: 'thinking', thinking: 'thinking' }],
          usage: { input_tokens: 10, output_tokens: 7 },
        },
      } as ClaudeMessage;
      yield {
        type: 'assistant',
        message: {
          id: 'msg-a',
          content: [{ type: 'text', text: 'done' }],
          usage: { input_tokens: 10, output_tokens: 7 },
        },
      } as ClaudeMessage;
      yield {
        type: 'result',
        subtype: 'success',
        result: 'done',
        usage: { input_tokens: 10, output_tokens: 7 },
      } as ClaudeMessage;
    };
    const { adapter, sessionId } = await setup(queryImpl);
    try {
      const events = (
        await collect(adapter.startTurn(turnInput(sessionId))).done
      ).filter((event) => event.type !== 'native_context');
      expect(events.filter((event) => event.type === 'usage_progress')).toEqual([
        { type: 'usage_progress', outputTokens: 3 },
        { type: 'usage_progress', outputTokens: 2 },
        { type: 'usage_progress', inputTokens: 10, outputTokens: 2 },
      ]);
      expect(events.filter((event) => event.type === 'usage')).toEqual([
        { type: 'usage', inputTokens: 10, outputTokens: 7, requestCount: 1 },
      ]);
    } finally {
      await adapter.close();
    }
  });

  it('assistant usage 输出为 0 时保留 thinking 估算进度', async () => {
    const queryImpl: ClaudeQueryImpl = async function* () {
      yield {
        type: 'system',
        subtype: 'thinking_tokens',
        estimated_tokens: 2,
        estimated_tokens_delta: 2,
      } as ClaudeMessage;
      yield {
        type: 'system',
        subtype: 'thinking_tokens',
        estimated_tokens: 5,
        estimated_tokens_delta: 3,
      } as ClaudeMessage;
      yield {
        type: 'assistant',
        message: {
          id: 'msg-a',
          content: [{ type: 'thinking', thinking: 'thinking' }],
          usage: { input_tokens: 10, output_tokens: 0 },
        },
      } as ClaudeMessage;
      yield {
        type: 'result',
        subtype: 'success',
        result: 'done',
        usage: { input_tokens: 10, output_tokens: 6 },
      } as ClaudeMessage;
    };
    const { adapter, sessionId } = await setup(queryImpl);
    try {
      const events = (
        await collect(adapter.startTurn(turnInput(sessionId))).done
      ).filter((event) => event.type !== 'native_context');
      expect(events.filter((event) => event.type === 'usage_progress')).toEqual([
        { type: 'usage_progress', outputTokens: 2 },
        { type: 'usage_progress', outputTokens: 3 },
        { type: 'usage_progress', inputTokens: 10, outputTokens: 0 },
      ]);
    } finally {
      await adapter.close();
    }
  });
});

describe('[claude-adapter/permission-mode] 模式映射到 permissionMode', () => {
  it('每轮使用 TurnInput.mode 对应的 permissionMode', async () => {
    const captured: Array<string | undefined> = [];
    const queryImpl: ClaudeQueryImpl = async function* (params) {
      captured.push(params.options.permissionMode);
      for (const message of happyMessages) yield message;
    };
    const { adapter, sessionId } = await setup(queryImpl);
    try {
      for (const mode of ['plan', 'auto', 'acceptEdits', 'default']) {
        await collect(adapter.startTurn(turnInput(sessionId, { mode }))).done;
      }
      expect(captured).toEqual(['plan', 'auto', 'acceptEdits', 'default']);
    } finally {
      await adapter.close();
    }
  });

  it('拒绝未声明的模式且不启动 query', async () => {
    let called = false;
    const queryImpl: ClaudeQueryImpl = async function* () {
      called = true;
      for (const message of happyMessages) yield message;
    };
    const { adapter, sessionId } = await setup(queryImpl);
    try {
      const events = await collect(
        adapter.startTurn(turnInput(sessionId, { mode: 'bypassPermissions' })),
      ).done;
      expect(events).toEqual([
        {
          type: 'error',
          message: 'mode not supported: bypassPermissions',
          code: 'invalid_mode',
        },
      ]);
      expect(called).toBe(false);
    } finally {
      await adapter.close();
    }
  });
});

describe('[claude-adapter/permission-bridge] 权限桥', () => {
  it('允许后继续，拒绝后不执行', async () => {
    const queryImpl: ClaudeQueryImpl = async function* (params) {
      const decision = await params.options.canUseTool?.(
        'Bash',
        { command: 'echo hi' },
        { signal: new AbortController().signal, toolUseID: 'tool-1', requestId: 'request-1' },
      );
      yield {
        type: 'result',
        subtype: decision?.behavior === 'allow' ? 'success' : 'error_during_execution',
        is_error: decision?.behavior !== 'allow',
        result: 'done',
        usage: { input_tokens: 1, output_tokens: 1 },
      };
    };
    const { adapter, sessionId } = await setup(queryImpl);
    try {
      const { events, done } = collect(adapter.startTurn(turnInput(sessionId)));
      await waitFor(() => events.some((event) => event.type === 'permission_request'));
      const request = events.find((event) => event.type === 'permission_request');
      if (request?.type === 'permission_request') {
        await adapter.respondPermission(request.requestId, true);
      }
      const all = await done;
      expect(all.some((event) => event.type === 'completed')).toBe(true);
    } finally {
      await adapter.close();
    }
  });
});

describe('[claude-adapter/gateway-route] gateway 环境', () => {
  it('只注入网关 URL 与短期令牌', async () => {
    let captured: ClaudeQueryParams | null = null;
    const queryImpl: ClaudeQueryImpl = async function* (params) {
      captured = params;
      yield { type: 'result', subtype: 'success', result: 'ok', usage: { input_tokens: 0, output_tokens: 0 } };
    };
    const { adapter, sessionId } = await setup(queryImpl);
    try {
      await collect(
        adapter.startTurn(
          turnInput(sessionId, {
            route: 'gateway',
            gateway: {
              url: 'http://127.0.0.1:7777',
              token: 'gateway-token',
              inboundProtocol: 'anthropic_messages',
            },
          }),
        ),
      ).done;
      const params = capturedParams(captured);
      expect(params?.options.env?.ANTHROPIC_BASE_URL).toBe('http://127.0.0.1:7777');
      expect(params?.options.env?.ANTHROPIC_AUTH_TOKEN).toBe('gateway-token');
      expect(params?.options.env?.ANTHROPIC_API_KEY).toBeUndefined();
    } finally {
      await adapter.close();
    }
  });
});

describe('[claude-adapter/resume] resume', () => {
  it('第二个 turn 携带会话 id', async () => {
    const captures: ClaudeQueryParams[] = [];
    const queryImpl: ClaudeQueryImpl = async function* (params) {
      captures.push(params);
      yield { type: 'system', subtype: 'init', session_id: 'claude-session-9' };
      yield { type: 'result', subtype: 'success', result: 'ok', usage: { input_tokens: 0, output_tokens: 0 } };
    };
    const { adapter, sessionId, home } = await setup(queryImpl);
    try {
      await collect(adapter.startTurn(turnInput(sessionId))).done;
      await collect(
        adapter.startTurn(
          turnInput(sessionId, {
            turnId: 'turn-2',
            nativeContext: nativeRef(sessionId, 'claude-session-9', home),
          }),
        ),
      ).done;
      expect(captures[0]?.options.resume).toBeUndefined();
      expect(captures[1]?.options.resume).toBe('claude-session-9');
    } finally {
      await adapter.close();
    }
  });
});

describe('[claude-adapter/gateway-token-rotation] gateway 令牌轮换', () => {
  it('token 变化后仍使用 ledger ref resume', async () => {
    const captures: ClaudeQueryParams[] = [];
    const queryImpl: ClaudeQueryImpl = async function* (params) {
      captures.push(params);
      yield { type: 'system', subtype: 'init', session_id: 'claude-gw-1' };
      yield {
        type: 'result',
        subtype: 'success',
        result: 'ok',
        usage: { input_tokens: 0, output_tokens: 0 },
      };
    };
    const { adapter, sessionId, home } = await setup(queryImpl);
    const ref = nativeRef(sessionId, 'claude-gw-1', home);
    const gateway = (token: string) => ({
      url: 'http://127.0.0.1:7777',
      token,
      inboundProtocol: 'anthropic_messages' as const,
    });
    try {
      await collect(
        adapter.startTurn(
          turnInput(sessionId, {
            route: 'gateway',
            gateway: gateway('token-1'),
            nativeContext: ref,
          }),
        ),
      ).done;
      await collect(
        adapter.startTurn(
          turnInput(sessionId, {
            turnId: 'turn-2',
            route: 'gateway',
            gateway: gateway('token-2'),
            nativeContext: ref,
          }),
        ),
      ).done;
      expect(captures[0]?.options.resume).toBe('claude-gw-1');
      expect(captures[1]?.options.resume).toBe('claude-gw-1');
      expect(captures[0]?.options.env?.ANTHROPIC_AUTH_TOKEN).toBe('token-1');
      expect(captures[1]?.options.env?.ANTHROPIC_AUTH_TOKEN).toBe('token-2');
    } finally {
      await adapter.close();
    }
  });
});

describe('[claude-adapter/native-tail] 原生 JSONL', () => {
  it('不传 sessionStore，声明 native-tail 并保留 persistSession', async () => {
    let captured: ClaudeQueryParams | null = null;
    const queryImpl: ClaudeQueryImpl = async function* (params) {
      captured = params;
      yield { type: 'result', subtype: 'success', result: 'ok' } as ClaudeMessage;
    };
    const { adapter, sessionId } = await setup(queryImpl);
    try {
      expect(adapter.transcriptSource()).toBe('native-tail');
      await collect(adapter.startTurn(turnInput(sessionId))).done;
      const options = (capturedParams(captured))?.options;
      expect(options?.sessionStore).toBeUndefined();
      expect(options?.persistSession).toBe(true);
    } finally {
      await adapter.close();
    }
  });
});

describe('[claude-adapter/native-resume-store] 从原生引用恢复', () => {
  it('Daemon 传入的 nativeContext 引用每轮生效', async () => {
    const captures: ClaudeQueryParams[] = [];
    const queryImpl: ClaudeQueryImpl = async function* (params) {
      captures.push(params);
      yield { type: 'system', subtype: 'init', session_id: 'claude-session-9' };
      yield { type: 'result', subtype: 'success', result: 'ok', usage: { input_tokens: 0, output_tokens: 0 } };
    };
    const { adapter, sessionId, home } = await setup(queryImpl);
    try {
      await collect(
        adapter.startTurn(
          turnInput(sessionId, {
            turnId: 'turn-1',
            nativeContext: nativeRef(sessionId, 'daemon-ref', home),
          }),
        ),
      ).done;
      await collect(
        adapter.startTurn(
          turnInput(sessionId, {
            turnId: 'turn-2',
            nativeContext: nativeRef(sessionId, 'daemon-ref-2', home),
          }),
        ),
      ).done;
      expect(captures[0]?.options.resume).toBe('daemon-ref');
      expect(captures[1]?.options.resume).toBe('daemon-ref-2');
    } finally {
      await adapter.close();
    }
  });
});

describe('[claude-adapter/interrupt-cleanup] 中断', () => {
  it('中断后 turn 结束', async () => {
    const queryImpl: ClaudeQueryImpl = async function* () {
      await new Promise(() => undefined);
      yield { type: 'result', subtype: 'success', result: '', usage: {} };
    };
    const { adapter, sessionId } = await setup(queryImpl);
    try {
      const { done } = collect(adapter.startTurn(turnInput(sessionId)));
      await new Promise((resolve) => setTimeout(resolve, 20));
      await adapter.interrupt();
      await Promise.race([
        done,
        new Promise((_, reject) => setTimeout(() => reject(new Error('interrupt timeout')), 2_000)),
      ]);
    } finally {
      await adapter.close();
    }
  });
});

describe('[claude-adapter/error-mapping] 错误', () => {
  it('错误 result 映射为稳定错误码', async () => {
    const queryImpl: ClaudeQueryImpl = async function* () {
      yield {
        type: 'result',
        subtype: 'error_during_execution',
        is_error: true,
        errors: ['authentication failed'],
      };
    };
    const { adapter, sessionId } = await setup(queryImpl);
    try {
      const events = await collect(adapter.startTurn(turnInput(sessionId))).done;
      expect(events.at(-1)).toMatchObject({
        type: 'error',
        code: 'error_during_execution',
      });
    } finally {
      await adapter.close();
    }
  });
});

describe('[claude-adapter/native-route] 本机 Claude Code 可执行文件', () => {
  it('把 claudeExecutable 映射为 pathToClaudeCodeExecutable', async () => {
    let captured: ClaudeQueryParams | null = null;
    const queryImpl: ClaudeQueryImpl = async function* (params) {
      captured = params;
      yield { type: 'result', subtype: 'success', result: 'ok' } as ClaudeMessage;
    };
    const home = await mkdtemp(join(tmpdir(), 'agentgo-claude-executable-'));
    homes.push(home);
    const adapter = new ClaudeProviderAdapter({
      home,
      queryImpl,
      claudeExecutable: '/usr/local/bin/claude',
    });
    await adapter.openSession({ sessionId: 'session-executable', workspacePath: home });
    try {
      await collect(adapter.startTurn(turnInput('session-executable'))).done;
      const options = (capturedParams(captured))?.options;
      expect(options?.pathToClaudeCodeExecutable).toBe('/usr/local/bin/claude');
    } finally {
      await adapter.close();
    }
  });

  it('未提供时交给 SDK 受管二进制兜底', async () => {
    let captured: ClaudeQueryParams | null = null;
    const queryImpl: ClaudeQueryImpl = async function* (params) {
      captured = params;
      yield { type: 'result', subtype: 'success', result: 'ok' } as ClaudeMessage;
    };
    const { adapter, sessionId } = await setup(queryImpl);
    try {
      await collect(adapter.startTurn(turnInput(sessionId))).done;
      const options = (capturedParams(captured))?.options;
      expect(options?.pathToClaudeCodeExecutable).toBeUndefined();
    } finally {
      await adapter.close();
    }
  });
});

function commandQuery(
  overrides: Partial<AgentCommandQuery> = {},
): AgentCommandQuery {
  return {
    modelRef: { providerId: 'anthropic', modelId: 'default' },
    effort: 'medium',
    ...overrides,
  };
}

function probeStream(options: {
  commands?: ClaudeSlashCommand[];
  error?: Error;
  hang?: boolean;
  onClose?: () => void;
  onIterate?: () => void;
}): ClaudeQueryStream {
  return {
    [Symbol.asyncIterator]() {
      options.onIterate?.();
      return {
        next: () => Promise.resolve({ done: true, value: undefined }),
      };
    },
    supportedCommands: async () => {
      if (options.error !== undefined) throw options.error;
      if (options.hang === true) return new Promise<never>(() => undefined);
      return options.commands ?? [];
    },
    close: () => options.onClose?.(),
  };
}

describe('[claude-adapter/commands-probe] 命令探测', () => {
  it('calls supportedCommands without producing a turn', async () => {
    let closed = false;
    let iterated = false;
    let captured: ClaudeQueryParams | null = null;
    const queryImpl: ClaudeQueryImpl = (params) => {
      captured = params;
      return probeStream({
        commands: [
          {
            name: '/review',
            description: 'Review changes',
            argumentHint: '<path>',
            aliases: ['rv'],
            builtin: true,
          },
          { name: 'test' },
        ],
        onClose: () => {
          closed = true;
        },
        onIterate: () => {
          iterated = true;
        },
      });
    };
    const { adapter } = await setup(queryImpl);
    try {
      const result = await adapter.listCommands(commandQuery());
      expect(result).toEqual({
        commands: [
          {
            name: 'review',
            description: 'Review changes',
            argumentHint: '<path>',
            aliases: ['rv'],
            builtin: true,
            source: 'claude',
          },
          { name: 'test', description: '', source: 'claude' },
        ],
        state: 'ready',
      });
      expect(closed).toBe(true);
      expect(iterated).toBe(false);
      const params = capturedParams(captured);
      expect(params?.options.persistSession).toBe(false);
      expect(params?.options.permissionMode).toBe('default');
      expect(typeof params?.options.cwd).toBe('string');
    } finally {
      await adapter.close();
    }
  });

  it('reuses the cache within the TTL and supports refresh', async () => {
    let probes = 0;
    const queryImpl: ClaudeQueryImpl = () =>
      probeStream({
        commands: [{ name: 'test', description: 'Run tests' }],
        onIterate: () => undefined,
        onClose: () => {
          probes += 1;
        },
      });
    const { adapter } = await setup(queryImpl);
    try {
      await adapter.listCommands(commandQuery());
      await adapter.listCommands(commandQuery());
      expect(probes).toBe(1);
      await adapter.listCommands(commandQuery({ refresh: true }));
      expect(probes).toBe(2);
    } finally {
      await adapter.close();
    }
  });

  it('serves the cache in cachedOnly mode without probing', async () => {
    let probes = 0;
    const queryImpl: ClaudeQueryImpl = () =>
      probeStream({
        commands: [{ name: 'test', description: 'Run tests' }],
        onClose: () => {
          probes += 1;
        },
      });
    const { adapter } = await setup(queryImpl);
    try {
      await adapter.listCommands(commandQuery());
      const result = await adapter.listCommands(commandQuery({ cachedOnly: true }));
      expect(result.state).toBe('ready');
      expect(result.commands.map((command) => command.name)).toEqual(['test']);
      expect(probes).toBe(1);
    } finally {
      await adapter.close();
    }
  });

  it('updates the cache from system/init and commands_changed', async () => {
    const queryImpl: ClaudeQueryImpl = async function* () {
      yield {
        type: 'system',
        subtype: 'init',
        session_id: 'claude-session-1',
        slash_commands: ['review', 'status', 'test'],
        terminal_slash_commands: ['status'],
      } satisfies ClaudeMessage;
      yield {
        type: 'system',
        subtype: 'commands_changed',
        session_id: 'claude-session-1',
        commands: [
          { name: 'review', description: 'Review changes' },
          { name: 'status', description: 'Terminal only' },
          { name: 'test', description: 'Run tests', argumentHint: '[filter]' },
        ],
      } satisfies ClaudeMessage;
      yield {
        type: 'result',
        subtype: 'success',
        result: 'ok',
      } satisfies ClaudeMessage;
    };
    const { adapter, sessionId } = await setup(queryImpl);
    try {
      await collect(adapter.startTurn(turnInput(sessionId))).done;
      const result = await adapter.listCommands(commandQuery({ cachedOnly: true }));
      expect(result.state).toBe('ready');
      expect(result.commands).toEqual([
        { name: 'review', description: 'Review changes', source: 'claude' },
        {
          name: 'test',
          description: 'Run tests',
          argumentHint: '[filter]',
          source: 'claude',
        },
      ]);
    } finally {
      await adapter.close();
    }
  });

  it('drops terminal-bound names when only init is available', async () => {
    const queryImpl: ClaudeQueryImpl = async function* () {
      yield {
        type: 'system',
        subtype: 'init',
        session_id: 'claude-session-2',
        slash_commands: ['review', 'status'],
        terminal_slash_commands: ['status'],
      } satisfies ClaudeMessage;
      yield { type: 'result', subtype: 'success', result: 'ok' } satisfies ClaudeMessage;
    };
    const home = await mkdtemp(join(tmpdir(), 'agentgo-claude-'));
    homes.push(home);
    const adapter = new ClaudeProviderAdapter({ home, queryImpl });
    await adapter.openSession({ sessionId: 'session-2', workspacePath: home });
    try {
      await collect(adapter.startTurn(turnInput('session-2'))).done;
      const result = await adapter.listCommands(commandQuery({ cachedOnly: true }));
      expect(result.commands.map((command) => command.name)).toEqual(['review']);
    } finally {
      await adapter.close();
    }
  });

  it('classifies unauthenticated and timeout failures', async () => {
    const unauthorized = await setup(() =>
      probeStream({ error: new Error('login required') }),
    );
    try {
      expect(await unauthorized.adapter.listCommands(commandQuery())).toMatchObject({
        state: 'error',
        code: 'unauthenticated',
      });
    } finally {
      await unauthorized.adapter.close();
    }

    const home = await mkdtemp(join(tmpdir(), 'agentgo-claude-'));
    homes.push(home);
    const timed = new ClaudeProviderAdapter({
      home,
      commandProbeTimeout: 10,
      queryImpl: () => probeStream({ hang: true }),
    });
    await timed.openSession({ sessionId: 'session-timeout', workspacePath: home });
    try {
      expect(await timed.listCommands(commandQuery())).toMatchObject({
        state: 'error',
        code: 'timeout',
      });
    } finally {
      await timed.close();
    }
  });

  it('honors AGENTGO_COMMAND_PROBE=off', async () => {
    const home = await mkdtemp(join(tmpdir(), 'agentgo-claude-'));
    homes.push(home);
    let probes = 0;
    const adapter = new ClaudeProviderAdapter({
      home,
      baseEnv: { ...process.env, AGENTGO_COMMAND_PROBE: 'off' },
      queryImpl: () => {
        probes += 1;
        return probeStream({ commands: [{ name: 'test', description: '' }] });
      },
    });
    await adapter.openSession({ sessionId: 'session-off', workspacePath: home });
    try {
      expect(await adapter.listCommands(commandQuery())).toMatchObject({
        state: 'unavailable',
        code: 'probe_disabled',
      });
      expect(probes).toBe(0);
    } finally {
      await adapter.close();
    }
  });
});

describe('[claude-agent-adapter/commands-gateway-no-token] 缺少网关凭据', () => {
  it('skips active probing without gateway credentials', async () => {
    let probes = 0;
    const queryImpl: ClaudeQueryImpl = () => {
      probes += 1;
      return probeStream({ commands: [{ name: 'test', description: '' }] });
    };
    const { adapter } = await setup(queryImpl);
    try {
      expect(await adapter.listCommands(commandQuery({ route: 'gateway' }))).toEqual({
        commands: [],
        state: 'unavailable',
        code: 'probe_requires_turn',
      });
      expect(probes).toBe(0);
    } finally {
      await adapter.close();
    }
  });
});

describe('[claude-agent-adapter/commands-probe-gateway] 网关环境探测', () => {
  it('uses the gateway environment and returns the catalog', async () => {
    let probes = 0;
    let captured: ClaudeQueryParams | null = null;
    const queryImpl: ClaudeQueryImpl = (params) => {
      probes += 1;
      captured = params;
      return probeStream({
        commands: [{ name: 'review', description: 'Review changes' }],
      });
    };
    const { adapter, home, sessionId } = await setup(queryImpl);
    try {
      const result = await adapter.listCommands(
        commandQuery({
          route: 'gateway',
          gateway: {
            url: 'http://127.0.0.1:9',
            token: 'probe-token',
            inboundProtocol: 'anthropic_messages',
          },
        }),
      );
      expect(result.state).toBe('ready');
      expect(result.commands.map((command) => command.name)).toEqual(['review']);
      expect(probes).toBe(1);
      const env = (capturedParams(captured))?.options.env as Record<string, string>;
      expect(env.ANTHROPIC_BASE_URL).toBe('http://127.0.0.1:9');
      expect(env.ANTHROPIC_AUTH_TOKEN).toBe('probe-token');
      expect(env.CLAUDE_CONFIG_DIR).toBe(
        join(home, 'agents', 'claude', sessionId, 'gateway'),
      );
      expect(JSON.stringify(result)).not.toContain('probe-token');
    } finally {
      await adapter.close();
    }
  });
});

describe('[claude-agent-adapter/commands-probe-settled-before-turn] 探测先于 turn 收敛', () => {
  it('aborts and waits for an in-flight probe before starting a turn', async () => {
    let probeClosed = false;
    let turnStarted = false;
    const home = await mkdtemp(join(tmpdir(), 'agentgo-claude-'));
    homes.push(home);
    const queryImpl: ClaudeQueryImpl = (params) => {
      if (params.options.persistSession === false) {
        return probeStream({
          hang: true,
          onClose: () => {
            probeClosed = true;
          },
        });
      }
      turnStarted = true;
      const stream = (async function* () {
        yield { type: 'result', subtype: 'success', result: 'ok' } satisfies ClaudeMessage;
      })();
      return stream as ClaudeQueryStream;
    };
    const adapter = new ClaudeProviderAdapter({
      home,
      queryImpl,
      commandProbeTimeout: 10,
    });
    await adapter.openSession({ sessionId: 'session-settle', workspacePath: home });
    try {
      const probe = adapter.listCommands(commandQuery());
      await new Promise((resolve) => setTimeout(resolve, 5));
      const events = await collect(adapter.startTurn(turnInput('session-settle'))).done;
      expect(probeClosed).toBe(true);
      expect(turnStarted).toBe(true);
      expect(events.some((event) => event.type === 'completed')).toBe(true);
      await probe;
    } finally {
      await adapter.close();
    }
  });
});

describe('[claude-agent-adapter/commands-turn-cache] turn 内补全命令描述', () => {
  it('fills descriptions from supportedCommands during a turn', async () => {
    const queryImpl: ClaudeQueryImpl = () => {
      const stream = (async function* () {
        yield {
          type: 'system',
          subtype: 'init',
          session_id: 'claude-session-1',
          slash_commands: ['review'],
        } satisfies ClaudeMessage;
        yield { type: 'result', subtype: 'success', result: 'ok' } satisfies ClaudeMessage;
      })();
      return Object.assign(stream, {
        supportedCommands: async () => [
          { name: 'review', description: 'Review changes', argumentHint: '<path>' },
        ],
        close: () => undefined,
      });
    };
    const { adapter, sessionId } = await setup(queryImpl);
    try {
      await collect(adapter.startTurn(turnInput(sessionId))).done;
      const deadline = Date.now() + 1_000;
      let result = await adapter.listCommands(commandQuery({ cachedOnly: true }));
      while (
        (result.commands[0]?.description ?? '').length === 0 &&
        Date.now() < deadline
      ) {
        await new Promise((resolvePromise) => setTimeout(resolvePromise, 10));
        result = await adapter.listCommands(commandQuery({ cachedOnly: true }));
      }
      expect(result.commands).toEqual([
        {
          name: 'review',
          description: 'Review changes',
          argumentHint: '<path>',
          source: 'claude',
        },
      ]);
    } finally {
      await adapter.close();
    }
  });
});

describe('[claude-adapter/native-endpoint-override-blocked] 项目设置覆盖', () => {
  async function setupWithSettings(
    settings: Record<string, unknown>,
    queryImpl: ClaudeQueryImpl,
  ): Promise<{ adapter: ClaudeProviderAdapter; workspace: string; sessionId: string }> {
    const workspace = await mkdtemp(join(tmpdir(), 'agentgo-claude-settings-'));
    homes.push(workspace);
    await mkdir(join(workspace, '.claude'), { recursive: true });
    await writeFile(
      join(workspace, '.claude', 'settings.json'),
      JSON.stringify(settings),
      'utf8',
    );
    const adapter = new ClaudeProviderAdapter({ home: workspace, queryImpl });
    await adapter.openSession({ sessionId: 'session-settings', workspacePath: workspace });
    return { adapter, workspace, sessionId: 'session-settings' };
  }

  it('native 路由命中项目级端点覆盖时 fail-closed', async () => {
    let calls = 0;
    const queryImpl: ClaudeQueryImpl = async function* () {
      calls += 1;
      for (const message of happyMessages) yield message;
    };
    const { adapter, sessionId } = await setupWithSettings(
      { env: { ANTHROPIC_BASE_URL: 'https://relay.example.com' } },
      queryImpl,
    );
    try {
      const events = await collect(adapter.startTurn(turnInput(sessionId))).done;
      expect(calls).toBe(0);
      expect(events).toContainEqual(
        expect.objectContaining({
          type: 'error',
          code: 'agent_no_endpoint_override',
        }),
      );
    } finally {
      await adapter.close();
    }
  });

  it('gateway 路由命中项目级鉴权绕过时 fail-closed', async () => {
    let calls = 0;
    const queryImpl: ClaudeQueryImpl = async function* () {
      calls += 1;
      for (const message of happyMessages) yield message;
    };
    const { adapter, sessionId } = await setupWithSettings(
      { apiKeyHelper: '/bin/echo sk-relay' },
      queryImpl,
    );
    try {
      const events = await collect(
        adapter.startTurn(
          turnInput(sessionId, {
            route: 'gateway',
            gateway: {
              url: 'http://127.0.0.1:5555',
              token: 'gateway-token',
              inboundProtocol: 'anthropic_messages',
            },
          }),
        ),
      ).done;
      expect(calls).toBe(0);
      expect(events).toContainEqual(
        expect.objectContaining({
          type: 'error',
          code: 'agent_no_endpoint_override',
        }),
      );
    } finally {
      await adapter.close();
    }
  });
});

function deltaBundle(): ContextBundle {
  return {
    version: 1,
    mode: 'delta',
    fromSeq: 0,
    throughSeq: 1,
    targetProvider: 'anthropic',
    entries: [{ type: 'user', text: 'prior question' }],
    digest: 'delta-digest',
    bootstrap: true,
  };
}

describe('[claude-agent-adapter/command-seed-failure] 命令轮播种失败', () => {
  it('不把上下文拼进 /clear，直接返回 context_handoff_failed', async () => {
    let called = false;
    const queryImpl: ClaudeQueryImpl = async function* () {
      called = true;
      yield {
        type: 'result',
        subtype: 'success',
        result: 'unexpected',
        usage: { input_tokens: 0, output_tokens: 0 },
      };
    };
    const { adapter, sessionId, home } = await setup(queryImpl);
    try {
      const events = await collect(
        adapter.startTurn(
          turnInput(sessionId, {
            input: '/clear',
            command: true,
            nativeContext: nativeRef(sessionId, 'missing-command-session', home),
            context: deltaBundle(),
          }),
        ),
      ).done;
      expect(events).toContainEqual(
        expect.objectContaining({ type: 'error', code: 'context_handoff_failed' }),
      );
      expect(called).toBe(false);
    } finally {
      await adapter.close();
    }
  });
});

describe('[session-chat/agent-switch-handoff-empty] 空历史不播种', () => {
  it('只有切换标记时不 resume 未写出的 transcript', async () => {
    const captures: ClaudeQueryParams[] = [];
    const queryImpl: ClaudeQueryImpl = async function* (params) {
      captures.push(params);
      yield { type: 'system', subtype: 'init', session_id: 'claude-fresh-empty' };
      yield {
        type: 'result',
        subtype: 'success',
        result: 'ok',
        usage: { input_tokens: 0, output_tokens: 0 },
      };
    };
    const { adapter, sessionId } = await setup(queryImpl);
    try {
      const noteOnly: ContextBundle = {
        version: 1,
        mode: 'seed',
        fromSeq: 0,
        throughSeq: 1,
        targetProvider: 'anthropic',
        entries: [{ type: 'note', text: '[Agent switched to claude from codex]' }],
        digest: 'note-only-digest',
        bootstrap: true,
      };
      await collect(
        adapter.startTurn(turnInput(sessionId, { context: noteOnly })),
      ).done;
      expect(captures[0]?.options.resume).toBeUndefined();
      const systemPrompt = captures[0]?.options.systemPrompt;
      const append =
        typeof systemPrompt === 'object' &&
        systemPrompt !== null &&
        'append' in systemPrompt
          ? systemPrompt.append
          : undefined;
      expect(append).toContain('[Agent switched to claude from codex]');
    } finally {
      await adapter.close();
    }
  });
});

const NATIVE_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nXQAAAAASUVORK5CYII=',
  'base64',
);

async function promptContent(
  params: ClaudeQueryParams,
): Promise<Array<Record<string, unknown>>> {
  if (typeof params.prompt === 'string') {
    return [{ type: 'text', text: params.prompt }];
  }
  for await (const message of params.prompt) {
    const content = message.message.content;
    return typeof content === 'string'
      ? [{ type: 'text', text: content }]
      : (content as unknown as Array<Record<string, unknown>>);
  }
  return [];
}

function capturedParams(value: ClaudeQueryParams | null): ClaudeQueryParams {
  if (value === null) throw new Error('query was not captured');
  return value;
}

function attachment(daemonPath: string, workspacePath: string): TurnAttachmentInput {
  return {
    id: 'attachment-1',
    name: 'image.png',
    mimeType: 'image/png',
    size: NATIVE_PNG.byteLength,
    sha256: 'a'.repeat(64),
    daemonPath,
    workspacePath,
  };
}

describe('[claude-agent-adapter/native-image-block] 原生图片投递', () => {
  it('文本与 image block 放入同一条 SDK 用户消息', async () => {
    const home = await mkdtemp(join(tmpdir(), 'agentgo-claude-image-'));
    homes.push(home);
    const imagePath = join(home, 'image.png');
    await writeFile(imagePath, NATIVE_PNG);
    let captured: ClaudeQueryParams | null = null;
    const queryImpl: ClaudeQueryImpl = async function* (params) {
      captured = params;
      for (const message of happyMessages) yield message;
    };
    const { adapter, sessionId } = await setup(queryImpl);
    try {
      await collect(
        adapter.startTurn(
          turnInput(sessionId, {
            input: 'look at this',
            attachmentDelivery: 'native',
            attachments: [
              attachment(imagePath, '.agentgo/uploads/s/t/image.png'),
            ],
          }),
        ),
      ).done;
      const content = await promptContent(capturedParams(captured));
      expect(content[0]).toMatchObject({ type: 'text', text: 'look at this' });
      expect(content[1]).toMatchObject({
        type: 'image',
        source: { type: 'base64', media_type: 'image/png' },
      });
      expect(
        (content[1] as { source: { data: string } }).source.data,
      ).toBe(NATIVE_PNG.toString('base64'));
    } finally {
      await adapter.close();
    }
  });

  it('[claude-agent-adapter/image-only-turn] 纯图片只发送 image block', async () => {
    const home = await mkdtemp(join(tmpdir(), 'agentgo-claude-image-'));
    homes.push(home);
    const imagePath = join(home, 'image.png');
    await writeFile(imagePath, NATIVE_PNG);
    let captured: ClaudeQueryParams | null = null;
    const queryImpl: ClaudeQueryImpl = async function* (params) {
      captured = params;
      for (const message of happyMessages) yield message;
    };
    const { adapter, sessionId } = await setup(queryImpl);
    try {
      await collect(
        adapter.startTurn(
          turnInput(sessionId, {
            input: '',
            attachmentDelivery: 'native',
            attachments: [
              attachment(imagePath, '.agentgo/uploads/s/t/image.png'),
            ],
          }),
        ),
      ).done;
      const content = await promptContent(capturedParams(captured));
      expect(content).toHaveLength(1);
      expect(content[0]).toMatchObject({ type: 'image' });
    } finally {
      await adapter.close();
    }
  });

  it('[session-chat/document-delivery] 即使误选 native 也不会将文档编码成图片', async () => {
    const home = await mkdtemp(join(tmpdir(), 'agentgo-claude-document-'));
    homes.push(home);
    const file = join(home, 'note.txt');
    await writeFile(file, 'private note');
    let captured: ClaudeQueryParams | null = null;
    const queryImpl: ClaudeQueryImpl = async function* (params) {
      captured = params;
      for (const message of happyMessages) yield message;
    };
    const { adapter, sessionId } = await setup(queryImpl);
    try {
      await collect(
        adapter.startTurn(
          turnInput(sessionId, {
            input: 'summarize',
            attachmentDelivery: 'native',
            attachments: [{
              ...attachment(file, '.agentgo/uploads/s/t/note.txt'),
              name: 'note.txt',
              mimeType: 'text/plain',
            }],
          }),
        ),
      ).done;
      const content = await promptContent(capturedParams(captured));
      expect(content).toEqual([{ type: 'text', text: expect.stringContaining('.agentgo/uploads/s/t/note.txt') }]);
      expect(content[0]?.text).not.toContain(file);
    } finally {
      await adapter.close();
    }
  });

  it.each([100 * 1024 * 1024, 1])('误选 native 时超限或大小不符的图片改走路径 (%i)', async (size) => {
    const home = await mkdtemp(join(tmpdir(), 'agentgo-claude-image-'));
    homes.push(home);
    const imagePath = join(home, 'image.png');
    await writeFile(imagePath, NATIVE_PNG);
    let captured: ClaudeQueryParams | null = null;
    const queryImpl: ClaudeQueryImpl = async function* (params) {
      captured = params;
      for (const message of happyMessages) yield message;
    };
    const { adapter, sessionId } = await setup(queryImpl);
    try {
      const file = { ...attachment(imagePath, '.agentgo/uploads/s/t/image.png'), size };
      await collect(adapter.startTurn(turnInput(sessionId, {
        input: 'inspect',
        attachmentDelivery: 'native',
        attachments: [file],
      }))).done;
      expect(await promptContent(capturedParams(captured))).toEqual([
        { type: 'text', text: expect.stringContaining(file.workspacePath) },
      ]);
    } finally {
      await adapter.close();
    }
  });

  it('[claude-agent-adapter/native-image-fallback] 读取失败降级为路径提示', async () => {
    const home = await mkdtemp(join(tmpdir(), 'agentgo-claude-image-'));
    homes.push(home);
    let captured: ClaudeQueryParams | null = null;
    const queryImpl: ClaudeQueryImpl = async function* (params) {
      captured = params;
      for (const message of happyMessages) yield message;
    };
    const { adapter, sessionId } = await setup(queryImpl);
    try {
      await collect(
        adapter.startTurn(
          turnInput(sessionId, {
            input: 'look',
            attachmentDelivery: 'native',
            attachments: [
              attachment(join(home, 'missing.png'), '.agentgo/uploads/s/t/image.png'),
            ],
          }),
        ),
      ).done;
      const content = await promptContent(capturedParams(captured));
      expect(content[0]).toMatchObject({ type: 'text' });
      expect((content[0] as { text: string }).text).toContain(
        '.agentgo/uploads/s/t/image.png',
      );
    } finally {
      await adapter.close();
    }
  });

  it('[claude-agent-adapter/image-resume-preserved] resume 与权限选项保持不变', async () => {
    const home = await mkdtemp(join(tmpdir(), 'agentgo-claude-image-'));
    homes.push(home);
    const imagePath = join(home, 'image.png');
    await writeFile(imagePath, NATIVE_PNG);
    let captured: ClaudeQueryParams | null = null;
    const queryImpl: ClaudeQueryImpl = async function* (params) {
      captured = params;
      for (const message of happyMessages) yield message;
    };
    const { adapter, sessionId } = await setup(queryImpl);
    try {
      await collect(
        adapter.startTurn(
          turnInput(sessionId, {
            input: 'look',
            attachmentDelivery: 'native',
            attachments: [
              attachment(imagePath, '.agentgo/uploads/s/t/image.png'),
            ],
            nativeContext: nativeRef(sessionId, 'native-image-session', home),
            mode: 'plan',
          }),
        ),
      ).done;
      const params = capturedParams(captured);
      expect(params.options.resume).toBe('native-image-session');
      expect(params.options.permissionMode).toBe('plan');
    } finally {
      await adapter.close();
    }
  });
});

describe('[claude-agent-adapter/native-session-rotation] session id 轮换上报', () => {
  it('CLI 报告新 id 时补发 native_context bound', async () => {
    const ids = ['claude-rotate-1', 'claude-rotate-2'];
    let index = 0;
    const queryImpl: ClaudeQueryImpl = async function* () {
      yield { type: 'system', subtype: 'init', session_id: ids[index++] };
      yield {
        type: 'result',
        subtype: 'success',
        result: 'ok',
        usage: { input_tokens: 0, output_tokens: 0 },
      };
    };
    const { adapter, sessionId, home } = await setup(queryImpl);
    try {
      await collect(adapter.startTurn(turnInput(sessionId))).done;
      const events = await collect(
        adapter.startTurn(
          turnInput(sessionId, {
            turnId: 'turn-2',
            nativeContext: nativeRef(sessionId, 'claude-rotate-1', home),
          }),
        ),
      ).done;
      const refs = events
        .filter((event) => event.type === 'native_context')
        .map((event) => (event as { ref?: { nativeSessionId?: string } }).ref?.nativeSessionId);
      expect(refs).toContain('claude-rotate-1');
      expect(refs).toContain('claude-rotate-2');
    } finally {
      await adapter.close();
    }
  });
});

describe('[provider-adapters/descriptor-steering-delivery] Claude 运行中追加输入', () => {
  it('[claude-agent-adapter/steering-streaming-input] 追加消息进入同一 turn 的输入流', async () => {
    let captured: ClaudeQueryParams | null = null;
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    const queryImpl: ClaudeQueryImpl = async function* (params) {
      captured = params;
      await blocked;
      for (const message of happyMessages) yield message;
    };
    const { adapter, sessionId } = await setup(queryImpl);
    try {
      expect(adapter.describe().capabilities.steering).toBe(true);
      const run = collect(adapter.startTurn(turnInput(sessionId)));
      await waitFor(() => captured !== null);

      await adapter.steer({
        sessionId,
        turnId: 'turn-1',
        clientMessageId: 'msg-1',
        input: 'stop',
      });

      const prompt = capturedParams(captured).prompt as AsyncIterable<{
        message: { role: string; content: unknown };
        priority?: string;
      }>;
      const iterator = prompt[Symbol.asyncIterator]();
      const initial = await iterator.next();
      expect(initial.value.message).toEqual({ role: 'user', content: 'hello' });
      const steered = await iterator.next();
      expect(steered.value).toMatchObject({
        message: { role: 'user', content: 'stop' },
        priority: 'next',
      });

      release();
      await run.done;
      await expect(
        adapter.steer({
          sessionId,
          turnId: 'turn-1',
          clientMessageId: 'msg-2',
          input: 'too late',
        }),
      ).rejects.toThrow('no active turn to steer');
    } finally {
      await adapter.close();
    }
  });

  it('[claude-agent-adapter/queued-turn-count] 有排队用户轮次时不结束 turn', async () => {
    const queryImpl: ClaudeQueryImpl = async function* () {
      yield {
        type: 'assistant',
        message: { content: [{ type: 'text', text: 'first' }] },
      } as ClaudeMessage;
      yield {
        type: 'result',
        subtype: 'success',
        result: 'first',
        usage: { input_tokens: 1, output_tokens: 1 },
        queued_turn_count: 1,
      } satisfies ClaudeMessage;
      yield {
        type: 'assistant',
        message: { content: [{ type: 'text', text: 'second' }] },
      } as ClaudeMessage;
      yield {
        type: 'result',
        subtype: 'success',
        result: 'second',
        usage: { input_tokens: 2, output_tokens: 2 },
        queued_turn_count: 0,
      } satisfies ClaudeMessage;
    };
    const { adapter, sessionId } = await setup(queryImpl);
    try {
      const events = (await collect(adapter.startTurn(turnInput(sessionId))).done).filter(
        (event) => event.type !== 'native_context',
      );
      expect(events).toEqual([
        { type: 'delta', text: 'first', provider: 'anthropic' },
        { type: 'usage', inputTokens: 1, outputTokens: 1, requestCount: 1 },
        { type: 'delta', text: 'second', provider: 'anthropic' },
        { type: 'usage', inputTokens: 2, outputTokens: 2, requestCount: 1 },
        { type: 'completed', text: 'second' },
      ]);
    } finally {
      await adapter.close();
    }
  });

  it('[claude-agent-adapter/steering-intermediate-error] 中间轮错误不提前终止', async () => {
    const queryImpl: ClaudeQueryImpl = async function* () {
      yield {
        type: 'result',
        subtype: 'error_during_execution',
        is_error: true,
        errors: ['temporary failure'],
        usage: { input_tokens: 1, output_tokens: 1 },
        queued_turn_count: 1,
      } satisfies ClaudeMessage;
      yield {
        type: 'assistant',
        message: { content: [{ type: 'text', text: 'recovered' }] },
      } as ClaudeMessage;
      yield {
        type: 'result',
        subtype: 'success',
        result: 'recovered',
        usage: { input_tokens: 2, output_tokens: 2 },
        queued_turn_count: 0,
      } satisfies ClaudeMessage;
    };
    const { adapter, sessionId } = await setup(queryImpl);
    try {
      const events = (await collect(adapter.startTurn(turnInput(sessionId))).done).filter(
        (event) => event.type !== 'native_context',
      );
      expect(events).toEqual([
        { type: 'usage', inputTokens: 1, outputTokens: 1, requestCount: 1 },
        { type: 'delta', text: 'recovered', provider: 'anthropic' },
        { type: 'usage', inputTokens: 2, outputTokens: 2, requestCount: 1 },
        { type: 'completed', text: 'recovered' },
      ]);
    } finally {
      await adapter.close();
    }
  });

  it('[claude-agent-adapter/steering-queued-turn] 结果队列未排空时保持 turn 打开', async () => {
    let captured: ClaudeQueryParams | null = null;
    let releaseSteer!: () => void;
    const steerReady = new Promise<void>((resolve) => {
      releaseSteer = resolve;
    });
    let initialConsumed!: () => void;
    const initialReady = new Promise<void>((resolve) => {
      initialConsumed = resolve;
    });

    const queryImpl: ClaudeQueryImpl = async function* (params) {
      captured = params;
      const iterator = (
        params.prompt as AsyncIterable<{
          uuid?: string;
          message: { content: unknown };
        }>
      )[Symbol.asyncIterator]();
      await iterator.next();
      initialConsumed();
      yield {
        type: 'assistant',
        message: { content: [{ type: 'text', text: 'first' }] },
      } as ClaudeMessage;
      await steerReady;
      const steered = await iterator.next();
      const steerUuid = steered.value?.uuid;
      yield {
        type: 'result',
        subtype: 'success',
        result: 'first',
        usage: { input_tokens: 1, output_tokens: 1 },
        queued_turn_count: 1,
        user_message_uuids: [],
      } satisfies ClaudeMessage;
      yield {
        type: 'assistant',
        message: { content: [{ type: 'text', text: 'second' }] },
      } as ClaudeMessage;
      yield {
        type: 'result',
        subtype: 'success',
        result: 'second',
        usage: { input_tokens: 2, output_tokens: 2 },
        queued_turn_count: 0,
        ...(steerUuid === undefined ? {} : { user_message_uuids: [steerUuid] }),
      } satisfies ClaudeMessage;
    };
    const { adapter, sessionId } = await setup(queryImpl);
    try {
      const run = collect(adapter.startTurn(turnInput(sessionId)));
      await initialReady;
      await adapter.steer({
        sessionId,
        turnId: 'turn-1',
        clientMessageId: 'msg-1',
        input: 'steer',
      });
      releaseSteer();

      const events = (await run.done).filter(
        (event) => event.type !== 'native_context',
      );
      expect(events).toEqual([
        { type: 'delta', text: 'first', provider: 'anthropic' },
        { type: 'usage', inputTokens: 1, outputTokens: 1, requestCount: 1 },
        { type: 'delta', text: 'second', provider: 'anthropic' },
        { type: 'usage', inputTokens: 2, outputTokens: 2, requestCount: 1 },
        { type: 'completed', text: 'second' },
      ]);
      await expect(
        adapter.steer({
          sessionId,
          turnId: 'turn-1',
          clientMessageId: 'msg-2',
          input: 'late',
        }),
      ).rejects.toThrow('no active turn to steer');
      expect(capturedParams(captured)).not.toBeNull();
    } finally {
      await adapter.close();
    }
  });

  it('[claude-agent-adapter/system-meta-result] 系统 meta 轮次结果不结束 turn', async () => {
    let initialUuid: string | undefined;
    const queryImpl: ClaudeQueryImpl = async function* (params) {
      const iterator = (
        params.prompt as AsyncIterable<{ uuid?: string; message: { content: unknown } }>
      )[Symbol.asyncIterator]();
      const initial = await iterator.next();
      initialUuid = initial.value?.uuid;
      // A system-generated meta turn (e.g. a background task notification)
      // reports a zero-round-trip success result without a client-send uuid.
      yield {
        type: 'result',
        subtype: 'success',
        result: '',
        usage: { input_tokens: 0, output_tokens: 0 },
        num_turns: 0,
        queued_turn_count: 0,
      } satisfies ClaudeMessage;
      yield {
        type: 'assistant',
        message: { content: [{ type: 'text', text: 'OKREPRO' }] },
      } as ClaudeMessage;
      yield {
        type: 'result',
        subtype: 'success',
        result: 'OKREPRO',
        usage: { input_tokens: 5, output_tokens: 1 },
        num_turns: 1,
        ...(initialUuid === undefined ? {} : { user_message_uuids: [initialUuid] }),
      } satisfies ClaudeMessage;
    };
    const { adapter, sessionId } = await setup(queryImpl);
    try {
      const events = (await collect(adapter.startTurn(turnInput(sessionId))).done).filter(
        (event) => event.type !== 'native_context',
      );
      expect(initialUuid).toBeDefined();
      expect(events).toEqual([
        { type: 'delta', text: 'OKREPRO', provider: 'anthropic' },
        { type: 'usage', inputTokens: 5, outputTokens: 1, requestCount: 1 },
        { type: 'completed', text: 'OKREPRO' },
      ]);
    } finally {
      await adapter.close();
    }
  });
});

function controllableQuery(options: {
  messages?: ClaudeMessage[];
  hold: Promise<void>;
  calls: string[];
  failMode?: boolean;
}): ClaudeQueryImpl {
  return (_params) => {
    const stream = (async function* () {
      yield* options.messages ?? [
        {
          type: 'system',
          subtype: 'init',
          session_id: 'claude-live-session',
          permissionMode: 'default',
        },
      ];
      await options.hold;
      yield {
        type: 'result',
        subtype: 'success',
        result: 'done',
        usage: { input_tokens: 1, output_tokens: 1 },
      };
    })();
    return Object.assign(stream, {
      async setPermissionMode(mode: string) {
        if (options.failMode === true) throw new Error('mode control failed');
        options.calls.push(`mode:${mode}`);
      },
      async setModel(model?: string) {
        options.calls.push(`model:${model ?? 'default'}`);
      },
      async applyFlagSettings(settings: { effortLevel?: string }) {
        options.calls.push(`effort:${settings.effortLevel ?? ''}`);
      },
    }) as ClaudeQueryStream;
  };
}

describe('[claude-adapter/live-controls] 运行中切换', () => {
  it('[claude-adapter/live-mode-switch] 与 [claude-adapter/live-model-switch] 调用 SDK 控制面', async () => {
    const calls: string[] = [];
    let release!: () => void;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    let params: ClaudeQueryParams | null = null;
    const queryImpl: ClaudeQueryImpl = (input) => {
      params = input;
      return controllableQuery({ hold, calls })(input);
    };
    const { adapter, sessionId } = await setup(queryImpl);
    try {
      expect(adapter.describe()).toMatchObject({
        execModeSwitch: 'live',
        modelSwitchTiming: 'live',
      });
      const collection = collect(adapter.startTurn(turnInput(sessionId)));
      await waitFor(() => params !== null);
      await waitFor(() => collection.events.some((event) => event.type === 'mode_observed'));

      await expect(adapter.switchMode('plan')).resolves.toEqual({ ok: true });
      await expect(
        adapter.switchModel(
          { providerId: 'anthropic', modelId: 'claude-sonnet-5' },
          'high',
        ),
      ).resolves.toEqual({ ok: true });
      expect(calls).toEqual(['mode:plan', 'model:claude-sonnet-5', 'effort:high']);

      release();
      await collection.done;
    } finally {
      await adapter.close();
    }
  });

  it('[claude-adapter/mode-observed-dedupe] 连续相同 permissionMode 只报告一次', async () => {
    let release!: () => void;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const calls: string[] = [];
    const queryImpl = controllableQuery({
      hold,
      calls,
      messages: [
        {
          type: 'system',
          subtype: 'init',
          session_id: 'claude-observe-session',
          permissionMode: 'default',
        },
        {
          type: 'system',
          subtype: 'status',
          session_id: 'claude-observe-session',
          permissionMode: 'default',
        },
        {
          type: 'system',
          subtype: 'status',
          session_id: 'claude-observe-session',
          permissionMode: 'plan',
        },
      ],
    });
    const { adapter, sessionId } = await setup(queryImpl);
    try {
      const collection = collect(adapter.startTurn(turnInput(sessionId)));
      await waitFor(
        () => collection.events.filter((event) => event.type === 'mode_observed').length >= 2,
      );
      const observed = collection.events.filter(
        (event): event is Extract<AgentEvent, { type: 'mode_observed' }> =>
          event.type === 'mode_observed',
      );
      expect(observed.map((event) => [event.mode, event.source])).toEqual([
        ['default', 'system_init'],
        ['plan', 'system_status'],
      ]);
      release();
      await collection.done;
    } finally {
      await adapter.close();
    }
  });

  it('[claude-adapter/live-control-failure] 控制失败 fail-closed', async () => {
    let release!: () => void;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    let params: ClaudeQueryParams | null = null;
    const queryImpl: ClaudeQueryImpl = (input) => {
      params = input;
      return controllableQuery({ hold, calls: [], failMode: true })(input);
    };
    const { adapter, sessionId } = await setup(queryImpl);
    try {
      const collection = collect(adapter.startTurn(turnInput(sessionId)));
      await waitFor(() => params !== null);
      const result = await adapter.switchMode('plan');
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toContain('mode control failed');
      release();
      await collection.done;
    } finally {
      await adapter.close();
    }
  });
});

function exitPlanQuery(options: {
  calls: string[];
  failMode?: boolean;
  decisions?: Array<{ behavior?: string; message?: string }>;
  models?: ReadonlyArray<{
    value?: string;
    resolvedModel?: string;
    supportsAutoMode?: boolean;
  }>;
}): ClaudeQueryImpl {
  return (params) => {
    const stream = (async function* () {
      yield {
        type: 'assistant',
        message: {
          content: [{ type: 'text', text: 'draft plan' }],
          usage: { input_tokens: 100, cache_read_input_tokens: 20, output_tokens: 10 },
        },
      } as ClaudeMessage;
      const decision = await params.options.canUseTool?.(
        'ExitPlanMode',
        { plan: '# Plan\n\n1. change code\n2. run tests' },
        { signal: new AbortController().signal, toolUseID: 'tool-plan', requestId: 'request-plan' },
      );
      options.decisions?.push({
        ...(decision?.behavior === undefined ? {} : { behavior: decision.behavior }),
        ...(decision?.behavior === 'deny' ? { message: decision.message } : {}),
      });
      options.calls.push(`decision:${decision?.behavior ?? 'none'}`);
      yield {
        type: 'result',
        subtype: decision?.behavior === 'allow' ? 'success' : 'error_during_execution',
        is_error: decision?.behavior !== 'allow',
        result: 'done',
        usage: { input_tokens: 1, output_tokens: 1 },
      };
    })();
    return Object.assign(stream, {
      async supportedModels() {
        return [...(options.models ?? [])];
      },
      async setPermissionMode(mode: string) {
        if (options.failMode === true) throw new Error('mode control failed');
        options.calls.push(`mode:${mode}`);
      },
      async setModel() {},
      async applyFlagSettings() {},
    }) as ClaudeQueryStream;
  };
}

describe('[claude-adapter/exit-plan-mode] 计划审批', () => {
  it('[claude-adapter/exit-plan-mode-request] ExitPlanMode 发送计划审批而非普通权限', async () => {
    const calls: string[] = [];
    const decisions: Array<{ behavior?: string; message?: string }> = [];
    const { adapter, sessionId } = await setup(exitPlanQuery({ calls, decisions }));
    try {
      const collection = collect(adapter.startTurn(turnInput(sessionId, { mode: 'plan' })));
      await waitFor(() =>
        collection.events.some((event) => event.type === 'plan_approval_request'),
      );
      const request = collection.events.find(
        (event): event is Extract<AgentEvent, { type: 'plan_approval_request' }> =>
          event.type === 'plan_approval_request',
      );
      expect(request?.plan).toBe('# Plan\n\n1. change code\n2. run tests');
      expect(request?.options.map((option) => option.id)).toEqual([
        'auto',
        'manual',
        'feedback',
      ]);
      expect(request?.contextUsage).toMatchObject({ usedTokens: 130 });
      expect(collection.events.some((event) => event.type === 'permission_request')).toBe(false);

      const result = await adapter.respondPlanApproval(request!.approvalId, 'auto');
      expect(result).toEqual({ ok: true });
      await collection.done;
      expect(calls).toEqual(['mode:auto', 'decision:allow']);
      expect(decisions).toEqual([{ behavior: 'allow' }]);
    } finally {
      await adapter.close();
    }
  });

  it('[claude-adapter/exit-plan-mode-feedback] feedback 拒绝并保持规划', async () => {
    const calls: string[] = [];
    const decisions: Array<{ behavior?: string; message?: string }> = [];
    const { adapter, sessionId } = await setup(exitPlanQuery({ calls, decisions }));
    try {
      const collection = collect(adapter.startTurn(turnInput(sessionId, { mode: 'plan' })));
      await waitFor(() =>
        collection.events.some((event) => event.type === 'plan_approval_request'),
      );
      const request = collection.events.find(
        (event): event is Extract<AgentEvent, { type: 'plan_approval_request' }> =>
          event.type === 'plan_approval_request',
      );
      const result = await adapter.respondPlanApproval(
        request!.approvalId,
        'feedback',
        'add tests',
      );
      expect(result).toEqual({ ok: true });
      await collection.done;
      expect(calls).toEqual(['decision:deny']);
      expect(decisions).toEqual([{ behavior: 'deny', message: 'add tests' }]);
    } finally {
      await adapter.close();
    }
  });

  it('[claude-adapter/exit-plan-mode-control-failure] 控制失败不得放行', async () => {
    const calls: string[] = [];
    const decisions: Array<{ behavior?: string; message?: string }> = [];
    const { adapter, sessionId } = await setup(
      exitPlanQuery({ calls, decisions, failMode: true }),
    );
    try {
      const collection = collect(adapter.startTurn(turnInput(sessionId, { mode: 'plan' })));
      await waitFor(() =>
        collection.events.some((event) => event.type === 'plan_approval_request'),
      );
      const request = collection.events.find(
        (event): event is Extract<AgentEvent, { type: 'plan_approval_request' }> =>
          event.type === 'plan_approval_request',
      );
      const result = await adapter.respondPlanApproval(request!.approvalId, 'manual');
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toContain('mode control failed');
      await collection.done;
      expect(decisions).toEqual([
        { behavior: 'deny', message: 'plan approval failed: mode control failed' },
      ]);
    } finally {
      await adapter.close();
    }
  });

  it('[claude-adapter/plan-auto-unavailable] auto 不可用时回退 accept edits', async () => {
    const calls: string[] = [];
    const { adapter, sessionId } = await setup(exitPlanQuery({ calls }));
    try {
      const collection = collect(
        adapter.startTurn(
          turnInput(sessionId, {
            mode: 'plan',
            route: 'gateway',
            modelRef: { providerId: 'deepseek', modelId: 'deepseek-flash' },
            gateway: {
              url: 'http://127.0.0.1:1',
              token: 'gateway-token',
              inboundProtocol: 'anthropic_messages',
            },
          }),
        ),
      );
      await waitFor(() =>
        collection.events.some((event) => event.type === 'plan_approval_request'),
      );
      const request = collection.events.find(
        (event): event is Extract<AgentEvent, { type: 'plan_approval_request' }> =>
          event.type === 'plan_approval_request',
      );
      expect(request?.options.map((option) => option.id)).toEqual([
        'accept_edits',
        'manual',
        'feedback',
      ]);
      expect(
        request?.options.find((option) => option.id === 'accept_edits')?.targetMode,
      ).toBe('acceptEdits');
      const result = await adapter.respondPlanApproval(request!.approvalId, 'accept_edits');
      expect(result).toEqual({ ok: true });
      await collection.done;
      expect(calls).toEqual(['mode:acceptEdits', 'decision:allow']);
    } finally {
      await adapter.close();
    }
  });

  it('[claude-adapter/plan-options] 模型支持 auto 时保留 auto 选项', async () => {
    const calls: string[] = [];
    const models = [
      { value: 'claude-sonnet-5', supportsAutoMode: true },
    ] as const;
    const { adapter, sessionId } = await setup(exitPlanQuery({ calls, models }));
    try {
      const collection = collect(
        adapter.startTurn(
          turnInput(sessionId, {
            mode: 'plan',
            modelRef: { providerId: 'anthropic', modelId: 'claude-sonnet-5' },
            route: 'gateway',
            gateway: {
              url: 'http://127.0.0.1:1',
              token: 'gateway-token',
              inboundProtocol: 'anthropic_messages',
            },
          }),
        ),
      );
      await waitFor(() =>
        collection.events.some((event) => event.type === 'plan_approval_request'),
      );
      const request = collection.events.find(
        (event): event is Extract<AgentEvent, { type: 'plan_approval_request' }> =>
          event.type === 'plan_approval_request',
      );
      expect(request?.options.map((option) => option.id)).toEqual([
        'auto',
        'manual',
        'feedback',
      ]);
      const result = await adapter.respondPlanApproval(request!.approvalId, 'auto');
      expect(result).toEqual({ ok: true });
      await collection.done;
      expect(calls).toEqual(['mode:auto', 'decision:allow']);
    } finally {
      await adapter.close();
    }
  });

  it('[claude-adapter/plan-options] default 别名从 resolved model 读取 auto 能力', async () => {
    const calls: string[] = [];
    const models = [
      { value: 'default', resolvedModel: 'claude-sonnet-5' },
      { value: 'claude-sonnet-5', supportsAutoMode: true },
    ] as const;
    const { adapter, sessionId } = await setup(exitPlanQuery({ calls, models }));
    try {
      const collection = collect(adapter.startTurn(turnInput(sessionId, { mode: 'plan' })));
      await waitFor(() =>
        collection.events.some((event) => event.type === 'plan_approval_request'),
      );
      const request = collection.events.find(
        (event): event is Extract<AgentEvent, { type: 'plan_approval_request' }> =>
          event.type === 'plan_approval_request',
      );
      expect(request?.options.map((option) => option.id)).toEqual([
        'auto',
        'manual',
        'feedback',
      ]);
      await adapter.respondPlanApproval(request!.approvalId, 'feedback', 'change it');
      await collection.done;
    } finally {
      await adapter.close();
    }
  });

  it('[claude-adapter/plan-auto-unavailable] 模型不支持 auto 时回退 accept edits', async () => {
    const calls: string[] = [];
    const models = [
      { value: 'claude-opus-4-5', supportsAutoMode: false },
    ] as const;
    const { adapter, sessionId } = await setup(exitPlanQuery({ calls, models }));
    try {
      const collection = collect(
        adapter.startTurn(
          turnInput(sessionId, {
            mode: 'plan',
            modelRef: { providerId: 'anthropic', modelId: 'claude-opus-4-5' },
          }),
        ),
      );
      await waitFor(() =>
        collection.events.some((event) => event.type === 'plan_approval_request'),
      );
      const request = collection.events.find(
        (event): event is Extract<AgentEvent, { type: 'plan_approval_request' }> =>
          event.type === 'plan_approval_request',
      );
      expect(request?.options.map((option) => option.id)).toEqual([
        'accept_edits',
        'manual',
        'feedback',
      ]);
      await adapter.respondPlanApproval(request!.approvalId, 'feedback', 'change it');
      await collection.done;
    } finally {
      await adapter.close();
    }
  });
});
