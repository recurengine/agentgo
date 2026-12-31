import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { buildContextBundle } from '@agentgo/core/context';
import type { TranscriptItem } from '@agentgo/core/transcript';
import type {
  AgentCommandQuery,
  AgentEvent,
  NativeContextRef,
  TurnInput,
} from '@agentgo/provider';
import { sanitizeCwd } from '../native-import/qwen.js';
import { AcpAgentAdapter, type AcpAgentAdapterOptions } from './adapter.js';
import { ACP_AGENT_DEFINITIONS } from './defs.js';

const fixturePath = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../../tests/fixtures/fake-acp-agent/index.mjs',
);
const homes: string[] = [];

afterEach(async () => {
  await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })));
});

async function setup(
  mode = 'happy',
  definitionId = 'gemini',
  overrides: Partial<AcpAgentAdapterOptions> = {},
  extraEnv: Record<string, string> | ((home: string) => Record<string, string>) = {},
) {
  const home = await mkdtemp(join(tmpdir(), 'agentgo-acp-'));
  homes.push(home);
  const definition = ACP_AGENT_DEFINITIONS.find((candidate) => candidate.id === definitionId);
  if (definition === undefined) throw new Error(`missing ACP definition: ${definitionId}`);
  const requestsFile = join(home, 'requests.jsonl');
  const resolvedEnv = typeof extraEnv === 'function' ? extraEnv(home) : extraEnv;
  const adapter = new AcpAgentAdapter({
    definition,
    command: process.execPath,
    args: [fixturePath],
    home,
    baseEnv: {
      PATH: process.env.PATH,
      FAKE_ACP_MODE: mode,
      FAKE_ACP_REQUESTS_FILE: requestsFile,
      ...resolvedEnv,
    },
    ...overrides,
  });
  await adapter.openSession({ sessionId: 's1', workspacePath: home });
  return { adapter, home, requestsFile, sessionId: 's1' };
}

function turnInput(sessionId: string, overrides: Partial<TurnInput> = {}): TurnInput {
  return {
    sessionId,
    turnId: 'turn-1',
    agentId: 'gemini',
    input: 'hello',
    modelRef: { providerId: 'google', modelId: 'default' },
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

function reasoningItems(events: AgentEvent[]) {
  return events.flatMap((event) =>
    event.type === 'item_completed' && event.item.type === 'reasoning' ? [event.item] : [],
  );
}

function firstReasoningId(events: AgentEvent[]): string | undefined {
  return reasoningItems(events)[0]?.id;
}

async function waitFor(condition: () => boolean, timeout = 5_000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (condition()) return;
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 10));
  }
  throw new Error('waitFor timeout');
}

async function waitForHealthDown(
  adapter: AcpAgentAdapter,
  timeout = 5_000,
): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (!(await adapter.health()).ok) return;
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 10));
  }
  throw new Error('peer did not exit');
}

async function requests(file: string): Promise<Array<{ method: string | null; id: number | null; params: unknown; result?: unknown }>> {
  try {
    return (await readFile(file, 'utf8'))
      .split('\n')
      .filter((line) => line.trim().length > 0)
      .map((line) => JSON.parse(line) as { method: string | null; id: number | null; params: unknown });
  } catch {
    return [];
  }
}

function nativeRef(
  sessionId: string,
  nativeSessionId: string,
  workspacePath: string,
  agentId = 'gemini',
): NativeContextRef {
  return {
    logicalSessionId: sessionId,
    agentId,
    route: 'native',
    nativeSessionId,
    kind: 'acp-session',
    workspacePath,
    coveredThroughSeq: 0,
  };
}

function deepseekTurnInput(sessionId: string, overrides: Partial<TurnInput> = {}): TurnInput {
  return turnInput(sessionId, {
    agentId: 'deepseek',
    modelRef: { providerId: 'deepseek', modelId: 'deepseek-flash' },
    effort: 'high',
    route: 'gateway',
    gateway: {
      url: 'http://127.0.0.1:7777',
      token: 'gateway-token-sentinel',
      inboundProtocol: 'openai_chat',
    },
    ...overrides,
  });
}

const contextItems: TranscriptItem[] = [
  { type: 'user', id: 'u1', text: 'prior question' },
  { type: 'agentMessage', id: 'a1', text: 'prior answer', provider: 'anthropic' },
];

function seedBundle() {
  return buildContextBundle(contextItems, {
    fromSeq: 0,
    throughSeq: 2,
    mode: 'seed',
    targetProvider: 'google',
  });
}

function deltaBundle() {
  return buildContextBundle(contextItems, {
    fromSeq: 1,
    throughSeq: 2,
    mode: 'delta',
    targetProvider: 'google',
  });
}

describe('[multi-agent-adapters/acp-stream] ACP 归一化', () => {
  it('new session 后流式输出 delta/tool/completed', async () => {
    const { adapter, sessionId } = await setup('happy');
    try {
      const events = (
        await collect(adapter.startTurn(turnInput(sessionId))).done
      ).filter((event) => event.type !== 'native_context');
      expect(events.map((event) => event.type)).toEqual([
        'delta',
        'delta',
        'item_started',
        'item_completed',
        'completed',
      ]);
      expect(events.at(-1)).toEqual({ type: 'completed', text: 'hello world' });
    } finally {
      await adapter.close();
    }
  });
});

describe('[provider-adapters/acp-thought-accumulate] ACP 思考分片累积', () => {
  it('同一思考段使用稳定 id 并累积全文，空/非文本 chunk 被忽略', async () => {
    const { adapter, sessionId } = await setup('thinking');
    try {
      const events = (
        await collect(adapter.startTurn(turnInput(sessionId))).done
      ).filter((event) => event.type !== 'native_context');
      const reasoning = reasoningItems(events);
      const firstId = reasoning[0]?.id;
      expect(firstId).toBeDefined();
      expect(reasoning.slice(0, 2).map((item) => item.content)).toEqual([
        ['Let me '],
        ['Let me think.'],
      ]);
      expect(reasoning.slice(0, 2).every((item) => item.id === firstId)).toBe(true);
      expect(reasoning.some((item) => item.content[0] === '')).toBe(false);
      expect(reasoning.every((item) => !/^thinking-\d{10,}$/.test(item.id))).toBe(true);
      expect(events.filter((event) => event.type === 'usage')).toEqual([
        { type: 'usage', inputTokens: 1, outputTokens: 1, requestCount: 1 },
      ]);
    } finally {
      await adapter.close();
    }
  });

  it('[provider-adapters/acp-thought-segments] 文本/工具边界后开启新思考段', async () => {
    const { adapter, sessionId } = await setup('thinking');
    try {
      const events = (
        await collect(adapter.startTurn(turnInput(sessionId))).done
      ).filter((event) => event.type !== 'native_context');
      const reasoning = reasoningItems(events);
      const firstId = reasoning[0]?.id;
      const secondSegment = reasoning.filter((item) => item.id !== firstId);
      expect(secondSegment.map((item) => item.content)).toEqual([
        ['Second '],
        ['Second segment.'],
      ]);
      expect(secondSegment[0]?.id).not.toBe(firstId);
      const textIndex = events.findIndex((event) => event.type === 'delta');
      const secondIndex = events.findIndex(
        (event) =>
          event.type === 'item_completed' &&
          event.item.type === 'reasoning' &&
          event.item.id === secondSegment[0]?.id,
      );
      expect(textIndex).toBeGreaterThan(-1);
      expect(secondIndex).toBeGreaterThan(textIndex);
    } finally {
      await adapter.close();
    }
  });

  it('[provider-adapters/acp-thought-segments] 不同 messageId 切段，相同 messageId 累积', async () => {
    const { adapter, sessionId } = await setup('thinking_message_id');
    try {
      const events = (
        await collect(adapter.startTurn(turnInput(sessionId))).done
      ).filter((event) => event.type !== 'native_context');
      const reasoning = reasoningItems(events);
      expect(reasoning.map((item) => item.content)).toEqual([
        ['Part A '],
        ['Part A and B.'],
        ['Other.'],
      ]);
      expect(reasoning[0]?.id).toBe(reasoning[1]?.id);
      expect(reasoning[2]?.id).not.toBe(reasoning[1]?.id);
    } finally {
      await adapter.close();
    }
  });

  it('[provider-adapters/acp-thought-segments] 取消后下一 turn 使用新的思考段 id', async () => {
    const { adapter, sessionId } = await setup('thinking_hang');
    try {
      const first = collect(adapter.startTurn(turnInput(sessionId, { turnId: 'turn-1' })));
      await waitFor(() => firstReasoningId(first.events) !== undefined);
      await adapter.interrupt();
      await first.done;

      const second = collect(adapter.startTurn(turnInput(sessionId, { turnId: 'turn-2' })));
      await waitFor(() => firstReasoningId(second.events) !== undefined);
      await adapter.interrupt();
      const secondEvents = await second.done;

      expect(firstReasoningId(first.events)).toBeDefined();
      expect(firstReasoningId(secondEvents)).toBeDefined();
      expect(firstReasoningId(secondEvents)).not.toBe(firstReasoningId(first.events));
    } finally {
      await adapter.close();
    }
  });
});

