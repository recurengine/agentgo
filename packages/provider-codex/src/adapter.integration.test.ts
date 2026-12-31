import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { buildContextBundle } from '@agentgo/core/context';
import type { TranscriptItem } from '@agentgo/core/transcript';
import type { AgentEvent, NativeContextRef, TurnInput } from '@agentgo/provider';
import { CodexProviderAdapter } from './adapter.js';
import { CODEX_TOOL_PAYLOAD_MAX_CHARS } from './context.js';

const fixturePath = resolve(dirname(fileURLToPath(import.meta.url)), '../../../tests/fixtures/fake-codex-app-server/index.mjs');
const homes: string[] = [];

afterEach(async () => {
  await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })));
});

async function setup(mode: string, sessionId = 'codex-session', extraEnv: Record<string, string> = {}) {
  const home = await mkdtemp(join(tmpdir(), 'agentgo-codex-'));
  homes.push(home);
  const requestsFile = join(home, 'requests.jsonl');
  const pidFile = join(home, 'codex.pid');
  const tokenFile = join(home, 'tokens.txt');
  const adapter = new CodexProviderAdapter({
    home,
    command: process.execPath,
    args: [fixturePath],
    baseEnv: {
      PATH: process.env.PATH,
      CODEX_HOME: join(home, 'codex-home'),
      FAKE_CODEX_MODE: mode,
      FAKE_CODEX_REQUESTS_FILE: requestsFile,
      FAKE_CODEX_PID_FILE: pidFile,
      FAKE_CODEX_TOKEN_FILE: tokenFile,
      ...extraEnv,
    },
  });
  await adapter.openSession({ sessionId, workspacePath: home });
  return { adapter, home, requestsFile, pidFile, tokenFile, sessionId };
}

function turnInput(sessionId: string, overrides: Partial<TurnInput> = {}): TurnInput {
  return {
    sessionId,
    turnId: 'turn-1',
    agentId: 'codex',
    input: 'hello',
    modelRef: { providerId: 'openai', modelId: 'default' },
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

async function waitFor(condition: () => boolean, timeout = 5_000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (condition()) return;
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 10));
  }
  throw new Error('waitFor timeout');
}

async function waitForRequest(file: string, method: string): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < 5_000) {
    const entries = await requests(file);
    if (entries.some((entry) => entry.method === method)) return;
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 10));
  }
  throw new Error(`waitForRequest timeout: ${method}`);
}

