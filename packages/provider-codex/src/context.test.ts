import { describe, expect, it } from 'vitest';
import { buildContextBundle, renderContextText } from '@agentgo/core/context';
import {
  CODEX_TOOL_PAYLOAD_MAX_CHARS,
  boundCodexContext,
  contextBundleToCodexItems,
} from './context.js';

const RESPONSES_STRING_LIMIT = 1_048_576;

describe('[session-chat/agent-switch-context-handoff] Agent 切换标记', () => {
  it('把 note 转成可供线程注入的 user message', () => {
    const bundle = buildContextBundle(
      [{ type: 'agentSwitch', id: 's1', agentId: 'claude', previousAgentId: 'codex' }],
      { fromSeq: 0, throughSeq: 1, mode: 'delta', targetProvider: 'openai' },
    );
    expect(contextBundleToCodexItems(bundle)).toEqual([
      {
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text: '[Agent switched to claude from codex]' }],
      },
    ]);
  });
});

describe('[session-chat/agent-switch-oversized-tool-payload] 超长工具负载移交有界化', () => {
  function oversizedBundle() {
    const largeInput = {
      server: 'cloudflare',
      tool: 'execute',
      arguments: { code: `async()=>{const d=atob("${'A'.repeat(1_586_000)}")}` },
    };
    const largeResult = 'R'.repeat(3_861_044);
    const bundle = buildContextBundle(
      [
        { type: 'user', id: 'u1', text: 'hello' },
        {
          type: 'toolCall',
          id: 'call-1',
          name: 'cloudflare_execute',
          kind: 'mcp',
          input: largeInput,
          result: largeResult,
          provider: 'openai',
        },
        { type: 'agentMessage', id: 'a1', text: 'done' },
      ],
      { fromSeq: 0, throughSeq: 1, mode: 'seed', targetProvider: 'openai' },
    );
    return { bundle, largeInput, largeResult };
  }

  it('超长入参与结果替换为有界摘要并保持顺序与配对', () => {
    const { bundle, largeInput, largeResult } = oversizedBundle();
    const serializedInputLength = JSON.stringify(largeInput).length;
    const items = contextBundleToCodexItems(bundle);
    expect(items.map((item) => item.type)).toEqual([
      'message',
      'function_call',
      'function_call_output',
      'message',
    ]);

    const call = items[1]!;
    expect(call).toMatchObject({
      name: 'cloudflare_execute',
      call_id: 'call-1',
    });
    const args = call.arguments as string;
    expect(typeof args).toBe('string');
    expect(args.length).toBeLessThanOrEqual(CODEX_TOOL_PAYLOAD_MAX_CHARS);
    expect(args.length).toBeLessThan(RESPONSES_STRING_LIMIT);
    const parsed = JSON.parse(args) as Record<string, unknown>;
    expect(parsed).toMatchObject({
      _agentgo_truncated: true,
      original_length: serializedInputLength,
    });
    expect(typeof parsed.preview).toBe('string');
    expect((parsed.preview as string).length).toBeLessThanOrEqual(1024);

    const output = items[2]!;
    expect(output.call_id).toBe('call-1');
    const text = output.output as string;
    expect(text.length).toBeLessThanOrEqual(CODEX_TOOL_PAYLOAD_MAX_CHARS);
    expect(text.length).toBeLessThan(RESPONSES_STRING_LIMIT);
    expect(text.startsWith('R'.repeat(1024))).toBe(true);
    expect(text).toContain(`[truncated ${largeResult.length} chars]`);
  });

  it('未超限工具负载保持不变', () => {
    const bundle = buildContextBundle(
      [
        {
          type: 'toolCall',
          id: 'small-1',
          name: 'Bash',
          kind: 'command',
          input: { cmd: 'ls' },
          result: 'ok',
          provider: 'openai',
        },
      ],
      { fromSeq: 0, throughSeq: 1, mode: 'seed', targetProvider: 'openai' },
    );
    expect(boundCodexContext(bundle)).toBe(bundle);
    expect(contextBundleToCodexItems(bundle)).toEqual([
      {
        type: 'function_call',
        name: 'Bash',
        arguments: '{"cmd":"ls"}',
        call_id: 'small-1',
      },
      {
        type: 'function_call_output',
        call_id: 'small-1',
        output: 'ok',
      },
    ]);
  });

  it('文本兜底使用同一份有界内容', () => {
    const { bundle } = oversizedBundle();
    const bounded = boundCodexContext(bundle);
    const text = renderContextText(bounded);
    expect(text.length).toBeLessThan(200_000);
    expect(text).toContain('_agentgo_truncated');
    expect(text).toContain('[truncated 3861044 chars]');
    expect(text).not.toContain('A'.repeat(10_000));
    expect(boundCodexContext(bounded)).toBe(bounded);
  });
});

describe('compaction summary mapping', () => {
  it('maps the summary entry to a user message before post-compaction items', () => {
    const bundle = buildContextBundle([{ type: 'user', id: 'u2', text: 'after' }], {
      fromSeq: 0,
      throughSeq: 5,
      mode: 'seed',
      targetProvider: 'openai',
      compaction: { compacted: true, summary: 'summary of earlier work' },
    });
    const items = contextBundleToCodexItems(bundle);
    expect(items).toHaveLength(2);
    expect(items[0]).toEqual({
      type: 'message',
      role: 'user',
      content: [
        { type: 'input_text', text: '[Compacted conversation summary]\nsummary of earlier work' },
      ],
    });
    expect(items[1]).toEqual({
      type: 'message',
      role: 'user',
      content: [{ type: 'input_text', text: 'after' }],
    });
  });
});