describe('[multi-agent-adapters/acp-resume] ACP resume', () => {
  it('使用账本 session/resume，不重新创建会话', async () => {
    const { adapter, sessionId, home, requestsFile } = await setup('happy');
    try {
      const events = await collect(
        adapter.startTurn(
          turnInput(sessionId, {
            nativeContext: nativeRef(sessionId, 'acp-session-1', home),
          }),
        ),
      ).done;
      expect(events.find((event) => event.type === 'native_context')).toMatchObject({
        action: 'resumed',
        ref: { nativeSessionId: 'acp-session-1' },
      });
      const methods = (await requests(requestsFile)).map((entry) => entry.method);
      expect(methods).toContain('session/resume');
      expect(methods).not.toContain('session/new');
    } finally {
      await adapter.close();
    }
  });

  it('load 期间的 replay 被抑制', async () => {
    const { adapter, sessionId, home } = await setup('load_only');
    try {
      const events = await collect(
        adapter.startTurn(
          turnInput(sessionId, {
            nativeContext: nativeRef(sessionId, 'acp-session-7', home),
          }),
        ),
      ).done;
      expect(JSON.stringify(events)).not.toContain('REPLAYED');
      expect(events.some((event) => event.type === 'delta')).toBe(true);
    } finally {
      await adapter.close();
    }
  });

  it('resume 期间的 replay 被抑制', async () => {
    const { adapter, sessionId, home } = await setup(
      'happy',
      'gemini',
      {},
      { FAKE_ACP_RESUME_REPLAY: '1' },
    );
    try {
      const events = await collect(
        adapter.startTurn(
          turnInput(sessionId, {
            nativeContext: nativeRef(sessionId, 'acp-session-8', home),
          }),
        ),
      ).done;
      expect(JSON.stringify(events)).not.toContain('REPLAYED');
      expect(events.some((event) => event.type === 'delta')).toBe(true);
    } finally {
      await adapter.close();
    }
  });
});

describe('[multi-agent-adapters/seed-first-prompt] ACP 播种', () => {
  it('首轮 prompt 包含翻译后的上下文，后续从原生会话继续', async () => {
    const { adapter, sessionId, requestsFile } = await setup('happy');
    try {
      const events = await collect(
        adapter.startTurn(turnInput(sessionId, { context: seedBundle() })),
      ).done;
      expect(events.find((event) => event.type === 'native_context')).toMatchObject({
        action: 'bound',
      });
      const recorded = await requests(requestsFile);
      const prompt = recorded.find((entry) => entry.method === 'session/prompt');
      const blocks = (prompt?.params as { prompt?: Array<{ text?: string }> } | undefined)
        ?.prompt;
      expect(blocks?.[0]?.text).toContain('[Conversation transcript]');
      expect(blocks?.[0]?.text).toContain('prior question');
      expect(blocks?.at(-1)?.text).toBe('hello');
    } finally {
      await adapter.close();
    }
  });

  it('resume/load 不可用时新建会话并播种', async () => {
    const { adapter, sessionId, requestsFile } = await setup('no_resume');
    try {
      const events = await collect(
        adapter.startTurn(
          turnInput(sessionId, {
            nativeContext: nativeRef(sessionId, 'acp-session-9', '/tmp'),
            context: seedBundle(),
          }),
        ),
      ).done;
      expect(events.find((event) => event.type === 'native_context')).toMatchObject({
        action: 'bound',
      });
      const methods = (await requests(requestsFile)).map((entry) => entry.method);
      expect(methods).toContain('session/new');
    } finally {
      await adapter.close();
    }
  });
});