async function requests(file: string): Promise<Array<{ method: string | null; params: unknown }>> {
  try {
    return (await readFile(file, 'utf8'))
      .split('\n')
      .filter((line) => line.trim().length > 0)
      .map((line) => JSON.parse(line) as { method: string | null; params: unknown });
  } catch {
    return [];
  }
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe('[codex-adapter/stream-events] Codex 流式事件', () => {  it('归一化 delta/usage/completed，不暴露原始帧', async () => {
    const { adapter, sessionId } = await setup('happy');
    try {
      const events = (
        await collect(adapter.startTurn(turnInput(sessionId))).done
      ).filter((event) => event.type !== 'native_context');
      expect(events).toEqual([
        { type: 'delta', text: 'hello ', provider: 'openai', itemId: 'msg-1' },
        { type: 'delta', text: 'world', provider: 'openai', itemId: 'msg-1' },
        { type: 'context_usage', usedTokens: 5, windowTokens: 258_000 },
        { type: 'usage', inputTokens: 3, cachedInputTokens: 0, outputTokens: 2, requestCount: 1 },
        { type: 'completed', text: '' },
      ]);
      expect(JSON.stringify(events)).not.toContain('jsonrpc');
    } finally {
      await adapter.close();
    }
  });

  it('[codex-adapter/subagent-thread-isolation] 子代理线程通知不结束主 turn', async () => {
    const { adapter, sessionId } = await setup('subagent_thread');
    try {
      const events = (
        await collect(adapter.startTurn(turnInput(sessionId))).done
      ).filter((event) => event.type !== 'native_context');
      expect(events).toEqual([
        { type: 'delta', text: 'hello ', provider: 'openai', itemId: 'msg-1' },
        { type: 'delta', text: 'world', provider: 'openai', itemId: 'msg-1' },
        { type: 'context_usage', usedTokens: 5, windowTokens: 258_000 },
        { type: 'usage', inputTokens: 3, cachedInputTokens: 0, outputTokens: 2, requestCount: 1 },
        { type: 'delta', text: 'still ', provider: 'openai', itemId: 'msg-1' },
        { type: 'delta', text: 'working', provider: 'openai', itemId: 'msg-1' },
        { type: 'context_usage', usedTokens: 5, windowTokens: 258_000 },
        { type: 'usage', inputTokens: 3, cachedInputTokens: 0, outputTokens: 2, requestCount: 1 },
        { type: 'completed', text: '' },
      ]);
      expect(JSON.stringify(events)).not.toContain('subagent');
    } finally {
      await adapter.close();
    }
  });

  it('[codex-adapter/per-response-usage] 累计增量逐通知产出，缓存与请求数正确', async () => {
    const { adapter, sessionId } = await setup('usage_multi');
    try {
      const events = (
        await collect(adapter.startTurn(turnInput(sessionId))).done
      ).filter((event) => event.type !== 'native_context');
      expect(events).toEqual([
        { type: 'delta', text: 'hello ', provider: 'openai', itemId: 'msg-1' },
        { type: 'delta', text: 'world', provider: 'openai', itemId: 'msg-1' },
        { type: 'context_usage', usedTokens: 5, windowTokens: 258_000 },
        { type: 'usage', inputTokens: 3, cachedInputTokens: 0, outputTokens: 2, requestCount: 1 },
        { type: 'context_usage', usedTokens: 5, windowTokens: 258_000 },
        { type: 'usage', inputTokens: 4, cachedInputTokens: 2, outputTokens: 1, requestCount: 1 },
        { type: 'completed', text: '' },
      ]);
    } finally {
      await adapter.close();
    }
  });

  it('[codex-adapter/per-response-usage] 第二个 turn 以首个 turn 的累计值为基线', async () => {
    const { adapter, sessionId } = await setup('happy');
    try {
      const first = (
        await collect(adapter.startTurn(turnInput(sessionId))).done
      ).filter((event) => event.type === 'usage');
      const second = (
        await collect(
          adapter.startTurn(turnInput(sessionId, { turnId: 'turn-2' })),
        ).done
      ).filter((event) => event.type === 'usage');
      expect(first).toEqual([
        { type: 'usage', inputTokens: 3, cachedInputTokens: 0, outputTokens: 2, requestCount: 1 },
      ]);
      expect(second).toEqual([
        { type: 'usage', inputTokens: 3, cachedInputTokens: 0, outputTokens: 2, requestCount: 1 },
      ]);
    } finally {
      await adapter.close();
    }
  });
});

describe('[codex-adapter/native-direct-endpoint] 官方 provider', () => {
  it('native 路由固定使用内置 openai provider', async () => {
    const { adapter, sessionId, requestsFile } = await setup('happy');
    try {
      await collect(adapter.startTurn(turnInput(sessionId))).done;
      const start = (await requests(requestsFile)).find(
        (entry) => entry.method === 'thread/start',
      );
      expect((start?.params as { modelProvider?: string }).modelProvider).toBe('openai');
    } finally {
      await adapter.close();
    }
  });
});

describe('[codex-adapter/approvals] 审批桥', () => {
  it('允许后 turn 完成', async () => {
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

describe('[codex-adapter/restart-model-switch] 模型/effort', () => {
  it('声明 restart 且每轮 turn/start 使用当前快照', async () => {
    const { adapter, sessionId, requestsFile } = await setup('happy');
    try {
      expect(adapter.describe()).toMatchObject({
        execModeSwitch: 'restart',
        modelSwitchTiming: 'restart',
      });
      await collect(
        adapter.startTurn(
          turnInput(sessionId, {
            modelRef: { providerId: 'openai', modelId: 'gpt-5.1-codex' },
            effort: 'high',
          }),
        ),
      ).done;
      await collect(
        adapter.startTurn(turnInput(sessionId, { turnId: 'turn-2', effort: 'low' })),
      ).done;
      await collect(
        adapter.startTurn(turnInput(sessionId, { turnId: 'turn-3', effort: 'ultra' })),
      ).done;
      const recorded = (await requests(requestsFile)).filter(
        (entry) => entry.method === 'turn/start',
      );
      expect(recorded).toHaveLength(3);
      expect(recorded[0]?.params).toMatchObject({ model: 'gpt-5.1-codex', effort: 'high' });
      expect(recorded[1]?.params).toMatchObject({ effort: 'low' });
      expect(recorded[2]?.params).toMatchObject({ effort: 'ultra' });
      expect((recorded[1]?.params as { model?: string }).model).toBeUndefined();
    } finally {
      await adapter.close();
    }
  });
});

describe('[codex-adapter/mode-plan] 协作模式映射', () => {
  it('plan 轮携带 collaborationMode 且无审批/沙箱覆盖', async () => {
    const { adapter, sessionId, requestsFile } = await setup('happy');
    try {
      await collect(adapter.startTurn(turnInput(sessionId, { mode: 'plan' }))).done;
      const turnStart = (await requests(requestsFile)).find(
        (entry) => entry.method === 'turn/start',
      );
      expect(turnStart?.params).toMatchObject({
        collaborationMode: {
          mode: 'plan',
          settings: {
            model: 'gpt-5.1-codex',
            reasoning_effort: 'medium',
            developer_instructions: null,
          },
        },
      });
      const params = turnStart?.params as Record<string, unknown>;
      expect(params.approvalPolicy).toBeUndefined();
      expect(params.sandboxPolicy).toBeUndefined();
      expect(params.approvalsReviewer).toBe('user');
    } finally {
      await adapter.close();
    }
  });

  it('[codex-adapter/mode-default] 新线程 default 轮不追加 collaborationMode', async () => {
    const { adapter, sessionId, requestsFile } = await setup('happy');
    try {
      await collect(adapter.startTurn(turnInput(sessionId, { mode: 'default' }))).done;
      const turnStart = (await requests(requestsFile)).find(
        (entry) => entry.method === 'turn/start',
      );
      const params = turnStart?.params as Record<string, unknown>;
      expect(params.collaborationMode).toBeUndefined();
      expect(params.approvalPolicy).toBeUndefined();
      expect(params.sandboxPolicy).toBeUndefined();
      expect(params.approvalsReviewer).toBe('user');
    } finally {
      await adapter.close();
    }
  });

  it('[codex-adapter/mode-reset] plan 后 default 轮发送复位', async () => {
    const { adapter, sessionId, requestsFile } = await setup('happy');
    try {
      await collect(adapter.startTurn(turnInput(sessionId, { mode: 'plan' }))).done;
      await collect(adapter.startTurn(turnInput(sessionId, { mode: 'default' }))).done;
      const turnStarts = (await requests(requestsFile)).filter(
        (entry) => entry.method === 'turn/start',
      );
      expect(turnStarts).toHaveLength(2);
      expect((turnStarts[0]?.params as { collaborationMode?: unknown }).collaborationMode).toMatchObject({
        mode: 'plan',
      });
      expect((turnStarts[1]?.params as { collaborationMode?: unknown }).collaborationMode).toMatchObject({
        mode: 'default',
      });
    } finally {
      await adapter.close();
    }
  });

  it('[codex-adapter/mode-auto] auto 轮携带 auto_review 且不请求用户审批', async () => {
    const { adapter, sessionId, requestsFile } = await setup('auto_review');
    try {
      const events = await collect(
        adapter.startTurn(turnInput(sessionId, { mode: 'auto' })),
      ).done;
      expect(events.some((event) => event.type === 'permission_request')).toBe(false);
      expect(events.at(-1)).toMatchObject({ type: 'completed' });
      const entries = await requests(requestsFile);
      const threadStart = entries.find((entry) => entry.method === 'thread/start');
      expect(
        (threadStart?.params as Record<string, unknown>).approvalsReviewer,
      ).toBe('auto_review');
      const turnStart = entries.find((entry) => entry.method === 'turn/start');
      const params = turnStart?.params as Record<string, unknown>;
      expect(params.approvalsReviewer).toBe('auto_review');
      expect(params.collaborationMode).toBeUndefined();
      expect(params.approvalPolicy).toBeUndefined();
      expect(params.sandboxPolicy).toBeUndefined();
    } finally {
      await adapter.close();
    }
  });

  it('[codex-adapter/mode-auto] /status 显示 auto 模式', async () => {
    const { adapter, sessionId } = await setup('happy');
    try {
      const events = await collect(
        adapter.startTurn(
          turnInput(sessionId, { mode: 'auto', command: true, input: '/status' }),
        ),
      ).done;
      const local = events.find(
        (event): event is Extract<AgentEvent, { type: 'local_command' }> =>
          event.type === 'local_command',
      );
      expect(local?.name).toBe('status');
      expect(local?.output).toContain('Mode: auto');
    } finally {
      await adapter.close();
    }
  });

  it('[codex-adapter/mode-auto-resume] thread/resume 携带 auto_review', async () => {
    const { adapter, sessionId, requestsFile, home } = await setup('happy');
    try {
      await collect(
        adapter.startTurn(
          turnInput(sessionId, {
            mode: 'auto',
            nativeContext: {
              logicalSessionId: sessionId,
              agentId: 'codex',
              route: 'native',
              nativeSessionId: 'thread-7',
              kind: 'codex-thread',
              workspacePath: home,
              coveredThroughSeq: 0,
            },
          }),
        ),
      ).done;
      const resume = (await requests(requestsFile)).find(
        (entry) => entry.method === 'thread/resume',
      );
      expect((resume?.params as Record<string, unknown>).approvalsReviewer).toBe(
        'auto_review',
      );
    } finally {
      await adapter.close();
    }
  });

  it('[codex-adapter/mode-auto-reset] auto 后切回其它模式显式 user', async () => {
    const { adapter, sessionId, requestsFile } = await setup('happy');
    try {
      await collect(adapter.startTurn(turnInput(sessionId, { mode: 'auto' }))).done;
      await collect(
        adapter.startTurn(turnInput(sessionId, { mode: 'plan', turnId: 'turn-2' })),
      ).done;
      await collect(
        adapter.startTurn(turnInput(sessionId, { mode: 'default', turnId: 'turn-3' })),
      ).done;
      const turnStarts = (await requests(requestsFile)).filter(
        (entry) => entry.method === 'turn/start',
      );
      expect(
        turnStarts.map(
          (entry) => (entry.params as Record<string, unknown>).approvalsReviewer,
        ),
      ).toEqual(['auto_review', 'user', 'user']);
      expect(
        (
          turnStarts[1]?.params as {
            collaborationMode?: { mode?: string };
          }
        ).collaborationMode?.mode,
      ).toBe('plan');
      expect(
        (
          turnStarts[2]?.params as {
            collaborationMode?: { mode?: string };
          }
        ).collaborationMode?.mode,
      ).toBe('default');
    } finally {
      await adapter.close();
    }
  });

  it('[codex-adapter/mode-invalid] 权限档返回 invalid_mode 且不发送 turn/start', async () => {
    for (const mode of ['readOnly', 'bypassPermissions']) {
      const { adapter, sessionId, requestsFile } = await setup('happy');
      try {
        const events = await collect(adapter.startTurn(turnInput(sessionId, { mode }))).done;
        expect(events).toEqual([
          { type: 'error', message: `mode not supported: ${mode}`, code: 'invalid_mode' },
        ]);
        const turnStarts = (await requests(requestsFile)).filter(
          (entry) => entry.method === 'turn/start',
        );
        expect(turnStarts).toHaveLength(0);
      } finally {
        await adapter.close();
      }
    }
  });

  it('[codex-adapter/mode-unsupported] experimental 不可用时 plan fail-closed', async () => {
    const { adapter, sessionId, requestsFile } = await setup('experimental_rejected');
    try {
      const events = await collect(adapter.startTurn(turnInput(sessionId, { mode: 'plan' })))
        .done;
      expect(events).toEqual([
        {
          type: 'error',
          message: 'codex app-server does not support experimental plan mode',
          code: 'upstream_error',
        },
      ]);
      const turnStarts = (await requests(requestsFile)).filter(
        (entry) => entry.method === 'turn/start',
      );
      expect(turnStarts).toHaveLength(0);
    } finally {
      await adapter.close();
    }
  });

  it('[codex-adapter/mode-events] plan 输出归一化', async () => {
    const { adapter, sessionId } = await setup('happy');
    try {
      const events = await collect(adapter.startTurn(turnInput(sessionId, { mode: 'plan' }))).done;
      const deltaText = events
        .filter((event): event is Extract<AgentEvent, { type: 'delta' }> => event.type === 'delta')
        .map((event) => event.text)
        .join('');
      expect(deltaText).toContain('# Final plan');
      const planItem = events.find(
        (event) =>
          event.type === 'item_completed' &&
          event.item.type === 'agentMessage' &&
          event.item.text.includes('# Final plan'),
      );
      expect(planItem).toMatchObject({
        item: { type: 'agentMessage', text: '# Final plan\n- first\n- second\n' },
      });
      expect(
        events.some((event) => event.type === 'item_completed' && event.item.type === 'raw'),
      ).toBe(false);
    } finally {
      await adapter.close();
    }
  });
});

describe('[codex-adapter/plan-tag-stripped] 计划标签不重复渲染', () => {
  it('剥离 <proposed_plan>，只保留解析后的 plan item 正文', async () => {
    const { adapter, sessionId } = await setup('happy');
    try {
      const events = await collect(adapter.startTurn(turnInput(sessionId, { mode: 'plan' }))).done;
      const deltaText = events
        .filter((event): event is Extract<AgentEvent, { type: 'delta' }> => event.type === 'delta')
        .map((event) => event.text)
        .join('');
      expect(deltaText).toContain('# Final plan');
      expect(deltaText).not.toContain('proposed_plan');

      const messages = events.filter(
        (event): event is Extract<AgentEvent, { type: 'item_completed' }> =>
          event.type === 'item_completed',
      );
      const messageText = (event: Extract<AgentEvent, { type: 'item_completed' }>) =>
        event.item.type === 'agentMessage' ? event.item.text : undefined;
      const planMessages = messages.filter((event) =>
        (messageText(event) ?? '').includes('# Final plan'),
      );
      expect(planMessages).toHaveLength(1);
      expect(messageText(planMessages[0]!)).toBe('# Final plan\n- first\n- second\n');
      expect(
        messages.some((event) => (messageText(event) ?? '').includes('<proposed_plan>')),
      ).toBe(false);
      expect(messages.some((event) => event.item.id === 'msg-plan-1')).toBe(false);

      const proposed = events.find(
        (event): event is Extract<AgentEvent, { type: 'plan_proposed' }> =>
          event.type === 'plan_proposed',
      );
      expect(proposed).toMatchObject({ text: '# Final plan\n- first\n- second\n' });
    } finally {
      await adapter.close();
    }
  });

  it('[codex-adapter/plan-tag-only-fallback] 仅 tagged message 时用块内正文生成 plan_proposed', async () => {
    const { adapter, sessionId } = await setup('plan_tags_only');
    try {
      const events = await collect(adapter.startTurn(turnInput(sessionId, { mode: 'plan' }))).done;
      const proposed = events.find(
        (event): event is Extract<AgentEvent, { type: 'plan_proposed' }> =>
          event.type === 'plan_proposed',
      );
      expect(proposed).toMatchObject({ text: '# Final plan\n- first\n- second' });
      const deltaText = events
        .filter((event): event is Extract<AgentEvent, { type: 'delta' }> => event.type === 'delta')
        .map((event) => event.text)
        .join('');
      expect(deltaText).not.toContain('proposed_plan');
      const messages = events.filter(
        (event): event is Extract<AgentEvent, { type: 'item_completed' }> =>
          event.type === 'item_completed',
      );
      expect(
        messages.some(
          (event) =>
            event.item.type === 'agentMessage' &&
            (event.item.text.includes('# Final plan') ||
              event.item.text.includes('<proposed_plan>')),
        ),
      ).toBe(false);
    } finally {
      await adapter.close();
    }
  });

  it('[codex-adapter/plan-tag-default-mode] 非 plan 轮不剥离标签', async () => {
    const { adapter, sessionId } = await setup('tagged_message');
    try {
      const events = await collect(adapter.startTurn(turnInput(sessionId))).done;
      const deltaText = events
        .filter((event): event is Extract<AgentEvent, { type: 'delta' }> => event.type === 'delta')
        .map((event) => event.text)
        .join('');
      expect(deltaText).toContain('<proposed_plan>kept</proposed_plan>');
      const messages = events.filter(
        (event): event is Extract<AgentEvent, { type: 'item_completed' }> =>
          event.type === 'item_completed',
      );
      expect(
        messages.some(
          (event) =>
            event.item.type === 'agentMessage' &&
            event.item.text.includes('<proposed_plan>kept</proposed_plan>'),
        ),
      ).toBe(true);
      expect(
        events.some((event) => event.type === 'plan_proposed'),
      ).toBe(false);
    } finally {
      await adapter.close();
    }
  });
});

describe('[codex-adapter/resume] 线程复用', () => {
  it('第二个 turn 不重新 thread/start', async () => {
    const { adapter, sessionId, requestsFile } = await setup('happy');
    try {
      await collect(adapter.startTurn(turnInput(sessionId))).done;
      await collect(adapter.startTurn(turnInput(sessionId, { turnId: 'turn-2' }))).done;
      const recorded = await requests(requestsFile);
      expect(recorded.filter((entry) => entry.method === 'thread/start')).toHaveLength(1);
      const turns = recorded.filter((entry) => entry.method === 'turn/start');
      expect(turns).toHaveLength(2);
      expect((turns[1]?.params as { threadId?: string }).threadId).toBe(
        (turns[0]?.params as { threadId?: string }).threadId,
      );
    } finally {
      await adapter.close();
    }
  });
});

describe('[codex-adapter/interrupt-cleanup] 中断清理', () => {
  it('中断后停止并清理进程', async () => {
    const { adapter, sessionId, pidFile } = await setup('hang');
    try {
      const { events, done } = collect(adapter.startTurn(turnInput(sessionId)));
      await waitFor(() => events.some((event) => event.type === 'delta'));
      const pid = Number((await readFile(pidFile, 'utf8')).trim());
      await adapter.interrupt();
      const all = await Promise.race([
        done,
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('interrupt timeout')), 3_000),
        ),
      ]);
      expect(all.at(-1)).toMatchObject({ type: 'error', code: 'canceled' });
      await adapter.close();
      await waitFor(() => !isAlive(pid));
    } finally {
      await adapter.close();
    }
  });
});

describe('[codex-adapter/error-mapping] 错误映射', () => {
  it('未授权映射为 authentication_failed', async () => {
    const { adapter, sessionId } = await setup('error');
    try {
      const events = await collect(adapter.startTurn(turnInput(sessionId))).done;
      expect(events.at(-1)).toMatchObject({
        type: 'error',
        code: 'authentication_failed',
      });
    } finally {
      await adapter.close();
    }
  });

  it('error 通知展示具体原因并映射错误码', async () => {
    const { adapter, sessionId } = await setup('error_notification');
    try {
      const events = await collect(adapter.startTurn(turnInput(sessionId))).done;
      expect(events.at(-1)).toMatchObject({
        type: 'error',
        message: 'unexpected status 502 Bad Gateway: upstream connect error',
        code: 'upstream_error',
      });
    } finally {
      await adapter.close();
    }
  });

  it('可重试 error 不终止 turn', async () => {
    const { adapter, sessionId } = await setup('retry_error');
    try {
      const events = await collect(adapter.startTurn(turnInput(sessionId))).done;
      expect(events.some((event) => event.type === 'error')).toBe(false);
      expect(events.at(-1)).toMatchObject({ type: 'completed' });
    } finally {
      await adapter.close();
    }
  });
});

describe('[codex-adapter/resume] app-server 崩溃后恢复', () => {
  it('重启后 thread/resume 并继续 turn', async () => {
    const { adapter, sessionId, requestsFile } = await setup('exit_after_turn');
    try {
      await collect(adapter.startTurn(turnInput(sessionId))).done;
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 150));
      const second = await collect(
        adapter.startTurn(turnInput(sessionId, { turnId: 'turn-2' })),
      ).done;
      expect(second.some((event) => event.type === 'completed')).toBe(true);
      const methods = (await requests(requestsFile)).map((entry) => entry.method);
      expect(methods.filter((method) => method === 'thread/start')).toHaveLength(1);
      expect(methods.filter((method) => method === 'thread/resume').length).toBeGreaterThan(0);
    } finally {
      await adapter.close();
    }
  });
});

