import { describe, expect, it } from 'vitest';
import type { TranscriptRow } from './index.js';
import { buildCompactedTranscript, findCompactionCut } from './index.js';

function line(entry: Record<string, unknown>, seq: number, extra: Partial<TranscriptRow> = {}): TranscriptRow {
  return {
    type: String(entry.type),
    payload: entry,
    seq,
    rowKind: 'line',
    ...(entry.type === 'system' ? {} : { provider: 'anthropic' }),
    ...extra,
  };
}

function user(uuid: string, content: string, seq: number): TranscriptRow {
  return line({ type: 'user', uuid, message: { role: 'user', content } }, seq);
}

function assistant(uuid: string, content: string, seq: number): TranscriptRow {
  return line(
    { type: 'assistant', uuid, message: { role: 'assistant', content: [{ type: 'text', text: content }] } },
    seq,
  );
}

function boundary(uuid: string, seq: number): TranscriptRow {
  return line({ type: 'system', uuid, subtype: 'compact_boundary' }, seq);
}

function compactSummary(uuid: string, content: string, seq: number): TranscriptRow {
  return line(
    { type: 'user', uuid, isCompactSummary: true, message: { role: 'user', content } },
    seq,
  );
}

function codexMarker(uuid: string, seq: number, summary?: string): TranscriptRow {
  return line(
    {
      type: 'system',
      uuid,
      subtype: 'context_compaction',
      ...(summary === undefined ? {} : { summary }),
    },
    seq,
  );
}

describe('buildCompactedTranscript', () => {
  it('keeps the full transcript when no compaction marker exists', () => {
    const rows = [user('u1', 'alpha', 1), assistant('a1', 'beta', 2), user('u2', 'gamma', 3)];
    const view = buildCompactedTranscript(rows);
    expect(view.compacted).toBe(false);
    expect(view.summary).toBeUndefined();
    expect(view.items.map((item) => (item.type === 'user' ? item.text : item.type))).toEqual([
      'alpha',
      'agentMessage',
      'gamma',
    ]);
  });

  it('drops rows before a Claude compact boundary and exposes its summary', () => {
    const rows = [
      user('u1', 'alpha', 1),
      assistant('a1', 'beta', 2),
      boundary('s1', 3),
      compactSummary('sum1', 'The earlier work covered alpha.', 4),
      user('u2', 'gamma', 5),
      assistant('a2', 'delta', 6),
    ];
    const view = buildCompactedTranscript(rows);
    expect(view.compacted).toBe(true);
    expect(view.summary).toBe('The earlier work covered alpha.');
    expect(view.items.map((item) => (item.type === 'user' ? item.text : item.type))).toEqual([
      'gamma',
      'agentMessage',
    ]);
    expect(JSON.stringify(view.items)).not.toContain('alpha');
  });

  it('uses the latest compaction when several exist', () => {
    const rows = [
      user('u1', 'one', 1),
      boundary('s1', 2),
      compactSummary('sum1', 'first summary', 3),
      user('u2', 'two', 4),
      boundary('s2', 5),
      compactSummary('sum2', 'second summary', 6),
      user('u3', 'three', 7),
    ];
    const view = buildCompactedTranscript(rows);
    expect(view.summary).toBe('second summary');
    expect(view.items.map((item) => (item.type === 'user' ? item.text : item.type))).toEqual([
      'three',
    ]);
  });

  it('reads the Codex summary field from context_compaction rows', () => {
    const rows = [
      user('u1', 'alpha', 1),
      codexMarker('s1', 2, 'Codex compacted summary.'),
      user('u2', 'beta', 3),
    ];
    const view = buildCompactedTranscript(rows);
    expect(view.compacted).toBe(true);
    expect(view.summary).toBe('Codex compacted summary.');
    expect(view.items.map((item) => (item.type === 'user' ? item.text : item.type))).toEqual([
      'beta',
    ]);
  });

  it('compacts without a summary when context_compaction has none', () => {
    const rows = [user('u1', 'alpha', 1), codexMarker('s1', 2), user('u2', 'beta', 3)];
    const view = buildCompactedTranscript(rows);
    expect(view.compacted).toBe(true);
    expect(view.summary).toBeUndefined();
    expect(view.items.map((item) => (item.type === 'user' ? item.text : item.type))).toEqual([
      'beta',
    ]);
  });

  it('does not reuse an older Claude summary after a later summary-less compaction', () => {
    const rows = [
      user('u1', 'alpha', 1),
      boundary('s1', 2),
      compactSummary('sum1', 'old summary', 3),
      user('u2', 'beta', 4),
      codexMarker('s2', 5),
      user('u3', 'gamma', 6),
    ];
    const view = buildCompactedTranscript(rows);
    expect(view.compacted).toBe(true);
    expect(view.summary).toBeUndefined();
    expect(view.items.map((item) => (item.type === 'user' ? item.text : item.type))).toEqual([
      'gamma',
    ]);
  });

  it('treats a standalone summary row as a compaction point', () => {
    const rows = [user('u1', 'alpha', 1), compactSummary('sum1', 'only summary', 2), user('u2', 'beta', 3)];
    const view = buildCompactedTranscript(rows);
    expect(view.compacted).toBe(true);
    expect(view.summary).toBe('only summary');
    expect(view.items.map((item) => (item.type === 'user' ? item.text : item.type))).toEqual([
      'beta',
    ]);
  });

  it('keeps a summary even when no messages follow the compaction', () => {
    const rows = [user('u1', 'alpha', 1), boundary('s1', 2), compactSummary('sum1', 'final summary', 3)];
    const view = buildCompactedTranscript(rows);
    expect(view.compacted).toBe(true);
    expect(view.summary).toBe('final summary');
    expect(view.items).toEqual([]);
  });

  it('ignores compaction rows that belong to a sidechain', () => {
    const rows = [
      user('u1', 'alpha', 1),
      line(
        { type: 'user', uuid: 'sum-side', isCompactSummary: true, message: { role: 'user', content: 'side' } },
        2,
        { isSidechain: true },
      ),
      line({ type: 'system', uuid: 'b-side', subtype: 'compact_boundary' }, 3, { subpath: 'subagents/agent-1' }),
      user('u2', 'beta', 4),
    ];
    expect(findCompactionCut(rows)).toBeUndefined();
    const view = buildCompactedTranscript(rows);
    expect(view.compacted).toBe(false);
    expect(view.items.map((item) => (item.type === 'user' ? item.text : item.type))).toEqual([
      'alpha',
      'beta',
    ]);
  });

  it('tolerates a summary row written immediately before a boundary', () => {
    const rows = [user('u1', 'alpha', 1), compactSummary('sum1', 'pre summary', 2), boundary('s1', 3), user('u2', 'beta', 4)];
    const view = buildCompactedTranscript(rows);
    expect(view.summary).toBe('pre summary');
    expect(view.items.map((item) => (item.type === 'user' ? item.text : item.type))).toEqual([
      'beta',
    ]);
  });
});