describe('[multi-agent-adapters/acp-permission] ACP 权限', () => {
  it('权限请求映射并把允许结果回传', async () => {
    const { adapter, sessionId } = await setup('permission');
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

describe('[multi-agent-adapters/acp-restart-switch] ACP 即时切换策略', () => {
  it('声明 restart，模式与模型在 prompt 前应用', async () => {
    const { adapter, sessionId, requestsFile } = await setup('happy', 'qwen', {}, {
      FAKE_ACP_AVAILABLE_MODES: 'default,plan,auto-edit',
    });
    try {
      expect(adapter.describe()).toMatchObject({
        execModeSwitch: 'restart',
        modelSwitchTiming: 'restart',
      });
      await collect(
        adapter.startTurn(
          turnInput(sessionId, { agentId: 'qwen', mode: 'plan' }),
        ),
      ).done;
      const methods = (await requests(requestsFile)).map((entry) => entry.method);
      expect(methods).toContain('session/set_mode');
      expect(methods.indexOf('session/set_mode')).toBeLessThan(
        methods.indexOf('session/prompt'),
      );
    } finally {
      await adapter.close();
    }
  });
});

describe('[multi-agent-adapters/acp-mode] ACP 模式', () => {
  it('未声明模式返回 invalid_mode 且不发送 prompt', async () => {
    const { adapter, sessionId, requestsFile } = await setup('happy');
    try {
      const events = await collect(
        adapter.startTurn(turnInput(sessionId, { mode: 'auto' })),
      ).done;
      expect(events.at(-1)).toMatchObject({ type: 'error', code: 'invalid_mode' });
      const methods = (await requests(requestsFile)).map((entry) => entry.method);
      expect(methods).not.toContain('session/prompt');
    } finally {
      await adapter.close();
    }
  });

  it('从 configOptions 读取 mode 并应用 build', async () => {
    const { adapter, sessionId, requestsFile } = await setup(
      'happy',
      'opencode',
      {},
      { FAKE_ACP_CONFIG_MODES: '1' },
    );
    try {
      const events = await collect(
        adapter.startTurn(turnInput(sessionId, { agentId: 'opencode', mode: 'build' })),
      ).done;
      expect(events.some((event) => event.type === 'completed')).toBe(true);
      const methods = (await requests(requestsFile)).map((entry) => entry.method);
      expect(methods).toContain('session/set_mode');
      expect(methods).toContain('session/prompt');
    } finally {
      await adapter.close();
    }
  });
});

describe('[multi-agent-adapters/acp-qwen-mode-native] Qwen 原生模式', () => {
  const qwenModes = { FAKE_ACP_AVAILABLE_MODES: 'default,plan,auto-edit,auto' };

  it('在 prompt 前通过 session/set_mode 应用 auto-edit', async () => {
    const { adapter, sessionId, requestsFile } = await setup('happy', 'qwen', {}, qwenModes);
    try {
      const events = await collect(
        adapter.startTurn(turnInput(sessionId, { agentId: 'qwen', mode: 'auto-edit' })),
      ).done;
      expect(events.some((event) => event.type === 'completed')).toBe(true);
      const entries = await requests(requestsFile);
      const setModeIndex = entries.findIndex(
        (entry) =>
          entry.method === 'session/set_mode' &&
          JSON.stringify(entry.params).includes('"auto-edit"'),
      );
      const promptIndex = entries.findIndex((entry) => entry.method === 'session/prompt');
      expect(setModeIndex).toBeGreaterThanOrEqual(0);
      expect(promptIndex).toBeGreaterThan(setModeIndex);
      expect(entries[setModeIndex]?.params).toMatchObject({ modeId: 'auto-edit' });
    } finally {
      await adapter.close();
    }
  });

  it('拒绝非原生的 acceptEdits 且不发送 prompt', async () => {
    const { adapter, sessionId, requestsFile } = await setup('happy', 'qwen', {}, qwenModes);
    try {
      const events = await collect(
        adapter.startTurn(turnInput(sessionId, { agentId: 'qwen', mode: 'acceptEdits' })),
      ).done;
      expect(events.at(-1)).toMatchObject({ type: 'error', code: 'invalid_mode' });
      const methods = (await requests(requestsFile)).map((entry) => entry.method);
      expect(methods).not.toContain('session/set_mode');
      expect(methods).not.toContain('session/prompt');
    } finally {
      await adapter.close();
    }
  });
});

describe('[multi-agent-adapters/acp-gemini-no-modes] Gemini 无模式', () => {
  it('无模式 turn 正常完成且不发送 session/set_mode', async () => {
    const { adapter, sessionId, requestsFile } = await setup(
      'happy',
      'gemini',
      {},
      { FAKE_ACP_AVAILABLE_MODES: '' },
    );
    try {
      const events = await collect(adapter.startTurn(turnInput(sessionId))).done;
      expect(events.some((event) => event.type === 'completed')).toBe(true);
      const methods = (await requests(requestsFile)).map((entry) => entry.method);
      expect(methods).not.toContain('session/set_mode');
    } finally {
      await adapter.close();
    }
  });
});

describe('[multi-agent-adapters/gateway-config-isolation] ACP gateway home', () => {
  it('gateway 配置目录在 close 后保留', async () => {
    const { adapter, sessionId, home } = await setup('happy');
    try {
      await collect(
        adapter.startTurn(
          turnInput(sessionId, {
            route: 'gateway',
            gateway: {
              url: 'http://127.0.0.1:7777',
              token: 'token-1',
              inboundProtocol: 'gemini_generate_content',
            },
          }),
        ),
      ).done;
    } finally {
      await adapter.close();
    }
    expect(
      existsSync(join(home, 'agents', 'gemini', sessionId, 'gateway', 'settings.json')),
    ).toBe(true);
  });
});

describe('[multi-agent-adapters/gateway-token-rotation-native] ACP gateway 轮换', () => {
  it('token 变化重启 ACP 并 resume 原会话', async () => {
    const { adapter, sessionId, home, requestsFile } = await setup('happy');
    try {
      const ref = nativeRef(sessionId, 'acp-session-1', home);
      const gateway = (token: string) => ({
        url: 'http://127.0.0.1:7777',
        token,
        inboundProtocol: 'gemini_generate_content' as const,
      });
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
      const recorded = await requests(requestsFile);
      const methods = recorded.map((entry) => entry.method);
      expect(methods.filter((method) => method === 'initialize')).toHaveLength(2);
      expect(methods.filter((method) => method === 'session/resume')).toHaveLength(2);
      const prompts = recorded.filter((entry) => entry.method === 'session/prompt');
      expect(JSON.stringify(prompts[0]?.params)).not.toContain('[Conversation transcript]');
      expect(JSON.stringify(prompts[1]?.params)).not.toContain('[Conversation transcript]');
    } finally {
      await adapter.close();
    }
  });
});

describe('[multi-agent-adapters/acp-deepseek] DeepSeek Harness', () => {
  it('使用 resume、无 modes，并在 prompt 前应用 model/effort', async () => {
    const { adapter, sessionId, home, requestsFile } = await setup(
      'happy',
      'deepseek',
      {},
      { FAKE_ACP_CONFIG_OPTIONS: 'model,reasoning_effort' },
    );
    try {
      expect(adapter.describe().modes).toBeUndefined();
      const events = await collect(
        adapter.startTurn(
          deepseekTurnInput(sessionId, {
            nativeContext: nativeRef(sessionId, 'acp-session-1', home, 'deepseek'),
          }),
        ),
      ).done;
      expect(events.some((event) => event.type === 'completed')).toBe(true);
      const recorded = await requests(requestsFile);
      const methods = recorded.map((entry) => entry.method);
      expect(methods).toContain('session/resume');
      expect(methods).not.toContain('session/new');
      expect(methods).not.toContain('session/set_mode');
      expect(methods).toContain('session/set_config_option');
      expect(methods).toContain('session/prompt');
    } finally {
      await adapter.close();
    }
  });

  it('模型与 effort 按 new → set model → set effort → prompt 顺序发送', async () => {
    const { adapter, sessionId, requestsFile } = await setup(
      'happy',
      'deepseek',
      {},
      { FAKE_ACP_CONFIG_OPTIONS: 'model,reasoning_effort' },
    );
    try {
      const events = await collect(adapter.startTurn(deepseekTurnInput(sessionId))).done;
      expect(events.at(-1)).toMatchObject({ type: 'completed' });
      const recorded = await requests(requestsFile);
      const methods = recorded.map((entry) => entry.method);
      const lastNew = methods.lastIndexOf('session/new');
      const lastModelSet = methods.lastIndexOf('session/set_config_option');
      const prompt = methods.indexOf('session/prompt');
      expect(lastNew).toBeGreaterThanOrEqual(0);
      expect(lastModelSet).toBeGreaterThan(lastNew);
      expect(prompt).toBeGreaterThan(lastModelSet);
      const sets = recorded
        .filter((entry) => entry.method === 'session/set_config_option')
        .map((entry) => entry.params as { configId?: string; value?: string });
      expect(sets).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            configId: 'model',
            value: JSON.stringify(['agentgo', 'agentgo-model']),
          }),
          expect.objectContaining({ configId: 'reasoning_effort', value: 'high' }),
        ]),
      );
    } finally {
      await adapter.close();
    }
  });

  it('resume 后重新应用，覆盖会话记录的旧模型', async () => {
    const { adapter, sessionId, home, requestsFile } = await setup(
      'happy',
      'deepseek',
      {},
      { FAKE_ACP_CONFIG_OPTIONS: 'model,reasoning_effort' },
    );
    try {
      await collect(
        adapter.startTurn(
          deepseekTurnInput(sessionId, {
            nativeContext: nativeRef(sessionId, 'acp-session-1', home, 'deepseek'),
          }),
        ),
      ).done;
      const recorded = await requests(requestsFile);
      const methods = recorded.map((entry) => entry.method);
      const resume = methods.indexOf('session/resume');
      const sets = recorded.filter((entry) => entry.method === 'session/set_config_option');
      expect(resume).toBeGreaterThanOrEqual(0);
      expect(sets).toHaveLength(2);
      expect(
        sets.map((entry) => (entry.params as { value?: string }).value),
      ).toContain(JSON.stringify(['agentgo', 'agentgo-model']));
      expect(JSON.stringify(sets)).not.toContain('stale-model');
    } finally {
      await adapter.close();
    }
  });

  it('对象形 sessionCapabilities.resume 视为支持 resume', async () => {
    const { adapter, sessionId, home, requestsFile } = await setup(
      'happy',
      'deepseek',
      {},
      {
        FAKE_ACP_OBJECT_CAPABILITIES: '1',
        FAKE_ACP_CONFIG_OPTIONS: 'model,reasoning_effort',
      },
    );
    try {
      const events = await collect(
        adapter.startTurn(
          deepseekTurnInput(sessionId, {
            nativeContext: nativeRef(sessionId, 'acp-session-1', home, 'deepseek'),
          }),
        ),
      ).done;
      expect(events.find((event) => event.type === 'native_context')).toMatchObject({
        action: 'resumed',
      });
      expect(events.at(-1)).toMatchObject({ type: 'completed' });
      const methods = (await requests(requestsFile)).map((entry) => entry.method);
      expect(methods).toContain('session/resume');
      expect(methods).not.toContain('session/new');
    } finally {
      await adapter.close();
    }
  });

  it('gateway 下缺少 config option 或方法时仍完成本轮', async () => {
    const missing = await setup('happy', 'deepseek');
    try {
      const events = await collect(missing.adapter.startTurn(deepseekTurnInput(missing.sessionId))).done;
      expect(events.at(-1)).toMatchObject({ type: 'completed' });
      const methods = (await requests(missing.requestsFile)).map((entry) => entry.method);
      expect(methods).not.toContain('session/set_config_option');
    } finally {
      await missing.adapter.close();
    }

    const methodMissing = await setup(
      'happy',
      'deepseek',
      {},
      { FAKE_ACP_CONFIG_OPTIONS: 'model,reasoning_effort', FAKE_ACP_SET_CONFIG_ERROR: 'method_not_found' },
    );
    try {
      const events = await collect(
        methodMissing.adapter.startTurn(deepseekTurnInput(methodMissing.sessionId)),
      ).done;
      expect(events.at(-1)).toMatchObject({ type: 'completed' });
      const methods = (await requests(methodMissing.requestsFile)).map((entry) => entry.method);
      expect(methods).toContain('session/prompt');
    } finally {
      await methodMissing.adapter.close();
    }
  });

  it('native 必需模型配置无法应用时返回 model_unsupported', async () => {
    const base = ACP_AGENT_DEFINITIONS.find((candidate) => candidate.id === 'deepseek');
    if (base === undefined) throw new Error('missing deepseek definition');
    const { gateway: _gateway, ...withoutGateway } = base;
    void _gateway;
    const definition = {
      ...withoutGateway,
      id: 'deepseek-native-test',
      acpConfig: {
        model: { configId: 'model', value: () => JSON.stringify(['agentgo', 'target']) },
      },
    };
    const { adapter, sessionId, requestsFile } = await setup('happy', 'deepseek', {
      definition,
    });
    try {
      const events = await collect(
        adapter.startTurn(
          turnInput(sessionId, {
            agentId: 'deepseek-native-test',
            modelRef: { providerId: 'deepseek', modelId: 'deepseek-flash' },
            route: 'native',
          }),
        ),
      ).done;
      expect(events.at(-1)).toMatchObject({ type: 'error', code: 'model_unsupported' });
      const methods = (await requests(requestsFile)).map((entry) => entry.method);
      expect(methods).not.toContain('session/prompt');
    } finally {
      await adapter.close();
    }
  });

  it('[multi-agent-adapters/native-model-switch] prompt 前通过 set_model 应用模型', async () => {
    const { adapter, sessionId, requestsFile } = await setup('happy', 'gemini', {}, {
      FAKE_ACP_MODELS: '1',
    });
    try {
      const events = await collect(
        adapter.startTurn(
          turnInput(sessionId, {
            modelRef: { providerId: 'google', modelId: 'model-b' },
          }),
        ),
      ).done;
      expect(events.at(-1)).toMatchObject({ type: 'completed' });
      const recorded = await requests(requestsFile);
      const methods = recorded.map((entry) => entry.method);
      expect(methods).toContain('session/set_model');
      expect(methods.indexOf('session/set_model')).toBeLessThan(
        methods.indexOf('session/prompt'),
      );
      const set = recorded.find((entry) => entry.method === 'session/set_model');
      expect(set?.params).toMatchObject({ modelId: 'model-b' });
    } finally {
      await adapter.close();
    }
  });

  it('[multi-agent-adapters/native-model-switch] set_model 不可用时回退 model 配置项', async () => {
    const { adapter, sessionId, requestsFile } = await setup('happy', 'gemini', {}, {
      FAKE_ACP_MODELS: '1',
      FAKE_ACP_SET_MODEL_ERROR: 'method_not_found',
      FAKE_ACP_CONFIG_OPTIONS: 'model',
    });
    try {
      const events = await collect(
        adapter.startTurn(
          turnInput(sessionId, {
            modelRef: { providerId: 'google', modelId: 'agentgo-model' },
          }),
        ),
      ).done;
      expect(events.at(-1)).toMatchObject({ type: 'completed' });
      const recorded = await requests(requestsFile);
      const sets = recorded
        .filter((entry) => entry.method === 'session/set_config_option')
        .map((entry) => entry.params as { configId?: string; value?: string });
      expect(sets).toContainEqual(
        expect.objectContaining({
          configId: 'model',
          value: JSON.stringify(['agentgo', 'agentgo-model']),
        }),
      );
    } finally {
      await adapter.close();
    }
  });

  it('[multi-agent-adapters/native-model-switch] 不可切换时 fail-closed', async () => {
    const { adapter, sessionId, requestsFile } = await setup('happy', 'gemini', {}, {
      FAKE_ACP_MODELS: '1',
      FAKE_ACP_SET_MODEL_ERROR: 'method_not_found',
    });
    try {
      const events = await collect(
        adapter.startTurn(
          turnInput(sessionId, {
            modelRef: { providerId: 'google', modelId: 'model-b' },
          }),
        ),
      ).done;
      expect(events.at(-1)).toMatchObject({ type: 'error', code: 'model_unsupported' });
      const methods = (await requests(requestsFile)).map((entry) => entry.method);
      expect(methods).not.toContain('session/prompt');
    } finally {
      await adapter.close();
    }
  });

  it('[multi-agent-adapters/native-model-switch] native 切换模型不重启 peer', async () => {
    const { adapter, sessionId, requestsFile } = await setup('happy', 'gemini', {}, {
      FAKE_ACP_MODELS: '1',
    });
    try {
      await collect(
        adapter.startTurn(
          turnInput(sessionId, {
            modelRef: { providerId: 'google', modelId: 'model-a' },
          }),
        ),
      ).done;
      await collect(
        adapter.startTurn(
          turnInput(sessionId, {
            turnId: 'turn-2',
            modelRef: { providerId: 'google', modelId: 'model-b' },
          }),
        ),
      ).done;
      const methods = (await requests(requestsFile)).map((entry) => entry.method);
      expect(methods.filter((method) => method === 'initialize')).toHaveLength(1);
      expect(methods.filter((method) => method === 'session/new')).toHaveLength(1);
      expect(methods.filter((method) => method === 'session/set_model')).toHaveLength(1);
    } finally {
      await adapter.close();
    }
  });

  it('gateway profile 与 DSH_HOME 按会话隔离', async () => {
    const { adapter, sessionId, home } = await setup('happy', 'deepseek', {}, {
      DEEPSEEK_API_KEY: 'deepseek-secret',
      OPENAI_API_KEY: 'openai-secret',
    });
    try {
      const gatewayDir = join(home, 'agents', 'deepseek', sessionId, 'gateway');
      const envFile = join(gatewayDir, 'env.jsonl');
      await adapter.openSession({
        sessionId,
        workspacePath: home,
        env: { FAKE_ACP_ENV_FILE: envFile },
      });
      const events = await collect(adapter.startTurn(deepseekTurnInput(sessionId))).done;
      expect(events.at(-1)).toMatchObject({ type: 'completed' });
      expect(existsSync(join(gatewayDir, 'profiles', 'acp', 'cordis.patch.yml'))).toBe(true);
      const captured = JSON.parse((await readFile(envFile, 'utf8')).trim()) as {
        dshHome: string;
        gatewayToken: string;
        deepseekApiKeyPresent: boolean;
        openaiApiKeyPresent: boolean;
      };
      expect(captured.dshHome).toBe(gatewayDir);
      expect(captured.gatewayToken).toBe('gateway-token-sentinel');
      expect(captured.deepseekApiKeyPresent).toBe(false);
      expect(captured.openaiApiKeyPresent).toBe(false);
    } finally {
      await adapter.close();
    }
  });
});

