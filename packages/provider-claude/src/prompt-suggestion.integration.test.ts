import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentEvent, TurnInput } from '@agentgo/provider';
import { ClaudeProviderAdapter } from './adapter.js';
import type { ClaudeQueryImpl, ClaudeQueryParams } from './adapter.js';
import type { ClaudeMessage } from './messages.js';

const homes: string[] = [];

afterEach(async () => {
  await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })));
});

async function setup(queryImpl: ClaudeQueryImpl, sessionId = 'session-1') {
  const home = await mkdtemp(join(tmpdir(), 'agentgo-claude-'));
  homes.push(home);
  const adapter = new ClaudeProviderAdapter({ home, queryImpl });
  await adapter.openSession({ sessionId, workspacePath: home });
  return { adapter, sessionId };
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

async function collect(iterable: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const events: AgentEvent[] = [];
  for await (const event of iterable) events.push(event);
  return events;
}

async function waitFor(condition: () => boolean, timeout = 2_000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('waitFor timeout');
}

describe('[prompt-suggestions/claude-native-suggestion] 结果后回调原生建议', () => {
  it('结果先完成，随后回调 prompt_suggestion 且不增加 turn 事件', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let captured: ClaudeQueryParams | null = null;
    const queryImpl: ClaudeQueryImpl = async function* (params) {
      captured = params;
      yield { type: 'system', subtype: 'init', session_id: 'claude-session-1' } as ClaudeMessage;
      yield { type: 'result', subtype: 'success', result: 'done' } as ClaudeMessage;
      await gate;
      yield { type: 'prompt_suggestion', suggestion: 'Run the tests' } as ClaudeMessage;
    };
    const { adapter, sessionId } = await setup(queryImpl);
    try {
      const suggestions: string[] = [];
      const events = (await collect(
        adapter.startTurn(
          turnInput(sessionId, {
            onPromptSuggestion: (text) => suggestions.push(text),
          }),
        ),
      )).filter((event) => event.type !== 'native_context');
      expect(events.at(-1)).toEqual({ type: 'completed', text: 'done' });
      expect((captured as ClaudeQueryParams | null)?.options.promptSuggestions).toBe(true);
      expect(suggestions).toEqual([]);

      release();
      await waitFor(() => suggestions.length === 1);
      expect(suggestions).toEqual(['Run the tests']);
    } finally {
      await adapter.close();
    }
  });

});

describe('[prompt-suggestions/silent-when-unavailable] 拿不到建议时保持原流程', () => {
  it('slash 命令回合与无回调回合都不请求建议', async () => {
    const captured: ClaudeQueryParams[] = [];
    const queryImpl: ClaudeQueryImpl = async function* (params) {
      captured.push(params);
      yield { type: 'result', subtype: 'success', result: 'done' } as ClaudeMessage;
    };
    const { adapter, sessionId } = await setup(queryImpl);
    try {
      const suggestions: string[] = [];
      await collect(
        adapter.startTurn(
          turnInput(sessionId, {
            turnId: 'turn-command',
            command: true,
            onPromptSuggestion: (text) => suggestions.push(text),
          }),
        ),
      );
      await collect(adapter.startTurn(turnInput(sessionId, { turnId: 'turn-plain' })));
      expect(captured.every((params) => params.options.promptSuggestions === undefined)).toBe(
        true,
      );
      expect(suggestions).toEqual([]);
    } finally {
      await adapter.close();
    }
  });
});

describe('[prompt-suggestions/gateway-suggestion] 网关路由同样读取原生建议', () => {
  it('网关回合请求建议并在结果后回调', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let captured: ClaudeQueryParams | null = null;
    const queryImpl: ClaudeQueryImpl = async function* (params) {
      captured = params;
      yield { type: 'result', subtype: 'success', result: 'done' } as ClaudeMessage;
      await gate;
      yield { type: 'prompt_suggestion', suggestion: '跟进一下' } as ClaudeMessage;
    };
    const { adapter, sessionId } = await setup(queryImpl);
    try {
      const suggestions: string[] = [];
      const events = await collect(
        adapter.startTurn(
          turnInput(sessionId, {
            turnId: 'turn-gateway',
            route: 'gateway',
            gateway: {
              url: 'http://127.0.0.1:1',
              token: 'token',
              inboundProtocol: 'anthropic_messages',
            },
            onPromptSuggestion: (text) => suggestions.push(text),
          }),
        ),
      );
      expect(events.some((event) => event.type === 'completed')).toBe(true);
      expect((captured as ClaudeQueryParams | null)?.options.promptSuggestions).toBe(true);
      release();
      await waitFor(() => suggestions.length === 1);
      expect(suggestions).toEqual(['跟进一下']);
    } finally {
      await adapter.close();
    }
  });
});