describe('[codex-adapter/app-server-lifecycle] 独立进程', () => {
  it('两个会话各自完成 turn', async () => {
    const first = await setup('happy', 'session-a');
    const second = await setup('happy', 'session-b');
    try {
      const firstEvents = await collect(first.adapter.startTurn(turnInput('session-a'))).done;
      const secondEvents = await collect(second.adapter.startTurn(turnInput('session-b'))).done;
      expect(firstEvents.some((event) => event.type === 'completed')).toBe(true);
      expect(secondEvents.some((event) => event.type === 'completed')).toBe(true);
      expect(first.requestsFile).not.toBe(second.requestsFile);
    } finally {
      await first.adapter.close();
      await second.adapter.close();
    }
  });
});

describe('[codex-adapter/item-lifecycle] item 生命周期', () => {
  it('item/started/completed 映射工具结果与 reasoning', async () => {
    const { adapter, sessionId } = await setup('rich');
    try {
      const events = await collect(adapter.startTurn(turnInput(sessionId))).done;
      const started = events
        .filter((event) => event.type === 'item_started')
        .map((event) => event.item);
      const completed = events
        .filter((event) => event.type === 'item_completed')
        .map((event) => event.item);
      expect(started).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            type: 'toolCall',
            name: 'exec_command',
            kind: 'command',
            status: 'inProgress',
          }),
        ]),
      );
      expect(completed).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ type: 'toolCall', name: 'exec_command', status: 'completed' }),
          expect.objectContaining({
            type: 'reasoning',
            summary: ['summary'],
            content: ['content'],
          }),
          expect.objectContaining({ type: 'toolCall', name: 'apply_patch', kind: 'fileChange' }),
          expect.objectContaining({ type: 'toolCall', name: 'fs.read', kind: 'mcp' }),
          expect.objectContaining({
            type: 'agentMessage',
            text: 'agentgo-smoke-ok',
            phase: 'final_answer',
          }),
          expect.objectContaining({
            type: 'agentMessage',
            text: 'raw-agentgo-smoke-ok',
            phase: 'final_answer',
          }),
          expect.objectContaining({
            type: 'reasoning',
            encrypted: 'enc-raw',
            summary: ['raw summary'],
          }),
        ]),
      );

      const commandItem = completed.find(
        (item) => item.type === 'toolCall' && item.name === 'exec_command',
      );
      expect(commandItem).toMatchObject({
        input: { command: 'echo hi', cwd: '/tmp' },
        result: {
          aggregatedOutput: 'hi\n',
          exitCode: 0,
          duration: 10,
          status: 'completed',
        },
      });
      expect(commandItem).not.toHaveProperty('raw');
      expect(commandItem?.type === 'toolCall' ? commandItem.result : undefined).not.toHaveProperty(
        'command',
      );

      const patchItem = completed.find(
        (item) => item.type === 'toolCall' && item.name === 'apply_patch',
      );
      expect(patchItem).toMatchObject({
        input: { changes: [{ path: 'a.txt' }] },
        result: { status: 'completed' },
      });
      expect(patchItem).not.toHaveProperty('raw');
      expect(patchItem?.type === 'toolCall' ? patchItem.result : undefined).not.toHaveProperty(
        'changes',
      );

      const mcpItem = completed.find(
        (item) => item.type === 'toolCall' && item.name === 'fs.read',
      );
      expect(mcpItem).toMatchObject({
        input: { server: 'fs', tool: 'read', arguments: { path: 'a' } },
        result: { content: 'x' },
      });
      expect(mcpItem).not.toHaveProperty('raw');
      expect(mcpItem?.type === 'toolCall' ? mcpItem.result : undefined).not.toHaveProperty(
        'arguments',
      );
    } finally {
      await adapter.close();
    }
  });

  it('实验 raw events 被拒时自动降级', async () => {
    const { adapter, sessionId, requestsFile } = await setup('experimental_rejected');
    try {
      const events = await collect(adapter.startTurn(turnInput(sessionId))).done;
      expect(events.some((event) => event.type === 'completed')).toBe(true);
      const recorded = await requests(requestsFile);
      const inits = recorded.filter((entry) => entry.method === 'initialize');
      expect(inits).toHaveLength(2);
      expect((inits[0]?.params as { capabilities?: unknown }).capabilities).toEqual({
        experimentalApi: true,
      });
      expect((inits[1]?.params as { capabilities?: unknown }).capabilities).toBeUndefined();
    } finally {
      await adapter.close();
    }
  });
});