describe('[multi-agent-adapters/seed-too-large] ACP 上下文超限', () => {
  it('超过上限时返回 context_too_large 且不发送 prompt', async () => {
    const { adapter, sessionId, requestsFile } = await setup('happy', 'gemini', {
      maxContextBytes: 8,
    });
    try {
      const events = await collect(
        adapter.startTurn(turnInput(sessionId, { context: seedBundle() })),
      ).done;
      expect(events.at(-1)).toMatchObject({ type: 'error', code: 'context_too_large' });
      const methods = (await requests(requestsFile)).map((entry) => entry.method);
      expect(methods).not.toContain('session/prompt');
    } finally {
      await adapter.close();
    }
  });
});

describe('[multi-agent-adapters/acp-unavailable] ACP 恢复失败', () => {
  it('resume 不可用且没有播种内容时返回 native_resume_failed', async () => {
    const { adapter, sessionId, home } = await setup('no_resume');
    try {
      const events = await collect(
        adapter.startTurn(
          turnInput(sessionId, {
            nativeContext: nativeRef(sessionId, 'acp-session-9', home),
          }),
        ),
      ).done;
      expect(events.at(-1)).toMatchObject({ type: 'error', code: 'native_resume_failed' });
    } finally {
      await adapter.close();
    }
  });

  it('切回 delta 且 resume 失败时 fail-closed，不新建会话', async () => {
    const { adapter, sessionId, home, requestsFile } = await setup('resume_missing');
    try {
      const events = await collect(
        adapter.startTurn(
          turnInput(sessionId, {
            nativeContext: nativeRef(sessionId, 'acp-session-9', home),
            context: deltaBundle(),
          }),
        ),
      ).done;
      expect(events.at(-1)).toMatchObject({ type: 'error', code: 'native_resume_failed' });
      expect(events.some((event) => event.type === 'native_context')).toBe(false);
      const methods = (await requests(requestsFile)).map((entry) => entry.method);
      expect(methods).toContain('session/resume');
      expect(methods).not.toContain('session/new');
      expect(methods).not.toContain('session/prompt');
    } finally {
      await adapter.close();
    }
  });

  it('全量 seed 且 resume 失败时新建会话并播种完整上下文', async () => {
    const { adapter, sessionId, home, requestsFile } = await setup('resume_missing');
    try {
      const events = await collect(
        adapter.startTurn(
          turnInput(sessionId, {
            nativeContext: nativeRef(sessionId, 'acp-session-9', home),
            context: seedBundle(),
          }),
        ),
      ).done;
      expect(events.find((event) => event.type === 'native_context')).toMatchObject({
        action: 'bound',
      });
      expect(events.at(-1)).toMatchObject({ type: 'completed' });
      const recorded = await requests(requestsFile);
      const methods = recorded.map((entry) => entry.method);
      expect(methods).toContain('session/resume');
      expect(methods).toContain('session/new');
      const prompt = recorded.find((entry) => entry.method === 'session/prompt');
      expect(JSON.stringify(prompt?.params)).toContain('prior answer');
    } finally {
      await adapter.close();
    }
  });

  it('peer 退出且不支持 resume 时下一次全量 seed 新建会话', async () => {
    const { adapter, sessionId, requestsFile } = await setup('no_resume_exit');
    try {
      await collect(
        adapter.startTurn(turnInput(sessionId, { context: seedBundle() })),
      ).done;
      await waitForHealthDown(adapter);
      expect(adapter.nativeContextStatus()?.state).toBe('unavailable');
      const events = await collect(
        adapter.startTurn(turnInput(sessionId, { context: seedBundle() })),
      ).done;
      expect(events.find((event) => event.type === 'native_context')).toMatchObject({
        action: 'bound',
      });
      const methods = (await requests(requestsFile)).map((entry) => entry.method);
      expect(methods.filter((method) => method === 'session/new')).toHaveLength(2);
      expect(methods).not.toContain('session/resume');
      expect(methods).not.toContain('session/load');
    } finally {
      await adapter.close();
    }
  });
});

