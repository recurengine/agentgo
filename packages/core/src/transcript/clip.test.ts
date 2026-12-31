import { describe, expect, it } from 'vitest';
import { clipVisualLines, displayWidth, userPromptView, utf8ByteLength } from './clip.js';

describe('displayWidth', () => {
  it('counts ASCII, CJK, emoji and combining marks', () => {
    expect(displayWidth('abc')).toBe(3);
    expect(displayWidth('你好')).toBe(4);
    expect(displayWidth('🙂')).toBe(2);
    expect(displayWidth('é')).toBe(1);
  });
});

describe('clipVisualLines', () => {
  it('keeps the head and counts hidden lines', () => {
    const result = clipVisualLines('a\nb\nc\nd', { maxLines: 3 });
    expect(result.lines).toEqual(['a', 'b', 'c']);
    expect(result.hiddenLineCount).toBe(1);
    expect(result.totalLineCount).toBe(4);
  });

  it('keeps the tail in original order', () => {
    const result = clipVisualLines('a\nb\nc\nd', { maxLines: 2, mode: 'tail' });
    expect(result.lines).toEqual(['c', 'd']);
    expect(result.hiddenLineCount).toBe(2);
  });

  it('wraps long lines by estimated columns', () => {
    const result = clipVisualLines('abcdef', { maxLines: 1, columns: 3 });
    expect(result.lines).toEqual(['abc']);
    expect(result.hiddenLineCount).toBe(1);
    expect(result.totalLineCount).toBe(2);
  });

  it('returns no lines for empty text', () => {
    expect(clipVisualLines('', { maxLines: 3 })).toEqual({
      lines: [],
      hiddenLineCount: 0,
      totalLineCount: 0,
    });
  });
});

describe('userPromptView', () => {
  it('does not truncate at or below 10,000 characters', () => {
    const text = 'a'.repeat(10_000);
    expect(userPromptView(text)).toEqual({ head: text, truncated: false });
  });

  it('keeps first and last 2,500 characters', () => {
    const text = `${'a'.repeat(2_600)}${'b'.repeat(6_000)}${'c'.repeat(2_600)}`;
    const view = userPromptView(text);
    expect(view.truncated).toBe(true);
    expect(view.head).toBe('a'.repeat(2_500));
    expect(view.tail).toBe('c'.repeat(2_500));
    expect(view.hiddenLines).toBe(1);
    expect(view.hiddenBytes).toBe(6_200);
  });
});

describe('utf8ByteLength', () => {
  it('counts UTF-8 bytes', () => {
    expect(utf8ByteLength('a')).toBe(1);
    expect(utf8ByteLength('你好')).toBe(6);
    expect(utf8ByteLength('🙂')).toBe(4);
  });
});

function legacyClipVisualLines(
  text: string,
  options: { maxLines: number; columns?: number; maxChars?: number; mode?: 'head' | 'tail' },
): { lines: string[]; hiddenLineCount: number; totalLineCount: number } {
  const columns = Math.max(1, Math.floor(options.columns ?? 80));
  const maxLines = Math.max(1, Math.floor(options.maxLines));
  if (text.length === 0) return { lines: [], hiddenLineCount: 0, totalLineCount: 0 };
  const splitVisualLine = (line: string): string[] => {
    if (line.length === 0) return [''];
    const parts: string[] = [];
    let current = '';
    let width = 0;
    for (const char of line) {
      const next = displayWidth(char);
      if (width > 0 && width + next > columns) {
        parts.push(current);
        current = '';
        width = 0;
      }
      current += char;
      width += next;
    }
    if (current.length > 0 || parts.length === 0) parts.push(current);
    return parts;
  };
  const all: string[] = [];
  for (const line of text.split('\n')) all.push(...splitVisualLine(line));
  const totalLineCount = all.length;
  const mode = options.mode ?? 'head';
  let lines = mode === 'tail' ? all.slice(-maxLines) : all.slice(0, maxLines);
  let hiddenLineCount = Math.max(0, totalLineCount - lines.length);
  const maxChars = Math.max(1, Math.floor(options.maxChars ?? maxLines * columns * 4));
  let charCount = lines.reduce((sum, line) => sum + line.length, 0);
  if (charCount > maxChars) {
    while (lines.length > 1 && charCount > maxChars) {
      const removed = mode === 'tail' ? lines.shift() : lines.pop();
      charCount -= removed?.length ?? 0;
      hiddenLineCount += 1;
    }
    if (charCount > maxChars) {
      const line = lines[0] ?? '';
      const keep = Math.max(0, maxChars - 1);
      let used = 0;
      let out = '';
      for (const char of line) {
        const next = displayWidth(char);
        if (used + next > keep) break;
        out += char;
        used += next;
      }
      lines = [`${out}…`];
    }
  }
  return { lines, hiddenLineCount, totalLineCount };
}

describe('clipVisualLines scanner parity', () => {
  it('matches the legacy implementation across randomized inputs', () => {
    const alphabet = ['a', 'b', ' ', '你', '🙂', '\u200b', '\u0301', '\n', '\t', '.'];
    let seed = 0x12345678;
    const random = (): number => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 0x1_0000_0000;
    };
    for (let iteration = 0; iteration < 400; iteration += 1) {
      const length = Math.floor(random() * 120);
      let text = '';
      for (let index = 0; index < length; index += 1) {
        text += alphabet[Math.floor(random() * alphabet.length)] ?? '';
      }
      const options = {
        maxLines: 1 + Math.floor(random() * 8),
        columns: 1 + Math.floor(random() * 12),
        mode: random() < 0.5 ? ('head' as const) : ('tail' as const),
        ...(random() < 0.5 ? { maxChars: 1 + Math.floor(random() * 30) } : {}),
      };
      expect(clipVisualLines(text, options)).toEqual(legacyClipVisualLines(text, options));
    }
  });

  it('handles trailing newlines and surrogate pairs', () => {
    expect(clipVisualLines('a\n', { maxLines: 5 })).toEqual({
      lines: ['a', ''],
      hiddenLineCount: 0,
      totalLineCount: 2,
    });
    expect(clipVisualLines('🙂🙂', { maxLines: 1, columns: 2 })).toEqual({
      lines: ['🙂'],
      hiddenLineCount: 1,
      totalLineCount: 2,
    });
  });
});