describe('[codex-adapter/raw-response-boundary] 实验 raw 只采集推理与助手消息', () => {
  it('丢弃 function_call/function_call_output/非助手 message 与 web_search_call', async () => {
    const { adapter, sessionId } = await setup('rich');
    try {
      const events = await collect(adapter.startTurn(turnInput(sessionId))).done;
      const completed = events
        .filter((event) => event.type === 'item_completed')
        .map((event) => event.item);
      const raw = completed.filter((item) => item.type === 'raw');
      expect(raw).toHaveLength(1);
      expect(raw[0]).toMatchObject({
        type: 'raw',
        itemType: 'futureThreadItem',
        item: expect.objectContaining({ type: 'futureThreadItem', id: 'future-1' }),
      });
      const serialized = JSON.stringify(completed);
      for (const id of ['raw-fn-1', 'raw-fn-out-1', 'raw-user-1', 'raw-dev-1', 'raw-web-1']) {
        expect(serialized).not.toContain(id);
      }
      expect(completed).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ type: 'agentMessage', text: 'raw-agentgo-smoke-ok' }),
          expect.objectContaining({ type: 'reasoning', encrypted: 'enc-raw' }),
        ]),
      );
    } finally {
      await adapter.close();
    }
  });
});

describe('[codex-adapter/threaditem-echo-ignored] ThreadItem 回声不产生 raw', () => {
  it('忽略 userMessage，未知 ThreadItem 仍为 raw', async () => {
    const { adapter, sessionId } = await setup('rich');
    try {
      const completed = (await collect(adapter.startTurn(turnInput(sessionId))).done)
        .filter((event) => event.type === 'item_completed')
        .map((event) => event.item);
      expect(completed.some((item) => item.id === 'thread-user-1')).toBe(false);
      const raw = completed.filter((item) => item.type === 'raw');
      expect(raw).toHaveLength(1);
      expect(raw[0]).toMatchObject({ itemType: 'futureThreadItem' });
    } finally {
      await adapter.close();
    }
  });
});

describe('[codex-adapter/gateway-token-rotation] 网关令牌轮换', () => {
  it('token 变化时重启 app-server 并 thread/resume 原线程', async () => {
    const { adapter, sessionId, requestsFile, pidFile, tokenFile } = await setup('happy');
    try {
      const gateway = (token: string) => ({
        url: 'http://127.0.0.1:1',
        token,
        inboundProtocol: 'openai_responses' as const,
      });
      const modelRef = { providerId: 'custom', modelId: 'custom-model' };
      await collect(
        adapter.startTurn(
          turnInput(sessionId, { route: 'gateway', gateway: gateway('token-1'), modelRef }),
        ),
      ).done;
      const firstPid = Number((await readFile(pidFile, 'utf8')).trim());
      await collect(
        adapter.startTurn(
          turnInput(sessionId, {
            turnId: 'turn-2',
            route: 'gateway',
            gateway: gateway('token-2'),
            modelRef,
          }),
        ),
      ).done;
      const secondPid = Number((await readFile(pidFile, 'utf8')).trim());
      expect(secondPid).not.toBe(firstPid);

      const tokens = (await readFile(tokenFile, 'utf8'))
        .trim()
        .split('\n');
      expect(tokens).toEqual(['token-1', 'token-2']);

      const recorded = await requests(requestsFile);
      expect(recorded.filter((entry) => entry.method === 'thread/start')).toHaveLength(1);
      const resumes = recorded.filter((entry) => entry.method === 'thread/resume');
      expect(resumes).toHaveLength(1);
      expect(
        (resumes[0]?.params as { threadId?: string } | undefined)?.threadId,
      ).toBe('thread-1');
    } finally {
      await adapter.close();
    }
  });
});

describe('[codex-adapter/inject-before-turn] 原生 thread 播种', () => {
  const items: TranscriptItem[] = [
    { type: 'user', id: 'u1', text: 'hello' },
    {
      type: 'toolCall',
      id: 't1',
      name: 'Bash',
      kind: 'command',
      input: { cmd: 'ls' },
      result: 'ok',
      provider: 'anthropic',
    },
  ];

  function bundle(mode: 'seed' | 'delta') {
    return buildContextBundle(items, {
      fromSeq: 0,
      throughSeq: 1,
      mode,
      targetProvider: 'openai',
    });
  }

  function nativeRef(sessionId: string, threadId: string, workspacePath: string): NativeContextRef {
    return {
      logicalSessionId: sessionId,
      agentId: 'codex',
      route: 'native',
      nativeSessionId: threadId,
      kind: 'codex-thread',
      workspacePath,
      coveredThroughSeq: 0,
    };
  }

  it('首次播种在 turn/start 前调用 thread/inject_items', async () => {
    const { adapter, sessionId, requestsFile } = await setup('happy');
    try {
      const events = await collect(
        adapter.startTurn(turnInput(sessionId, { context: bundle('seed') })),
      ).done;
      expect(events.find((event) => event.type === 'native_context')).toMatchObject({
        action: 'bound',
        ref: { nativeSessionId: 'thread-1', kind: 'codex-thread' },
      });
      const recorded = await requests(requestsFile);
      const methods = recorded.map((entry) => entry.method);
      expect(methods.indexOf('thread/inject_items')).toBeGreaterThan(-1);
      expect(methods.indexOf('thread/inject_items')).toBeLessThan(
        methods.indexOf('turn/start'),
      );
      const inject = recorded.find((entry) => entry.method === 'thread/inject_items');
      const injected = (inject?.params as { items?: Array<Record<string, unknown>> } | undefined)
        ?.items;
      expect(JSON.stringify(injected?.[0])).toContain('agentgo-context-transfer');
      expect(JSON.stringify(injected)).toContain('"function_call"');
      expect(JSON.stringify(injected)).toContain('"function_call_output"');
    } finally {
      await adapter.close();
    }
  });

  it('恢复账本 thread 后只注入 delta', async () => {
    const { adapter, sessionId, requestsFile, home } = await setup('happy');
    try {
      const events = await collect(
        adapter.startTurn(
          turnInput(sessionId, {
            nativeContext: nativeRef(sessionId, 'thread-7', home),
            context: bundle('delta'),
          }),
        ),
      ).done;
      expect(events.find((event) => event.type === 'native_context')).toMatchObject({
        action: 'resumed',
        ref: { nativeSessionId: 'thread-7' },
      });
      const methods = (await requests(requestsFile)).map((entry) => entry.method);
      expect(methods.indexOf('thread/resume')).toBeGreaterThan(-1);
      expect(methods.indexOf('thread/resume')).toBeLessThan(
        methods.indexOf('thread/inject_items'),
      );
      expect(methods.indexOf('thread/inject_items')).toBeLessThan(
        methods.indexOf('turn/start'),
      );
    } finally {
      await adapter.close();
    }
  });

  it('不镜像 thread/inject_items 期间的通知', async () => {
    const { adapter, sessionId } = await setup('inject_echo');
    try {
      const events = await collect(
        adapter.startTurn(turnInput(sessionId, { context: bundle('seed') })),
      ).done;
      expect(events.some((event) => event.type === 'item_completed')).toBe(false);
      expect(JSON.stringify(events)).not.toContain('echoed seed message');
      expect(events.find((event) => event.type === 'native_context')).toMatchObject({
        action: 'bound',
      });
      expect(events.some((event) => event.type === 'completed')).toBe(true);
    } finally {
      await adapter.close();
    }
  });

  it('close 保留稳定 CODEX_HOME', async () => {
    const { adapter, sessionId, home } = await setup('happy');
    try {
      await collect(
        adapter.startTurn(
          turnInput(sessionId, {
            route: 'gateway',
            gateway: {
              url: 'http://127.0.0.1:7777',
              token: 'token-1',
              inboundProtocol: 'openai_responses',
            },
          }),
        ),
      ).done;
    } finally {
      await adapter.close();
    }
    expect(existsSync(join(home, 'agents', 'codex', sessionId, 'gateway'))).toBe(true);
  });
});

describe('[codex-adapter/inject-oversized-tool-payload] 超长工具负载注入', () => {
  const RESPONSES_STRING_LIMIT = 1_048_576;

  function oversizedBundle() {
    return buildContextBundle(
      [
        { type: 'user', id: 'u1', text: 'prior question' },
        {
          type: 'toolCall',
          id: 'call-1',
          name: 'cloudflare_execute',
          kind: 'mcp',
          input: {
            server: 'cloudflare',
            tool: 'execute',
            arguments: { code: `async()=>{const d=atob("${'A'.repeat(1_586_000)}")}` },
          },
          result: 'R'.repeat(3_861_044),
          provider: 'openai',
        },
      ],
      { fromSeq: 0, throughSeq: 1, mode: 'seed', targetProvider: 'openai' },
    );
  }

  function stringsIn(value: unknown, out: string[] = []): string[] {
    if (typeof value === 'string') out.push(value);
    else if (Array.isArray(value)) for (const item of value) stringsIn(item, out);
    else if (value !== null && typeof value === 'object') {
      for (const item of Object.values(value)) stringsIn(item, out);
    }
    return out;
  }

  it('注入帧所有字符串低于上限且 arguments 为合法 JSON', async () => {
    const { adapter, sessionId, requestsFile } = await setup('happy');
    try {
      const events = await collect(
        adapter.startTurn(turnInput(sessionId, { context: oversizedBundle() })),
      ).done;
      expect(events.some((event) => event.type === 'completed')).toBe(true);

      const inject = (await requests(requestsFile)).find(
        (entry) => entry.method === 'thread/inject_items',
      );
      const items = (
        inject?.params as { items?: Array<Record<string, unknown>> } | undefined
      )?.items;
      expect(items).toBeDefined();
      const strings = stringsIn(items);
      expect(Math.max(...strings.map((text) => text.length))).toBeLessThan(
        RESPONSES_STRING_LIMIT,
      );
      expect(Math.max(...strings.map((text) => text.length))).toBeLessThanOrEqual(
        CODEX_TOOL_PAYLOAD_MAX_CHARS,
      );
      const call = items?.find((item) => item.type === 'function_call');
      expect(call?.call_id).toBe('call-1');
      const args = call?.arguments as string;
      expect(args.length).toBeLessThanOrEqual(CODEX_TOOL_PAYLOAD_MAX_CHARS);
      expect(JSON.parse(args)).toMatchObject({ _agentgo_truncated: true });
      const output = items?.find((item) => item.type === 'function_call_output');
      expect(output?.call_id).toBe('call-1');
      expect(output?.output as string).toContain('[truncated 3861044 chars]');
    } finally {
      await adapter.close();
    }
  });

  it('注入不可用时文本兜底只携带截断摘要', async () => {
    const { adapter, sessionId, requestsFile } = await setup('no_inject');
    try {
      const events = await collect(
        adapter.startTurn(turnInput(sessionId, { context: oversizedBundle() })),
      ).done;
      expect(events.some((event) => event.type === 'error')).toBe(false);
      const turn = (await requests(requestsFile)).find(
        (entry) => entry.method === 'turn/start',
      );
      const text =
        (turn?.params as { input?: Array<{ text?: string }> } | undefined)?.input?.[0]?.text ??
        '';
      expect(text).toContain('_agentgo_truncated');
      expect(text).toContain('[truncated 3861044 chars]');
      expect(text.length).toBeLessThan(200_000);
      expect(text).not.toContain('A'.repeat(10_000));
    } finally {
      await adapter.close();
    }
  });
});