describe('[multi-agent-adapters/acp-cancel] ACP 取消', () => {
  it('中断后 turn 结束为取消', async () => {
    const { adapter, sessionId } = await setup('hang');
    try {
      const { events, done } = collect(adapter.startTurn(turnInput(sessionId)));
      await waitFor(() => events.some((event) => event.type === 'delta'));
      await adapter.interrupt();
      const all = await Promise.race([
        done,
        new Promise<AgentEvent[]>((_, reject) =>
          setTimeout(() => reject(new Error('cancel timeout')), 2_000),
        ),
      ]);
      expect(all.at(-1)).toMatchObject({ type: 'error', code: 'canceled' });
    } finally {
      await adapter.close();
    }
  });
});

function commandQuery(overrides: Partial<AgentCommandQuery> = {}): AgentCommandQuery {
  return {
    modelRef: { providerId: 'google', modelId: 'default' },
    effort: 'medium',
    ...overrides,
  };
}

describe('[multi-agent-adapters/acp-commands] ACP 命令目录', () => {
  it('probes session/new without sending a prompt and reuses the session', async () => {
    const { adapter, requestsFile } = await setup(
      'happy',
      'gemini',
      {},
      { FAKE_ACP_COMMANDS: '1' },
    );
    try {
      const result = await adapter.listCommands(commandQuery());
      expect(result).toEqual({
        commands: [
          {
            name: 'review',
            description: 'Review changes',
            argumentHint: '<path>',
            source: 'acp',
          },
          { name: 'test', description: 'Run tests', source: 'acp' },
        ],
        state: 'ready',
      });
      const probeRequests = await requests(requestsFile);
      expect(probeRequests.some((entry) => entry.method === 'session/prompt')).toBe(false);
      expect(probeRequests.filter((entry) => entry.method === 'session/new')).toHaveLength(1);

      await collect(adapter.startTurn(turnInput('s1'))).done;
      const turnRequests = await requests(requestsFile);
      expect(turnRequests.filter((entry) => entry.method === 'session/new')).toHaveLength(1);
      expect(turnRequests.filter((entry) => entry.method === 'session/resume')).toHaveLength(0);
      expect(turnRequests.filter((entry) => entry.method === 'session/load')).toHaveLength(0);
      expect(turnRequests.filter((entry) => entry.method === 'session/prompt')).toHaveLength(1);
    } finally {
      await adapter.close();
    }
  });

  it('[provider-adapters/cli-gateway-resume] probe 会话在 peer respawn 后重新 attach', async () => {
    const { adapter, requestsFile } = await setup(
      'happy',
      'gemini',
      {},
      { FAKE_ACP_COMMANDS: '1' },
    );
    try {
      expect((await adapter.listCommands(commandQuery())).state).toBe('ready');
      await collect(
        adapter.startTurn(
          turnInput('s1', {
            route: 'gateway',
            gateway: {
              url: 'http://127.0.0.1:7777',
              token: 'token-1',
              inboundProtocol: 'gemini_generate_content',
            },
          }),
        ),
      ).done;
      const log = await requests(requestsFile);
      expect(log.filter((entry) => entry.method === 'session/new')).toHaveLength(1);
      expect(log.filter((entry) => entry.method === 'session/resume')).toHaveLength(1);
    } finally {
      await adapter.close();
    }
  });

  it('captures commands announced while session/load replays history', async () => {
    const { adapter, home } = await setup(
      'load_only',
      'gemini',
      {},
      { FAKE_ACP_COMMANDS: '1' },
    );
    const nativeSessionId = 'native-1';
    const ref = nativeRef('s1', nativeSessionId, home);
    await adapter.openSession({
      sessionId: 's1',
      workspacePath: home,
      nativeContext: ref,
    });
    try {
      const events = await collect(
        adapter.startTurn(turnInput('s1', { nativeContext: ref })),
      ).done;
      expect(
        events.some(
          (event) => event.type === 'delta' && event.text.includes('REPLAYED'),
        ),
      ).toBe(false);
      const result = await adapter.listCommands(commandQuery({ cachedOnly: true }));
      expect(result.state).toBe('ready');
      expect(result.commands.map((command) => command.name)).toEqual(['review', 'test']);
    } finally {
      await adapter.close();
    }
  });

  it('honors AGENTGO_COMMAND_PROBE=off without starting the peer', async () => {
    const { adapter, requestsFile } = await setup(
      'happy',
      'gemini',
      {},
      { FAKE_ACP_COMMANDS: '1', AGENTGO_COMMAND_PROBE: 'off' },
    );
    try {
      expect(await adapter.listCommands(commandQuery())).toEqual({
        commands: [],
        state: 'unavailable',
        code: 'probe_disabled',
      });
      expect(await requests(requestsFile)).toEqual([]);
    } finally {
      await adapter.close();
    }
  });

  it('supports explicit empty and malformed command lists', async () => {
    const empty = await setup('happy', 'gemini', {}, { FAKE_ACP_COMMANDS: 'empty' });
    try {
      expect(await empty.adapter.listCommands(commandQuery())).toEqual({
        commands: [],
        state: 'ready',
      });
    } finally {
      await empty.adapter.close();
    }

    const malformed = await setup(
      'happy',
      'gemini',
      {},
      { FAKE_ACP_COMMANDS: 'malformed' },
    );
    try {
      const result = await malformed.adapter.listCommands(commandQuery());
      expect(result.state).toBe('ready');
      expect(result.commands).toEqual([
        {
          name: 'review',
          description: '',
          argumentHint: '<path>',
          aliases: ['rv'],
          source: 'acp',
        },
        { name: 'test', description: '', argumentHint: 'args', source: 'acp' },
      ]);
    } finally {
      await malformed.adapter.close();
    }
  });

  it('returns unavailable when the agent never announces commands', async () => {
    const { adapter } = await setup('happy', 'gemini');
    try {
      await adapter.openSession({ sessionId: 's1', workspacePath: '/tmp' });
      const result = await adapter.listCommands(commandQuery({ timeout: 30 }));
      expect(result).toMatchObject({
        state: 'unavailable',
        code: 'commands_not_announced',
      });
    } finally {
      await adapter.close();
    }
  });
});

