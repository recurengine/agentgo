import { describe, expect, it } from 'vitest';
import type { TranscriptItem } from '../transcript/types.js';
import {
  buildContextBundle,
  buildContextEntries,
  contextBundleHasContent,
  renderContextText,
} from './index.js';

const items: TranscriptItem[] = [
  { type: 'user', id: 'u1', text: 'hello' },
  { type: 'agentMessage', id: 'a1', text: 'hi', provider: 'anthropic' },
  {
    type: 'reasoning',
    id: 'r1',
    summary: ['plan'],
    content: ['think'],
    signature: 'sig',
    encrypted: 'enc',
    provider: 'anthropic',
  },
  {
    type: 'toolCall',
    id: 't1',
    name: 'Bash',
    kind: 'command',
    input: { cmd: 'ls' },
    result: 'ok',
    provider: 'anthropic',
  },
  { type: 'agentSwitch', id: 's1', agentId: 'codex', previousAgentId: 'claude' },
  { type: 'turnStatus', id: 'ts1', turnId: 'turn', status: 'failed' },
  { type: 'raw', id: 'raw1', item: { secret: true }, provider: 'anthropic' },
];

describe('context bundle', () => {
  it('preserves opaque data for the same provider', () => {
    const entries = buildContextEntries(items, 'anthropic');
    const reasoning = entries.find((entry) => entry.type === 'reasoning');
    expect(reasoning).toMatchObject({ signature: 'sig', encrypted: 'enc' });
  });

  it('strips opaque data across providers', () => {
    const entries = buildContextEntries(items, 'openai');
    const reasoning = entries.find((entry) => entry.type === 'reasoning');
    expect(reasoning).toEqual({ type: 'reasoning', text: 'plan\nthink' });
  });

  it('keeps tool structure and drops raw/turn status', () => {
    const entries = buildContextEntries(items, 'openai');
    expect(entries.map((entry) => entry.type)).toEqual([
      'user',
      'assistant',
      'reasoning',
      'toolCall',
      'note',
    ]);
    expect(entries.find((entry) => entry.type === 'toolCall')).toMatchObject({
      name: 'Bash',
      input: { cmd: 'ls' },
      result: 'ok',
    });
  });

  it('builds a stable digest and sequence bounds', () => {
    const first = buildContextBundle(items, {
      fromSeq: 10,
      throughSeq: 20,
      mode: 'delta',
      targetProvider: 'openai',
    });
    const second = buildContextBundle(items, {
      fromSeq: 10,
      throughSeq: 20,
      mode: 'delta',
      targetProvider: 'openai',
    });
    expect(first.digest).toBe(second.digest);
    expect(first.fromSeq).toBe(10);
    expect(first.throughSeq).toBe(20);
    expect(first.mode).toBe('delta');
  });

  it('detects empty content and renders nothing', () => {
    const empty = buildContextBundle([], {
      fromSeq: 0,
      throughSeq: 0,
      mode: 'seed',
      targetProvider: 'openai',
    });
    expect(contextBundleHasContent(empty)).toBe(false);
    expect(renderContextText(empty)).toBe('');
  });

  it('renders a bootstrap transcript with the handoff marker', () => {
    const bundle = buildContextBundle(items, {
      fromSeq: 0,
      throughSeq: 5,
      mode: 'seed',
      targetProvider: 'openai',
    });
    const text = renderContextText(bundle);
    expect(text).toContain('[Conversation transcript]');
    expect(text).toContain('User: hello');
    expect(text).toContain('Tool call: Bash (command)');
    expect(text).toContain('[End of prior transcript. The new user message follows.]');
    expect(text).not.toContain('"secret"');
  });
});

describe('[session-chat/agent-switch-handoff-empty] 空历史不产生播种', () => {
  it('只有切换标记时不视为会话内容', () => {
    const bundle = buildContextBundle(
      [{ type: 'agentSwitch', id: 's1', agentId: 'claude', previousAgentId: 'codex' }],
      { fromSeq: 0, throughSeq: 1, mode: 'seed', targetProvider: 'anthropic' },
    );
    expect(bundle.entries).toHaveLength(1);
    expect(contextBundleHasContent(bundle)).toBe(false);
  });

  it('切换标记加真实消息时仍有内容', () => {
    const bundle = buildContextBundle(
      [
        { type: 'agentSwitch', id: 's1', agentId: 'claude', previousAgentId: 'codex' },
        { type: 'user', id: 'u1', text: 'hello' },
      ],
      { fromSeq: 0, throughSeq: 2, mode: 'seed', targetProvider: 'anthropic' },
    );
    expect(contextBundleHasContent(bundle)).toBe(true);
  });
});

describe('compaction-aware context bundle', () => {
  const afterCompaction: TranscriptItem[] = [{ type: 'user', id: 'u2', text: 'after compact' }];

  it('prepends the CLI summary before post-compaction messages', () => {
    const bundle = buildContextBundle(afterCompaction, {
      fromSeq: 0,
      throughSeq: 5,
      mode: 'seed',
      targetProvider: 'openai',
      compaction: { compacted: true, summary: 'summary of earlier work' },
    });
    expect(bundle.entries.map((entry) => entry.type)).toEqual(['summary', 'user']);
    expect(bundle.entries[0]).toEqual({ type: 'summary', text: 'summary of earlier work' });
    const text = renderContextText(bundle);
    expect(text).toContain('[Compacted conversation summary]');
    expect(text).toContain('summary of earlier work');
    expect(text).toContain('User: after compact');
    expect(text.indexOf('Compacted conversation summary')).toBeLessThan(
      text.indexOf('User: after compact'),
    );
  });

  it('uses a placeholder note when compaction has no summary', () => {
    const bundle = buildContextBundle(afterCompaction, {
      fromSeq: 0,
      throughSeq: 5,
      mode: 'seed',
      targetProvider: 'openai',
      compaction: { compacted: true },
    });
    expect(bundle.entries[0]).toMatchObject({ type: 'note' });
    expect(JSON.stringify(bundle.entries[0])).toContain('compacted by the agent CLI');
    expect(contextBundleHasContent(bundle)).toBe(true);
    const text = renderContextText(bundle);
    expect(text).toContain('summary is not available');
    expect(text).toContain('User: after compact');
  });

  it('treats a summary-only bundle as content', () => {
    const bundle = buildContextBundle([], {
      fromSeq: 0,
      throughSeq: 5,
      mode: 'seed',
      targetProvider: 'openai',
      compaction: { compacted: true, summary: 'only summary' },
    });
    expect(contextBundleHasContent(bundle)).toBe(true);
    expect(renderContextText(bundle)).toContain('only summary');
  });

  it('does not treat a placeholder-only bundle as content', () => {
    const bundle = buildContextBundle([], {
      fromSeq: 0,
      throughSeq: 5,
      mode: 'seed',
      targetProvider: 'openai',
      compaction: { compacted: true },
    });
    expect(contextBundleHasContent(bundle)).toBe(false);
  });

  it('leaves uncompacted bundles unchanged', () => {
    const bundle = buildContextBundle(afterCompaction, {
      fromSeq: 0,
      throughSeq: 5,
      mode: 'seed',
      targetProvider: 'openai',
    });
    expect(bundle.entries.map((entry) => entry.type)).toEqual(['user']);
  });
});