describe('[codex-agent-adapter/custom-prompts] 自定义 prompts', () => {
  it('lists prompts without starting app-server and expands them on send', async () => {
    const root = await mkdtemp(join(tmpdir(), 'agentgo-codex-prompts-'));
    homes.push(root);
    const promptsDir = join(root, 'prompts');
    await mkdir(promptsDir);
    await writeFile(
      join(promptsDir, 'triage.md'),
      [
        '---',
        'description: Triage the diff',
        'argument-hint: "[branch]"',
        '---',
        '',
        'Triage $ARGUMENTS (first=$1)',
        '',
      ].join('\n'),
    );
    const requestsFile = join(root, 'requests.jsonl');
    const pidFile = join(root, 'codex.pid');
    const adapter = new CodexProviderAdapter({
      home: root,
      command: process.execPath,
      args: [fixturePath],
      baseEnv: {
        PATH: process.env.PATH,
        CODEX_HOME: root,
        FAKE_CODEX_MODE: 'happy',
        FAKE_CODEX_REQUESTS_FILE: requestsFile,
        FAKE_CODEX_PID_FILE: pidFile,
      },
    });
    await adapter.openSession({ sessionId: 'codex-prompts', workspacePath: root });
    try {
      const result = await adapter.listCommands({
        modelRef: { providerId: 'openai', modelId: 'default' },
        effort: 'medium',
      });
      expect(result.state).toBe('ready');
      expect(result.commands).toContainEqual({
        name: 'triage',
        description: 'Triage the diff',
        argumentHint: '[branch]',
        source: 'codex-prompt',
      });
      expect(result.commands.map((command) => command.name)).toEqual(
        expect.arrayContaining([
          'compact',
          'review',
          'init',
          'new',
          'clear',
          'status',
          'usage',
          'pwd',
          'diff',
          'triage',
        ]),
      );
      expect(existsSync(pidFile)).toBe(false);

      await collect(
        adapter.startTurn(turnInput('codex-prompts', { input: '/triage main' })),
      ).done;
      const start = (await requests(requestsFile)).find(
        (entry) => entry.method === 'turn/start',
      );
      const params = start?.params as { input?: Array<{ type: string; text: string }> };
      expect(params?.input?.[0]?.text).toBe('Triage main (first=main)');
    } finally {
      await adapter.close();
    }
  });
});

describe('[codex-agent-adapter/context-fallback-effective-text] 文本回退保留展开 prompt', () => {
  it('inject 不可用时把上下文拼到展开后的自定义 prompt 前', async () => {
    const promptHome = await mkdtemp(join(tmpdir(), 'agentgo-codex-prompts-'));
    homes.push(promptHome);
    await mkdir(join(promptHome, 'prompts'), { recursive: true });
    await writeFile(
      join(promptHome, 'prompts', 'triage.md'),
      '---\ndescription: Triage\n---\nReview the changes.\n',
    );
    const { adapter, sessionId, requestsFile } = await setup('no_inject', 'codex-session', {
      CODEX_HOME: promptHome,
    });
    try {
      const events = await collect(
        adapter.startTurn(
          turnInput(sessionId, {
            input: '/triage',
            command: true,
            context: buildContextBundle(
              [{ type: 'user', id: 'u1', text: 'prior question' }],
              {
                fromSeq: 0,
                throughSeq: 1,
                mode: 'seed',
                targetProvider: 'openai',
              },
            ),
          }),
        ),
      ).done;
      expect(events.some((event) => event.type === 'error')).toBe(false);
      const turn = (await requests(requestsFile)).find(
        (entry) => entry.method === 'turn/start',
      );
      const text =
        (turn?.params as { input?: Array<{ text?: string }> } | undefined)?.input?.[0]?.text ??
        '';
      expect(text).toContain('[Conversation transcript]');
      expect(text).toContain('Review the changes.');
      expect(text).not.toBe('/triage');
    } finally {
      await adapter.close();
    }
  });
});

describe('[codex-agent-adapter/native-command-list-cached] Codex 原生命令目录', () => {
  it('returns the static catalog under cachedOnly without starting app-server', async () => {
    const { adapter, pidFile } = await setup('happy');
    try {
      const result = await adapter.listCommands({
        modelRef: { providerId: 'openai', modelId: 'default' },
        effort: 'medium',
        cachedOnly: true,
      });
      expect(result.state).toBe('ready');
      expect(result.commands.map((command) => command.name)).toEqual([
        'compact',
        'review',
        'init',
        'new',
        'clear',
        'status',
        'usage',
        'pwd',
        'diff',
      ]);
      for (const command of result.commands) {
        expect(command).toMatchObject({ builtin: true, source: 'codex' });
      }
      expect(existsSync(pidFile)).toBe(false);
    } finally {
      await adapter.close();
    }
  });

  const runningAsRoot =
    typeof process.getuid === 'function' && process.getuid() === 0;

  it.skipIf(runningAsRoot)(
    '[codex-agent-adapter/native-command-list-prompt-error] keeps native commands when prompts are unreadable',
    async () => {
      const promptHome = await mkdtemp(join(tmpdir(), 'agentgo-codex-prompts-'));
      homes.push(promptHome);
      const promptsDir = join(promptHome, 'prompts');
      await mkdir(promptsDir);
      await chmod(promptsDir, 0o000);
      const { adapter } = await setup('happy', 'codex-prompt-error', {
        CODEX_HOME: promptHome,
      });
      try {
        const result = await adapter.listCommands({
          modelRef: { providerId: 'openai', modelId: 'default' },
          effort: 'medium',
        });
        expect(result.state).toBe('error');
        expect(result.code).toBe('prompt_load_failed');
        expect(result.commands.map((command) => command.name)).toEqual([
          'compact',
          'review',
          'init',
          'new',
          'clear',
          'status',
          'usage',
          'pwd',
          'diff',
        ]);
      } finally {
        await chmod(promptsDir, 0o700);
        await adapter.close();
      }
    },
  );

  it('[codex-agent-adapter/native-command-priority] native review shadows a same-name prompt', async () => {
    const promptHome = await mkdtemp(join(tmpdir(), 'agentgo-codex-prompts-'));
    homes.push(promptHome);
    await mkdir(join(promptHome, 'prompts'), { recursive: true });
    await writeFile(
      join(promptHome, 'prompts', 'review.md'),
      '---\ndescription: Prompt review\n---\nPrompt body\n',
    );
    const { adapter, requestsFile, sessionId } = await setup('happy', 'codex-priority', {
      CODEX_HOME: promptHome,
    });
    try {
      const result = await adapter.listCommands({
        modelRef: { providerId: 'openai', modelId: 'default' },
        effort: 'medium',
      });
      expect(result.commands.find((command) => command.name === 'review')).toMatchObject({
        builtin: true,
        source: 'codex',
      });
      expect(
        result.commands.some(
          (command) => command.name === 'review' && command.source === 'codex-prompt',
        ),
      ).toBe(false);

      await collect(
        adapter.startTurn(
          turnInput(sessionId, { input: '/review --uncommitted', command: true }),
        ),
      ).done;
      const entries = await requests(requestsFile);
      expect(entries.some((entry) => entry.method === 'review/start')).toBe(true);
      expect(entries.some((entry) => entry.method === 'turn/start')).toBe(false);
    } finally {
      await adapter.close();
    }
  });
});

describe('[codex-adapter/resume-missing-rollout] Codex rollout 缺失', () => {
  function nativeRef(sessionId: string, home: string): NativeContextRef {
    return {
      logicalSessionId: sessionId,
      agentId: 'codex',
      route: 'native',
      nativeSessionId: 'thread-1',
      kind: 'codex-thread',
      workspacePath: home,
      coveredThroughSeq: 0,
    };
  }

  it('classifies missing rollout and clears the thread for rebuild', async () => {
    const { adapter, home, sessionId } = await setup('resume_missing');
    try {
      await collect(adapter.startTurn(turnInput(sessionId))).done;
      const preflight = await adapter.resumeNativeContext({
        ref: nativeRef(sessionId, home),
        route: 'native',
        modelRef: turnInput(sessionId).modelRef,
      });
      expect(preflight).toEqual({
        ok: false,
        code: 'native_thread_missing',
        message: expect.stringContaining('no rollout found for thread id'),
      });
      expect(adapter.nativeContextStatus()).toEqual({ state: 'none' });

      const retryEvents = await collect(adapter.startTurn(turnInput(sessionId))).done;
      expect(retryEvents.some((event) => event.type === 'error')).toBe(false);
      expect(retryEvents.some((event) => event.type === 'completed')).toBe(true);
    } finally {
      await adapter.close();
    }
  });

  it('turn resume failure exposes native_thread_missing', async () => {
    const { adapter, home, sessionId } = await setup('resume_missing');
    try {
      const events = await collect(
        adapter.startTurn(
          turnInput(sessionId, { nativeContext: nativeRef(sessionId, home) }),
        ),
      ).done;
      expect(events).toContainEqual(
        expect.objectContaining({ type: 'error', code: 'native_thread_missing' }),
      );
    } finally {
      await adapter.close();
    }
  });
});