describe('[multi-agent-adapters/acp-commands-lifecycle] 命令探测生命周期', () => {
  it('does not treat a finished turn as still running', async () => {
    const { adapter } = await setup('happy', 'gemini');
    try {
      await collect(adapter.startTurn(turnInput('s1'))).done;
      const result = await adapter.listCommands(commandQuery({ timeout: 30 }));
      expect(result.code).toBe('commands_not_announced');
    } finally {
      await adapter.close();
    }
  });

});

describe('[multi-agent-adapters/acp-commands-refresh] 刷新重新探测', () => {
  it('replays a resumed session and waits for a fresh announcement', async () => {
    const { adapter, home, requestsFile } = await setup(
      'load_only',
      'gemini',
      {},
      { FAKE_ACP_COMMANDS: '1' },
    );
    const ref = nativeRef('s1', 'native-1', home);
    await adapter.openSession({ sessionId: 's1', workspacePath: home, nativeContext: ref });
    try {
      const first = await adapter.listCommands(commandQuery());
      expect(first.state).toBe('ready');
      const versionBefore = await requests(requestsFile);
      const refreshed = await adapter.listCommands(commandQuery({ refresh: true }));
      expect(refreshed.state).toBe('ready');
      expect(refreshed.commands.map((command) => command.name)).toEqual(['review', 'test']);
      const log = await requests(requestsFile);
      expect(log.filter((entry) => entry.method === 'session/load').length).toBeGreaterThan(
        versionBefore.filter((entry) => entry.method === 'session/load').length,
      );
      expect(log.filter((entry) => entry.method === 'session/new')).toHaveLength(0);
    } finally {
      await adapter.close();
    }
  });

  it('never replays a probe-created session on refresh', async () => {
    const { adapter, requestsFile } = await setup(
      'happy',
      'gemini',
      {},
      { FAKE_ACP_COMMANDS: '1' },
    );
    try {
      expect((await adapter.listCommands(commandQuery())).state).toBe('ready');
      const refreshed = await adapter.listCommands(commandQuery({ refresh: true }));
      expect(refreshed.state).toBe('ready');
      const log = await requests(requestsFile);
      expect(log.filter((entry) => entry.method === 'session/resume')).toHaveLength(0);
      expect(log.filter((entry) => entry.method === 'session/load')).toHaveLength(0);
      expect(log.filter((entry) => entry.method === 'session/new')).toHaveLength(1);
    } finally {
      await adapter.close();
    }
  });
});

describe('[multi-agent-adapters/acp-commands-resumed-attach] 恢复会话先 attach', () => {
  it('attaches a known native session before waiting for commands', async () => {
    const { adapter, home, requestsFile } = await setup(
      'load_only',
      'gemini',
      {},
      { FAKE_ACP_COMMANDS: '1' },
    );
    const ref = nativeRef('s1', 'native-1', home);
    await adapter.openSession({ sessionId: 's1', workspacePath: home, nativeContext: ref });
    try {
      const result = await adapter.listCommands(commandQuery());
      expect(result.state).toBe('ready');
      expect(result.commands.map((command) => command.name)).toEqual(['review', 'test']);
      const log = await requests(requestsFile);
      expect(log.filter((entry) => entry.method === 'session/load')).toHaveLength(1);
      expect(log.filter((entry) => entry.method === 'session/new')).toHaveLength(0);
    } finally {
      await adapter.close();
    }
  });
});

describe('[multi-agent-adapters/acp-commands-gateway] 网关路由探测', () => {
  it('skips active probing on gateway routes without starting the peer', async () => {
    const { adapter, requestsFile } = await setup('happy', 'gemini');
    try {
      expect(
        await adapter.listCommands(commandQuery({ route: 'gateway' })),
      ).toEqual({
        commands: [],
        state: 'unavailable',
        code: 'probe_requires_turn',
      });
      expect(await requests(requestsFile)).toEqual([]);
    } finally {
      await adapter.close();
    }
  });
});

