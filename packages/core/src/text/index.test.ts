import { describe, expect, it } from 'vitest';
import { splitTextChunks } from './index.js';

describe('splitTextChunks', () => {
  it('keeps short text whole and empty text renderable', () => {
    expect(splitTextChunks('hello')).toEqual(['hello']);
    expect(splitTextChunks('')).toEqual(['']);
  });

  it('reassembles to the original text', () => {
    const text = Array.from({ length: 500 }, (_, index) => `line ${index}`).join('\n');
    const chunks = splitTextChunks(text, 64);
    expect(chunks.join('')).toBe(text);
    expect(chunks.length).toBeGreaterThan(1);
  });

  it('prefers newline boundaries and keeps the newline', () => {
    const chunks = splitTextChunks('aaaa\nbbbb\ncccc', 10);
    expect(chunks).toEqual(['aaaa\nbbbb\n', 'cccc']);
  });

  it('splits single long lines at the budget without adding breaks', () => {
    const text = 'x'.repeat(25);
    const chunks = splitTextChunks(text, 10);
    expect(chunks.join('')).toBe(text);
    expect(chunks).toEqual(['x'.repeat(10), 'x'.repeat(10), 'x'.repeat(5)]);
  });
});