describe('[codex-agent-adapter/command-local] Codex 本地命令', () => {
  it('[codex-agent-adapter/command-local] answers /pwd and /diff without app-server probes', async () => {
    const { adapter, home, requestsFile, pidFile, sessionId } = await setup('happy');
    try {
      const pwd = await collect(
        adapter.startTurn(turnInput(sessionId, { input: '/pwd', command: true })),
      ).done;
      expect(pwd).toEqual([
        { type: 'local_command', name: 'pwd', output: home },
        { type: 'completed', text: '' },
      ]);

      const diff = (
        await collect(
          adapter.startTurn(turnInput(sessionId, { input: '/diff', command: true })),
        ).done
      )[0];
      expect(diff).toMatchObject({
        type: 'local_command',
        name: 'diff',
        isError: true,
        code: 'not_a_git_repository',
      });
      expect(await requests(requestsFile)).toEqual([]);
      expect(existsSync(pidFile)).toBe(false);
    } finally {
      await adapter.close();
    }
  });

  it('[codex-agent-adapter/command-status-usage] answers /usage without app-server probes', async () => {
    const { adapter, requestsFile, pidFile, sessionId } = await setup('happy');
    try {
      const usage = (
        await collect(
          adapter.startTurn(turnInput(sessionId, { input: '/usage', command: true })),
        ).done
      )[0];
      expect((usage as { output: string }).output).toContain('not available');
      expect(await requests(requestsFile)).toEqual([]);
      expect(existsSync(pidFile)).toBe(false);
    } finally {
      await adapter.close();
    }
  });

  it('[codex-agent-adapter/command-status-real-data] reads Codex config, account and limits', async () => {
    const { adapter, requestsFile, sessionId } = await setup('happy');
    try {
      await collect(adapter.startTurn(turnInput(sessionId))).done;
      const events = await collect(
        adapter.startTurn(turnInput(sessionId, { input: '/status', command: true })),
      ).done;
      expect(events).toHaveLength(2);
      expect(events[0]).toMatchObject({ type: 'local_command', name: 'status' });
      expect(events[1]).toEqual({ type: 'completed', text: '' });
      const output = (events[0] as { output: string }).output;
      expect(output).toContain('Model: gpt-5.1-codex');
      expect(output).toContain('Provider: openai');
      expect(output).toContain('Reasoning: high');
      expect(output).toContain('Permissions: on-request / workspace-write');
      expect(output).toContain('Account: ChatGPT (plus)');
      expect(output).toContain('Thread: attached');
      expect(output).toContain('Tokens: input 3 (cached 0), output 2');
      expect(output).toContain('Context window: 5 / 258000 tokens (0% used)');
      expect(output).toContain('Rate limits: 5h: 20% used');
      expect(output).toContain('7d: 5% used');
      expect(output).not.toContain('dev@example.com');
      expect(output).not.toContain('Secret Workspace');
      expect(output).not.toContain('thread-1');
      expect(output).not.toContain('user-secret');
      const entries = await requests(requestsFile);
      for (const method of ['config/read', 'account/read', 'account/rateLimits/read']) {
        expect(entries.some((entry) => entry.method === method)).toBe(true);
      }
      expect(entries.filter((entry) => entry.method === 'thread/start')).toHaveLength(1);
      expect(entries.some((entry) => entry.method === 'turn/start')).toBe(true);
    } finally {
      await adapter.close();
    }
  });

  it('[codex-agent-adapter/command-status-new-session] starts app-server without creating a thread', async () => {
    const { adapter, requestsFile, pidFile, sessionId } = await setup('happy');
    try {
      const events = await collect(
        adapter.startTurn(turnInput(sessionId, { input: '/status', command: true })),
      ).done;
      expect(events[1]).toEqual({ type: 'completed', text: '' });
      const output = (events[0] as { output: string }).output;
      expect(output).toContain('Thread: not started');
      expect(output).not.toContain('Tokens:');
      expect(output).toContain('Account: ChatGPT (plus)');
      expect(existsSync(pidFile)).toBe(true);
      const entries = await requests(requestsFile);
      expect(entries.some((entry) => entry.method === 'config/read')).toBe(true);
      expect(entries.some((entry) => entry.method === 'thread/start')).toBe(false);
      expect(entries.some((entry) => entry.method === 'thread/resume')).toBe(false);
      expect(entries.some((entry) => entry.method === 'turn/start')).toBe(false);
    } finally {
      await adapter.close();
    }
  });

  it('[codex-agent-adapter/command-status-degraded] degrades failed status queries', async () => {
    const { adapter, sessionId } = await setup('status_account_error');
    try {
      const events = await collect(
        adapter.startTurn(turnInput(sessionId, { input: '/status', command: true })),
      ).done;
      expect(events[1]).toEqual({ type: 'completed', text: '' });
      const output = (events[0] as { output: string }).output;
      expect(output).toContain('Model: gpt-5.1-codex');
      expect(output).toContain('Rate limits: 5h: 20% used');
      expect(output).toContain('Unavailable: account (');
    } finally {
      await adapter.close();
    }
  });

  it('[codex-agent-adapter/command-status-start-failure] reports upstream errors', async () => {
    const { adapter, sessionId } = await setup('start_error');
    try {
      const events = await collect(
        adapter.startTurn(turnInput(sessionId, { input: '/status', command: true })),
      ).done;
      expect(events).toEqual([
        { type: 'error', message: 'failed to start', code: 'upstream_error' },
      ]);
    } finally {
      await adapter.close();
    }
  });

  it('[codex-agent-adapter/command-invalid-arguments] rejects extra arguments without RPC', async () => {
    const { adapter, pidFile, sessionId } = await setup('happy');
    try {
      const events = await collect(
        adapter.startTurn(turnInput(sessionId, { input: '/compact extra', command: true })),
      ).done;
      expect(events).toEqual([
        {
          type: 'local_command',
          name: 'compact',
          args: 'extra',
          output: 'Usage: /compact (no arguments).',
          isError: true,
          code: 'command_invalid_argument',
        },
        { type: 'completed', text: '' },
      ]);
      expect(existsSync(pidFile)).toBe(false);
    } finally {
      await adapter.close();
    }
  });

  it('[codex-agent-adapter/command-unknown-passthrough] sends unknown slash text to turn/start', async () => {
    const { adapter, requestsFile, sessionId } = await setup('happy');
    try {
      await collect(
        adapter.startTurn(turnInput(sessionId, { input: '/foo bar', command: true })),
      ).done;
      const start = (await requests(requestsFile)).find(
        (entry) => entry.method === 'turn/start',
      );
      expect((start?.params as { input?: Array<{ text?: string }> }).input?.[0]?.text).toBe(
        '/foo bar',
      );
    } finally {
      await adapter.close();
    }
  });
});