describe('[multi-agent-adapters/acp-command-deferred] 命令轮不播种', () => {
  it('只发送一个原始命令 text block', async () => {
    const { adapter, sessionId, requestsFile } = await setup('happy');
    try {
      const events = await collect(
        adapter.startTurn(turnInput(sessionId, { input: '/clear', command: true })),
      ).done;
      expect(events.some((event) => event.type === 'error')).toBe(false);
      const prompt = (await requests(requestsFile)).find(
        (entry) => entry.method === 'session/prompt',
      );
      const blocks = (prompt?.params as { prompt?: Array<{ text?: string }> } | undefined)?.prompt;
      expect(blocks).toHaveLength(1);
      expect(blocks?.[0]?.text).toBe('/clear');
    } finally {
      await adapter.close();
    }
  });
});

describe('[multi-agent-adapters/acp-command-no-inband-context] 禁止 in-band 上下文', () => {
  it('command 与 context 同时出现时直接失败', async () => {
    const { adapter, sessionId, requestsFile } = await setup('happy');
    try {
      const events = await collect(
        adapter.startTurn(
          turnInput(sessionId, { input: '/clear', command: true, context: seedBundle() }),
        ),
      ).done;
      expect(events).toContainEqual(
        expect.objectContaining({ type: 'error', code: 'context_handoff_failed' }),
      );
      const methods = (await requests(requestsFile)).map((entry) => entry.method);
      expect(methods).not.toContain('session/prompt');
    } finally {
      await adapter.close();
    }
  });
});

describe('[multi-agent-adapters/acp-command-resume-fallback] 命令轮恢复失败', () => {
  it('attach 失败时新建会话并执行命令', async () => {
    const { adapter, sessionId, requestsFile } = await setup('no_resume');
    try {
      const events = await collect(
        adapter.startTurn(
          turnInput(sessionId, {
            input: '/clear',
            command: true,
            nativeContext: nativeRef(sessionId, 'acp-session-9', '/tmp'),
          }),
        ),
      ).done;
      expect(events.some((event) => event.type === 'error')).toBe(false);
      const recorded = await requests(requestsFile);
      const methods = recorded.map((entry) => entry.method);
      expect(methods).toContain('session/new');
      const prompt = recorded.find((entry) => entry.method === 'session/prompt');
      const blocks = (prompt?.params as { prompt?: Array<{ text?: string }> } | undefined)?.prompt;
      expect(blocks).toHaveLength(1);
      expect(blocks?.[0]?.text).toBe('/clear');
    } finally {
      await adapter.close();
    }
  });
});

describe('[multi-agent-adapters/acp-command-reset] ACP 重置能力', () => {
  it('Qwen 声明 clear/reset/new，Gemini 不声明', async () => {
    const qwen = await setup('happy', 'qwen');
    try {
      expect(qwen.adapter.nativeContextCapabilities().resetCommands).toEqual([
        'clear',
        'reset',
        'new',
      ]);
    } finally {
      await qwen.adapter.close();
    }
    const gemini = await setup('happy', 'gemini');
    try {
      expect(gemini.adapter.nativeContextCapabilities().resetCommands).toBeUndefined();
    } finally {
      await gemini.adapter.close();
    }
  });
});

describe('[provider-adapters/descriptor-steering-unsupported] ACP 不支持运行中追加输入', () => {
  it('descriptor 不声明 steering 且不实现 steer', async () => {
    const { adapter } = await setup();
    try {
      expect(adapter.describe().capabilities.steering).toBeFalsy();
      expect('steer' in adapter).toBe(false);
    } finally {
      await adapter.close();
    }
  });
});

describe('[multi-agent-adapters/acp-plan] ACP 计划审批', () => {
  it('[multi-agent-adapters/acp-plan-proposed] 最终文本作为计划正文', async () => {
    const { adapter, sessionId } = await setup('happy', 'opencode');
    try {
      expect(adapter.describe().planApproval).toMatchObject({
        placement: 'post_turn',
        options: [
          { id: 'implement', kind: 'approve', targetMode: 'build' },
          { id: 'stay', kind: 'reject' },
        ],
        implementPrompt: 'Implement the plan.',
      });
      const events = await collect(
        adapter.startTurn(
          turnInput(sessionId, {
            agentId: 'opencode',
            modelRef: { providerId: 'opencode', modelId: 'default' },
            mode: 'plan',
          }),
        ),
      ).done;
      const proposed = events.find(
        (event): event is Extract<AgentEvent, { type: 'plan_proposed' }> =>
          event.type === 'plan_proposed',
      );
      expect(proposed).toMatchObject({
        text: 'hello world',
        source: 'final_text',
      });
      const proposedIndex = events.findIndex((event) => event.type === 'plan_proposed');
      const completedIndex = events.findIndex((event) => event.type === 'completed');
      expect(proposedIndex).toBeGreaterThan(-1);
      expect(proposedIndex).toBeLessThan(completedIndex);
    } finally {
      await adapter.close();
    }
  });

  it('非 plan 轮不产生 plan_proposed', async () => {
    const { adapter, sessionId } = await setup('happy', 'opencode');
    try {
      const events = await collect(
        adapter.startTurn(
          turnInput(sessionId, {
            agentId: 'opencode',
            modelRef: { providerId: 'opencode', modelId: 'default' },
            mode: 'build',
          }),
        ),
      ).done;
      expect(events.some((event) => event.type === 'plan_proposed')).toBe(false);
    } finally {
      await adapter.close();
    }
  });

  it('不声明 plan 的适配器不提供计划审批', async () => {
    const { adapter } = await setup('happy', 'gemini');
    try {
      expect(adapter.describe().planApproval).toBeUndefined();
    } finally {
      await adapter.close();
    }
  });

  it('[multi-agent-adapters/acp-plan-fresh-unsupported] fresh context 拒绝', async () => {
    const { adapter, sessionId, requestsFile } = await setup('happy', 'opencode');
    try {
      const events = await collect(
        adapter.startTurn(
          turnInput(sessionId, {
            agentId: 'opencode',
            modelRef: { providerId: 'opencode', modelId: 'default' },
            mode: 'build',
            freshNativeContext: true,
          }),
        ),
      ).done;
      expect(events).toEqual([
        {
          type: 'error',
          message: 'ACP does not support fresh native context',
          code: 'fresh_context_unsupported',
        },
      ]);
      expect((await requests(requestsFile)).some((entry) => entry.method === 'session/prompt')).toBe(
        false,
      );
    } finally {
      await adapter.close();
    }
  });

  it('[multi-agent-adapters/acp-plan-implement] prompt 前应用目标模式', async () => {
    const { adapter, sessionId, requestsFile } = await setup(
      'happy',
      'opencode',
      {},
      { FAKE_ACP_AVAILABLE_MODES: 'build,plan' },
    );
    try {
      await collect(
        adapter.startTurn(
          turnInput(sessionId, {
            agentId: 'opencode',
            modelRef: { providerId: 'opencode', modelId: 'default' },
            mode: 'plan',
            turnId: 'turn-plan',
          }),
        ),
      ).done;
      await collect(
        adapter.startTurn(
          turnInput(sessionId, {
            agentId: 'opencode',
            modelRef: { providerId: 'opencode', modelId: 'default' },
            mode: 'build',
            turnId: 'turn-implement',
            input: 'Implement the plan.',
          }),
        ),
      ).done;
      const entries = await requests(requestsFile);
      const setModeIndex = entries.findIndex(
        (entry) =>
          entry.method === 'session/set_mode' &&
          JSON.stringify(entry.params).includes('"build"'),
      );
      const promptIndex = entries.findIndex(
        (entry) =>
          entry.method === 'session/prompt' &&
          JSON.stringify(entry.params).includes('Implement the plan.'),
      );
      expect(setModeIndex).toBeGreaterThan(-1);
      expect(promptIndex).toBeGreaterThan(setModeIndex);
      expect(entries[setModeIndex]?.params).toMatchObject({ modeId: 'build' });
    } finally {
      await adapter.close();
    }
  });
});

