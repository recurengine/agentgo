import { describe, expect, it } from 'vitest';
import { parseMarkdown } from './parse.js';
import { findStableBoundary, updateMarkdown, type MarkdownStreamState } from './stream.js';

function streamThrough(text: string): MarkdownStreamState {
  let state: MarkdownStreamState | null = null;
  for (let index = 1; index <= text.length; index += 1) {
    state = updateMarkdown(state, text.slice(0, index), true);
  }
  return updateMarkdown(state, text, false);
}

describe('streaming markdown', () => {
  it('final state equals a full parse', () => {
    const text = [
      '# Title',
      '',
      'First paragraph with **bold** text.',
      '',
      '```ts',
      'const value = 1;',
      '',
      'const next = 2;',
      '```',
      '',
      '- one',
      '- two',
      '',
      '> quote',
      '',
      '| a | b |',
      '| - | - |',
      '| 1 | 2 |',
    ].join('\n');
    const state = streamThrough(text);
    expect(state.displayBlocks).toEqual(parseMarkdown(text));
    expect(state.pendingText).toBe('');
  });

  it('commits stable blocks and re-parses only the tail', () => {
    const first = updateMarkdown(null, 'one\n\ntwo', true);
    expect(first.committedLength).toBe(5);
    expect(first.displayBlocks).toEqual(parseMarkdown('one\n\ntwo'));
    const firstBlocks = first.blocks;

    const next = updateMarkdown(first, 'one\n\ntwo three', true);
    expect(next.blocks).toBe(firstBlocks);
    expect(next.committedLength).toBe(5);
    expect(next.displayBlocks).toEqual(parseMarkdown('one\n\ntwo three'));

    const committed = updateMarkdown(next, 'one\n\ntwo three\n\nfour', true);
    expect(committed.committedLength).toBe(16);
    expect(committed.blocks.length).toBeGreaterThan(firstBlocks.length);
    expect(committed.displayBlocks).toEqual(parseMarkdown('one\n\ntwo three\n\nfour'));
  });

  it('does not commit blank lines inside fenced code blocks', () => {
    const text = '```\na\n\nb\n```\n\nafter';
    const state = updateMarkdown(null, text, true);
    expect(state.committedLength).toBe(text.indexOf('after'));
  });

  it('does not split loose lists at blank lines', () => {
    const text = '- one\n\n- two\n\nparagraph';
    const state = updateMarkdown(null, text, true);
    expect(state.committedLength).toBe(text.indexOf('paragraph'));
  });

  it('falls back to pending text when the tail exceeds the budget', () => {
    const state = updateMarkdown(null, 'a'.repeat(50), true, { maxTailChars: 16 });
    expect(state.displayBlocks).toEqual([]);
    expect(state.pendingText).toBe('a'.repeat(50));
    expect(state.committedLength).toBe(0);
  });

  it('resets on non-prefix text and finalizes without streaming', () => {
    const streamed = updateMarkdown(null, 'hello', true);
    const replaced = updateMarkdown(streamed, 'world', true);
    expect(replaced.displayBlocks).toEqual(parseMarkdown('world'));
    expect(replaced.committedLength).toBe(0);
    const final = updateMarkdown(replaced, 'world', false);
    expect(final.streaming).toBe(false);
    expect(final.displayBlocks).toEqual(parseMarkdown('world'));
  });

  it('finds boundaries after tables and quotes only when a new block follows', () => {
    expect(findStableBoundary('| a |\n\n| b |')).toBe(-1);
    expect(findStableBoundary('| a |\n\nplain')).toBe(7);
    expect(findStableBoundary('> quote\n\n> more')).toBe(-1);
    expect(findStableBoundary('> quote\n\nplain')).toBe(9);
  });
});