describe('[codex-agent-adapter/command-compact] Codex compact', () => {
  it('[codex-agent-adapter/command-compact] calls thread/compact/start and reports the local result', async () => {
    const { adapter, requestsFile, sessionId } = await setup('happy');
    try {
      const events = (
        await collect(
          adapter.startTurn(turnInput(sessionId, { input: '/compact', command: true })),
        ).done
      ).filter((event) => event.type !== 'native_context');
      expect(events).toEqual([
        { type: 'context_usage', usedTokens: 5, windowTokens: 258_000 },
        { type: 'usage', inputTokens: 3, cachedInputTokens: 0, outputTokens: 2, requestCount: 1 },
        { type: 'local_command', name: 'compact', output: 'Context compacted.' },
        { type: 'completed', text: '' },
      ]);
      const entries = await requests(requestsFile);
      expect(entries.some((entry) => entry.method === 'thread/compact/start')).toBe(true);
      expect(entries.some((entry) => entry.method === 'turn/start')).toBe(false);
    } finally {
      await adapter.close();
    }
  });

  it('[codex-agent-adapter/command-compact-summary] emits a context_compaction event with the rollout summary for /compact', async () => {
    const codexHome = await mkdtemp(join(tmpdir(), 'agentgo-codex-home-'));
    homes.push(codexHome);
    const rolloutPath = join(
      codexHome,
      'sessions',
      '2026',
      '01',
      '01',
      'rollout-2026-01-01T00-00-00-thread-1.jsonl',
    );
    await mkdir(dirname(rolloutPath), { recursive: true });
    await writeFile(
      rolloutPath,
      `${JSON.stringify({ type: 'session_meta', payload: { id: 'thread-1' } })}\n`,
    );
    const { adapter, sessionId } = await setup('happy', 'codex-session', {
      CODEX_HOME: codexHome,
      FAKE_CODEX_COMPACT_ROLLOUT: rolloutPath,
      FAKE_CODEX_COMPACT_SUMMARY: 'Rollout compaction summary.',
    });
    try {
      const events = (
        await collect(
          adapter.startTurn(turnInput(sessionId, { input: '/compact', command: true })),
        ).done
      ).filter((event) => event.type !== 'native_context');
      expect(events).toContainEqual({
        type: 'local_command',
        name: 'compact',
        output: 'Context compacted.',
      });
      expect(
        events.filter((event) => event.type === 'context_compaction'),
      ).toEqual([{ type: 'context_compaction', summary: 'Rollout compaction summary.' }]);
    } finally {
      await adapter.close();
    }
  });

  it('[codex-agent-adapter/command-compact-summary-missing] emits a marker without a summary when the /compact record has none', async () => {
    const codexHome = await mkdtemp(join(tmpdir(), 'agentgo-codex-home-'));
    homes.push(codexHome);
    const rolloutPath = join(
      codexHome,
      'sessions',
      '2026',
      '01',
      '01',
      'rollout-2026-01-01T00-00-00-thread-1.jsonl',
    );
    await mkdir(dirname(rolloutPath), { recursive: true });
    await writeFile(
      rolloutPath,
      `${JSON.stringify({ type: 'session_meta', payload: { id: 'thread-1' } })}\n`,
    );
    const { adapter, sessionId } = await setup('happy', 'codex-session', {
      CODEX_HOME: codexHome,
      FAKE_CODEX_COMPACT_ROLLOUT: rolloutPath,
      FAKE_CODEX_COMPACT_SUMMARY: '',
    });
    try {
      const events = (
        await collect(
          adapter.startTurn(turnInput(sessionId, { input: '/compact', command: true })),
        ).done
      ).filter((event) => event.type !== 'native_context');
      expect(events.filter((event) => event.type === 'context_compaction')).toEqual([
        { type: 'context_compaction' },
      ]);
    } finally {
      await adapter.close();
    }
  });

  it('[codex-agent-adapter/command-compact-failed-no-marker] emits no context_compaction when /compact fails', async () => {
    const { adapter, sessionId } = await setup('compact_error');
    try {
      const events = (
        await collect(
          adapter.startTurn(turnInput(sessionId, { input: '/compact', command: true })),
        ).done
      ).filter((event) => event.type !== 'native_context');
      expect(events.some((event) => event.type === 'context_compaction')).toBe(false);
      expect(events.some((event) => event.type === 'error')).toBe(true);
    } finally {
      await adapter.close();
    }
  });

  it('[codex-agent-adapter/auto-compact-rollout] emits a context_compaction event for an automatic compaction mid-turn', async () => {
    const codexHome = await mkdtemp(join(tmpdir(), 'agentgo-codex-home-'));
    homes.push(codexHome);
    const rolloutPath = join(
      codexHome,
      'sessions',
      '2026',
      '01',
      '01',
      'rollout-2026-01-01T00-00-00-thread-1.jsonl',
    );
    await mkdir(dirname(rolloutPath), { recursive: true });
    await writeFile(
      rolloutPath,
      `${JSON.stringify({ type: 'session_meta', payload: { id: 'thread-1' } })}\n`,
    );
    const { adapter, sessionId } = await setup('happy', 'codex-session', {
      CODEX_HOME: codexHome,
      FAKE_CODEX_AUTO_COMPACT_ROLLOUT: rolloutPath,
      FAKE_CODEX_AUTO_COMPACT_SUMMARY: 'Auto compaction summary.',
      FAKE_CODEX_AUTO_COMPACT_DELAY_MS: '500',
    });
    try {
      const events = (
        await collect(adapter.startTurn(turnInput(sessionId))).done
      ).filter((event) => event.type !== 'native_context');
      expect(events).toEqual([
        { type: 'delta', text: 'before compact ', provider: 'openai', itemId: 'msg-1' },
        { type: 'context_compaction', summary: 'Auto compaction summary.' },
        { type: 'delta', text: 'after compact', provider: 'openai', itemId: 'msg-1' },
        { type: 'context_usage', usedTokens: 5, windowTokens: 258_000 },
        { type: 'usage', inputTokens: 3, cachedInputTokens: 0, outputTokens: 2, requestCount: 1 },
        { type: 'completed', text: '' },
      ]);
    } finally {
      await adapter.close();
    }
  });

  it('[codex-agent-adapter/auto-compact-rollout] emits a marker without a summary when the compaction record has none', async () => {
    const codexHome = await mkdtemp(join(tmpdir(), 'agentgo-codex-home-'));
    homes.push(codexHome);
    const rolloutPath = join(
      codexHome,
      'sessions',
      '2026',
      '01',
      '01',
      'rollout-2026-01-01T00-00-00-thread-1.jsonl',
    );
    await mkdir(dirname(rolloutPath), { recursive: true });
    await writeFile(
      rolloutPath,
      `${JSON.stringify({ type: 'session_meta', payload: { id: 'thread-1' } })}\n`,
    );
    const { adapter, sessionId } = await setup('happy', 'codex-session', {
      CODEX_HOME: codexHome,
      FAKE_CODEX_AUTO_COMPACT_ROLLOUT: rolloutPath,
      FAKE_CODEX_AUTO_COMPACT_SUMMARY: '',
      FAKE_CODEX_AUTO_COMPACT_DELAY_MS: '500',
    });
    try {
      const events = (
        await collect(adapter.startTurn(turnInput(sessionId))).done
      ).filter((event) => event.type !== 'native_context');
      expect(events.filter((event) => event.type === 'context_compaction')).toEqual([
        { type: 'context_compaction' },
      ]);
    } finally {
      await adapter.close();
    }
  });

  it('[codex-agent-adapter/command-compact-unsupported] maps an unsupported RPC to a local error', async () => {
    const { adapter, sessionId } = await setup('compact_unsupported');
    try {
      const events = (
        await collect(
          adapter.startTurn(turnInput(sessionId, { input: '/compact', command: true })),
        ).done
      ).filter((event) => event.type !== 'native_context');
      expect(events).toEqual([
        {
          type: 'local_command',
          name: 'compact',
          output: 'Codex app-server does not support /compact: method not found',
          isError: true,
          code: 'command_unsupported',
        },
        { type: 'completed', text: '' },
      ]);
    } finally {
      await adapter.close();
    }
  });
});

describe('[codex-agent-adapter/command-review] Codex review', () => {
  it('maps review targets and uses exitedReviewMode as the local result', async () => {
    const { adapter, requestsFile, sessionId } = await setup('happy');
    try {
      const events = (
        await collect(
          adapter.startTurn(
            turnInput(sessionId, { input: '/review --base main', command: true }),
          ),
        ).done
      ).filter((event) => event.type !== 'native_context');
      expect(events).toEqual([
        { type: 'context_usage', usedTokens: 5, windowTokens: 258_000 },
        { type: 'usage', inputTokens: 3, cachedInputTokens: 0, outputTokens: 2, requestCount: 1 },
        {
          type: 'local_command',
          name: 'review',
          args: '--base main',
          output: 'Review result: looks good.',
        },
        { type: 'completed', text: '' },
      ]);
      const review = (await requests(requestsFile)).find(
        (entry) => entry.method === 'review/start',
      );
      expect(review?.params).toMatchObject({
        target: { type: 'baseBranch', branch: 'main' },
        delivery: 'inline',
      });
      expect(
        (await requests(requestsFile)).some((entry) => entry.method === 'turn/start'),
      ).toBe(false);
    } finally {
      await adapter.close();
    }
  });

  it('[codex-agent-adapter/command-review-dedupe] does not repeat already streamed review text', async () => {
    const { adapter, sessionId } = await setup('review_stream');
    try {
      const events = (
        await collect(
          adapter.startTurn(turnInput(sessionId, { input: '/review', command: true })),
        ).done
      ).filter((event) => event.type !== 'native_context');
      const local = events.find((event) => event.type === 'local_command');
      expect(local).toMatchObject({ type: 'local_command', name: 'review', output: '' });
      expect(
        events.some(
          (event) => event.type === 'delta' && event.text.includes('looks good'),
        ),
      ).toBe(true);
    } finally {
      await adapter.close();
    }
  });

  it('[codex-agent-adapter/command-rpc-error-codes] maps invalid review params', async () => {
    const { adapter, sessionId } = await setup('review_invalid');
    try {
      const events = (
        await collect(
          adapter.startTurn(
            turnInput(sessionId, { input: '/review --base main', command: true }),
          ),
        ).done
      ).filter((event) => event.type !== 'native_context');
      expect(events[0]).toMatchObject({
        type: 'local_command',
        name: 'review',
        isError: true,
        code: 'command_invalid_argument',
      });
      expect(events.some((event) => event.type === 'error')).toBe(false);
      expect(events.at(-1)).toEqual({ type: 'completed', text: '' });
    } finally {
      await adapter.close();
    }
  });

  it('[codex-agent-adapter/command-review-interrupt] interrupts with the review turn id', async () => {
    const { adapter, requestsFile, sessionId } = await setup('review_hang');
    try {
      const running = collect(
        adapter.startTurn(turnInput(sessionId, { input: '/review', command: true })),
      );
      await waitForRequest(requestsFile, 'review/start');
      await adapter.interrupt();
      const events = await running.done;
      expect(events.some((event) => event.type === 'error' && event.code === 'canceled')).toBe(
        true,
      );
      const interrupt = (await requests(requestsFile)).find(
        (entry) => entry.method === 'turn/interrupt',
      );
      expect(interrupt?.params).toMatchObject({ turnId: 'turn-1' });
    } finally {
      await adapter.close();
    }
  });
});