describe('[multi-agent-adapters/acp-auto-compact] ACP CLI 压缩记录', () => {
  function qwenCompactionLine(summary: string): string {
    return JSON.stringify({
      type: 'system',
      subtype: 'chat_compression',
      systemPayload: {
        contextPrefixLength: 0,
        compressedHistory: [
          {
            role: 'user',
            parts: [
              {
                text: `${summary}\n\nResume the prior task using the summary above. Continue from the last in-flight step.`,
              },
            ],
          },
        ],
      },
    });
  }

  function qwenChatFile(qwenHome: string, workspace: string): string {
    const chats = join(qwenHome, 'projects', sanitizeCwd(workspace), 'chats');
    mkdirSync(chats, { recursive: true });
    const file = join(chats, 'acp-session-1.jsonl');
    writeFileSync(file, `${JSON.stringify({ sessionId: 'acp-session-1' })}\n`);
    return file;
  }

  it('[multi-agent-adapters/acp-auto-compact-detected] emits context_compaction in stream order when Qwen compresses automatically', async () => {
    const qwenHome = await mkdtemp(join(tmpdir(), 'agentgo-qwen-home-'));
    homes.push(qwenHome);
    const line = qwenCompactionLine('Qwen auto summary.');
    const { adapter } = await setup('happy', 'qwen', {}, (home) => ({
      QWEN_HOME: qwenHome,
      FAKE_ACP_AUTO_COMPACT_PATH: qwenChatFile(qwenHome, home),
      FAKE_ACP_AUTO_COMPACT_LINE: line,
      FAKE_ACP_AUTO_COMPACT_DELAY_MS: '350',
    }));
    try {
      const events = await collect(adapter.startTurn(turnInput('s1'))).done;
      const firstIndex = events.findIndex(
        (event) => event.type === 'delta' && event.text === 'hello ',
      );
      const markerIndex = events.findIndex((event) => event.type === 'context_compaction');
      const secondIndex = events.findIndex(
        (event) => event.type === 'delta' && event.text === 'world',
      );
      expect(markerIndex).toBeGreaterThan(firstIndex);
      expect(secondIndex).toBeGreaterThan(markerIndex);
      expect(events[markerIndex]).toEqual({
        type: 'context_compaction',
        summary: 'Qwen auto summary.',
      });
    } finally {
      await adapter.close();
    }
  });

  it('[multi-agent-adapters/acp-compact-command] emits context_compaction for a /compress command turn before completing', async () => {
    const qwenHome = await mkdtemp(join(tmpdir(), 'agentgo-qwen-home-'));
    homes.push(qwenHome);
    const line = qwenCompactionLine('Qwen command summary.');
    const { adapter } = await setup('happy', 'qwen', {}, (home) => ({
      QWEN_HOME: qwenHome,
      FAKE_ACP_AUTO_COMPACT_PATH: qwenChatFile(qwenHome, home),
      FAKE_ACP_AUTO_COMPACT_LINE: line,
    }));
    try {
      const events = await collect(
        adapter.startTurn(turnInput('s1', { input: '/compress', command: true })),
      ).done;
      const markerIndex = events.findIndex((event) => event.type === 'context_compaction');
      const completedIndex = events.findIndex((event) => event.type === 'completed');
      expect(events[markerIndex]).toEqual({
        type: 'context_compaction',
        summary: 'Qwen command summary.',
      });
      expect(completedIndex).toBeGreaterThan(markerIndex);
    } finally {
      await adapter.close();
    }
  });

  it('[multi-agent-adapters/acp-compact-async-settle] holds a Kimi /compact command turn until the background compaction record lands', async () => {
    const kimiHome = await mkdtemp(join(tmpdir(), 'agentgo-kimi-home-'));
    homes.push(kimiHome);
    const wireDir = join(kimiHome, 'sessions', 'ws', 'acp-session-1', 'agents', 'main');
    mkdirSync(wireDir, { recursive: true });
    const wire = join(wireDir, 'wire.jsonl');
    writeFileSync(wire, '');
    const { adapter } = await setup('happy', 'kimi', {}, {
      KIMI_CODE_HOME: kimiHome,
      FAKE_ACP_ASYNC_COMPACT_PATH: wire,
      FAKE_ACP_ASYNC_COMPACT_LINE: JSON.stringify({
        type: 'context.apply_compaction',
        summary: 'Kimi async summary.',
        compactedCount: 3,
      }),
      FAKE_ACP_ASYNC_COMPACT_DELAY_MS: '150',
    });
    try {
      const events = await collect(
        adapter.startTurn(
          turnInput('s1', {
            input: '/compact',
            command: true,
            agentId: 'kimi',
            modelRef: { providerId: 'moonshot', modelId: 'default' },
          }),
        ),
      ).done;
      const markerIndex = events.findIndex((event) => event.type === 'context_compaction');
      const completedIndex = events.findIndex((event) => event.type === 'completed');
      expect(events[markerIndex]).toEqual({
        type: 'context_compaction',
        summary: 'Kimi async summary.',
      });
      expect(completedIndex).toBeGreaterThan(markerIndex);
    } finally {
      await adapter.close();
    }
  });

  it('[multi-agent-adapters/acp-compact-async-settle] stops waiting for the compaction record when the turn is interrupted', async () => {
    const kimiHome = await mkdtemp(join(tmpdir(), 'agentgo-kimi-home-'));
    homes.push(kimiHome);
    const { adapter } = await setup('happy', 'kimi', {}, { KIMI_CODE_HOME: kimiHome });
    const input = turnInput('s1', {
      input: '/compact',
      command: true,
      agentId: 'kimi',
      modelRef: { providerId: 'moonshot', modelId: 'default' },
    });
    const { done } = collect(adapter.startTurn(input));
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 150));
    await adapter.interrupt();
    const events = await done;
    expect(events.some((event) => event.type === 'context_compaction')).toBe(false);
    expect(events.some((event) => event.type === 'error' && event.code === 'canceled')).toBe(true);
  });

  it('[multi-agent-adapters/acp-compact-async-settle] gives up waiting after the bounded settle timeout', async () => {
    const kimiHome = await mkdtemp(join(tmpdir(), 'agentgo-kimi-home-'));
    homes.push(kimiHome);
    const kimi = ACP_AGENT_DEFINITIONS.find((candidate) => candidate.id === 'kimi');
    if (kimi === undefined) throw new Error('missing kimi definition');
    const { adapter } = await setup(
      'happy',
      'kimi',
      { definition: { ...kimi, compaction: { commands: ['compact'], settleTimeoutMs: 150 } } },
      { KIMI_CODE_HOME: kimiHome },
    );
    const started = Date.now();
    const events = await collect(
      adapter.startTurn(
        turnInput('s1', {
          input: '/compact',
          command: true,
          agentId: 'kimi',
          modelRef: { providerId: 'moonshot', modelId: 'default' },
        }),
      ),
    ).done;
    expect(Date.now() - started).toBeGreaterThanOrEqual(140);
    expect(events.some((event) => event.type === 'context_compaction')).toBe(false);
    expect(events.at(-1)?.type).toBe('completed');
  });

  it('[multi-agent-adapters/acp-compact-store-unreadable] completes without a marker when no compaction record appears', async () => {
    const kimiHome = await mkdtemp(join(tmpdir(), 'agentgo-kimi-home-'));
    homes.push(kimiHome);
    const { adapter } = await setup('happy', 'kimi', {}, { KIMI_CODE_HOME: kimiHome });
    try {
      const events = await collect(
        adapter.startTurn(turnInput('s1', { input: '/status', command: true })),
      ).done;
      expect(events.some((event) => event.type === 'context_compaction')).toBe(false);
      expect(events.at(-1)?.type).toBe('completed');
    } finally {
      await adapter.close();
    }
  });
});