describe('[codex-agent-adapter/command-reset] Codex clear/new', () => {
  it('starts a new thread and rebinds the native context', async () => {
    const { adapter, requestsFile, sessionId } = await setup('happy');
    try {
      await collect(adapter.startTurn(turnInput(sessionId, { input: 'hello' }))).done;
      const events = await collect(
        adapter.startTurn(turnInput(sessionId, { input: '/clear', command: true })),
      ).done;
      const bound = events.find(
        (event) => event.type === 'native_context' && event.action === 'bound',
      );
      expect(bound).toBeDefined();
      expect((bound as { ref: NativeContextRef }).ref.nativeSessionId).toBe('thread-2');
      expect(events).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ type: 'local_command', name: 'clear' }),
          { type: 'completed', text: '' },
        ]),
      );
      const starts = (await requests(requestsFile)).filter(
        (entry) => entry.method === 'thread/start',
      );
      expect(starts.at(-1)?.params).toMatchObject({ sessionStartSource: 'clear' });

      await collect(
        adapter.startTurn(turnInput(sessionId, { input: 'after clear' })),
      ).done;
      const turns = (await requests(requestsFile)).filter(
        (entry) => entry.method === 'turn/start',
      );
      expect((turns.at(-1)?.params as { threadId?: string }).threadId).toBe('thread-2');
    } finally {
      await adapter.close();
    }
  });

  it('[codex-agent-adapter/command-reset-error] fails without rebinding', async () => {
    const { adapter, requestsFile, sessionId } = await setup('reset_error');
    try {
      await collect(adapter.startTurn(turnInput(sessionId, { input: 'hello' }))).done;
      const events = await collect(
        adapter.startTurn(turnInput(sessionId, { input: '/clear', command: true })),
      ).done;
      expect(events.some((event) => event.type === 'error')).toBe(true);
      expect(events.some((event) => event.type === 'native_context')).toBe(false);
      const starts = (await requests(requestsFile)).filter(
        (entry) => entry.method === 'thread/start',
      );
      expect(starts.at(-1)?.params).toMatchObject({ sessionStartSource: 'clear' });
    } finally {
      await adapter.close();
    }
  });
});

describe('[codex-agent-adapter/command-init] Codex init', () => {
  it('sends the bundled init prompt through turn/start', async () => {
    const { adapter, requestsFile, sessionId } = await setup('happy');
    try {
      const events = await collect(
        adapter.startTurn(turnInput(sessionId, { input: '/init', command: true })),
      ).done;
      expect(events.some((event) => event.type === 'local_command')).toBe(false);
      const turn = (await requests(requestsFile)).find(
        (entry) => entry.method === 'turn/start',
      );
      expect(
        (turn?.params as { input?: Array<{ text?: string }> }).input?.[0]?.text,
      ).toContain('AGENTS.md');
    } finally {
      await adapter.close();
    }
  });
});

describe('[codex-agent-adapter/command-rpc-error-codes] Codex worker exit', () => {
  it('surfaces worker_exit when app-server dies mid-turn', async () => {
    const { adapter, sessionId } = await setup('crash_during_turn');
    try {
      const events = await collect(
        adapter.startTurn(turnInput(sessionId, { input: 'hello' })),
      ).done;
      expect(
        events.some((event) => event.type === 'error' && event.code === 'worker_exit'),
      ).toBe(true);
    } finally {
      await adapter.close();
    }
  });
});

describe('[codex-agent-adapter/command-handoff-failed] Codex command handoff', () => {
  it('fails closed when context injection is unavailable', async () => {
    const { adapter, requestsFile, sessionId } = await setup('no_inject');
    try {
      const events = await collect(
        adapter.startTurn(
          turnInput(sessionId, {
            input: '/compact',
            command: true,
            context: buildContextBundle(
              [{ type: 'user', id: 'u1', text: 'prior question' }],
              {
                fromSeq: 0,
                throughSeq: 1,
                mode: 'seed',
                targetProvider: 'openai',
              },
            ),
          }),
        ),
      ).done;
      expect(
        events.some(
          (event) => event.type === 'error' && event.code === 'context_handoff_failed',
        ),
      ).toBe(true);
      expect(
        (await requests(requestsFile)).some(
          (entry) => entry.method === 'thread/compact/start',
        ),
      ).toBe(false);
    } finally {
      await adapter.close();
    }
  });
});

describe('[provider-adapters/descriptor-steering-delivery] Codex 运行中追加输入', () => {
  it('[codex-agent-adapter/steering-turn-steer] 以 turn/steer 投递到当前 turn', async () => {
    const { adapter, sessionId, requestsFile } = await setup('hang');
    try {
      expect(adapter.describe().capabilities.steering).toBe(true);
      const run = collect(adapter.startTurn(turnInput(sessionId)));
      await waitForRequest(requestsFile, 'turn/start');
      await waitFor(() => run.events.length > 0);

      await adapter.steer({
        sessionId,
        turnId: 'turn-1',
        clientMessageId: 'msg-1',
        input: 'stop',
      });

      const steer = (await requests(requestsFile)).find(
        (entry) => entry.method === 'turn/steer',
      );
      expect(steer?.params).toMatchObject({
        clientUserMessageId: 'msg-1',
        expectedTurnId: 'turn-1',
        input: [{ type: 'text', text: 'stop' }],
      });
      expect(typeof (steer?.params as { threadId?: unknown }).threadId).toBe('string');

      await adapter.interrupt();
      await run.done;
    } finally {
      await adapter.close();
    }
  });

  it('接受 daemon turn ID 并使用 app-server turn ID 作为 expectedTurnId', async () => {
    const { adapter, sessionId, requestsFile } = await setup(
      'hang',
      'codex-session',
      { FAKE_CODEX_TURN_ID: 'codex-turn-9' },
    );
    try {
      const run = collect(adapter.startTurn(turnInput(sessionId)));
      await waitForRequest(requestsFile, 'turn/start');
      await waitFor(() => run.events.length > 0);

      await adapter.steer({
        sessionId,
        turnId: 'turn-1',
        clientMessageId: 'msg-1',
        input: 'stop',
      });

      const steer = (await requests(requestsFile)).find(
        (entry) => entry.method === 'turn/steer',
      );
      expect(steer?.params).toMatchObject({
        clientUserMessageId: 'msg-1',
        expectedTurnId: 'codex-turn-9',
        input: [{ type: 'text', text: 'stop' }],
      });

      await adapter.interrupt();
      await run.done;
    } finally {
      await adapter.close();
    }
  });

  it('实验能力不可用时明确拒绝', async () => {
    const { adapter, sessionId, requestsFile } = await setup('hang');
    try {
      const run = collect(adapter.startTurn(turnInput(sessionId)));
      await waitForRequest(requestsFile, 'turn/start');
      await waitFor(() => run.events.length > 0);
      (adapter as unknown as { experimentalApi: boolean }).experimentalApi = false;

      await expect(
        adapter.steer({
          sessionId,
          turnId: 'turn-1',
          clientMessageId: 'msg-1',
          input: 'stop',
        }),
      ).rejects.toThrow('codex steering requires the experimental API');

      await adapter.interrupt();
      await run.done;
    } finally {
      await adapter.close();
    }
  });
});

describe('[codex-adapter/plan-proposed] 计划捕获', () => {
  it('[codex-adapter/plan-proposed] plan item/delta 汇总为 plan_proposed', async () => {
    const { adapter, sessionId } = await setup('happy');
    try {
      expect(adapter.describe().planApproval).toMatchObject({
        placement: 'post_turn',
        options: [
          { id: 'implement', kind: 'approve', targetMode: 'default' },
          {
            id: 'implement_fresh',
            kind: 'approve',
            targetMode: 'default',
            freshContext: true,
            showContextUsage: true,
          },
          { id: 'stay', kind: 'reject' },
        ],
        implementPrompt: 'Implement the plan.',
      });
      const events = await collect(adapter.startTurn(turnInput(sessionId, { mode: 'plan' })))
        .done;
      const proposed = events.find(
        (event): event is Extract<AgentEvent, { type: 'plan_proposed' }> =>
          event.type === 'plan_proposed',
      );
      expect(proposed).toMatchObject({
        text: '# Final plan\n- first\n- second\n',
        source: 'plan_item',
        contextUsage: { usedTokens: 5, windowTokens: 258000 },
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
    const { adapter, sessionId } = await setup('happy');
    try {
      const events = await collect(adapter.startTurn(turnInput(sessionId, { mode: 'default' })))
        .done;
      expect(events.some((event) => event.type === 'plan_proposed')).toBe(false);
    } finally {
      await adapter.close();
    }
  });

  it('[codex-adapter/plan-fresh-context] freshNativeContext 新建 thread 不 resume', async () => {
    const { adapter, sessionId, requestsFile } = await setup('happy');
    try {
      const planEvents = await collect(
        adapter.startTurn(turnInput(sessionId, { mode: 'plan', turnId: 'turn-plan' })),
      ).done;
      const planRef = planEvents.find(
        (event): event is Extract<AgentEvent, { type: 'native_context' }> =>
          event.type === 'native_context',
      );
      expect(planRef?.ref.nativeSessionId).toBe('thread-1');

      const freshEvents = await collect(
        adapter.startTurn(
          turnInput(sessionId, {
            mode: 'default',
            turnId: 'turn-fresh',
            input: 'Implement the plan.',
            freshNativeContext: true,
          }),
        ),
      ).done;
      const freshRef = freshEvents.find(
        (event): event is Extract<AgentEvent, { type: 'native_context' }> =>
          event.type === 'native_context',
      );
      expect(freshRef?.action).toBe('bound');

      const entries = await requests(requestsFile);
      expect(entries.filter((entry) => entry.method === 'thread/start')).toHaveLength(2);
      expect(entries.filter((entry) => entry.method === 'thread/resume')).toHaveLength(0);
      const turnStarts = entries.filter((entry) => entry.method === 'turn/start');
      expect(turnStarts).toHaveLength(2);
      expect(turnStarts[0]?.params).toMatchObject({
        collaborationMode: { mode: 'plan' },
      });
      // A fresh context uses the new app-server's own thread, not a resume of
      // the plan thread; the fixture restarts its counter with the process.
      expect(freshRef?.ref.nativeSessionId).toBe(
        (turnStarts[1]?.params as { threadId?: string }).threadId,
      );
    } finally {
      await adapter.close();
    }
  });
});
