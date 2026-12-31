import { describe, expect, it } from 'vitest';
import {
  SESSION_TITLE_MAX_LENGTH,
  deriveSessionTitle,
  normalizeSessionTitle,
} from './title.js';

describe('deriveSessionTitle', () => {
  it('returns an empty title for empty or whitespace-only input', () => {
    expect(deriveSessionTitle('')).toBe('');
    expect(deriveSessionTitle(' \n\t\r\n ')).toBe('');
  });

  it('uses the first non-empty line and collapses whitespace', () => {
    expect(deriveSessionTitle('\n\n  hello   world  \nsecond line')).toBe('hello world');
    expect(deriveSessionTitle('first\tline\r\nsecond')).toBe('first line');
  });

  it('keeps a single short line unchanged', () => {
    expect(deriveSessionTitle('fix the bug')).toBe('fix the bug');
  });

  it('truncates by Unicode code point', () => {
    const input = '😀'.repeat(SESSION_TITLE_MAX_LENGTH + 5);
    expect([...deriveSessionTitle(input)]).toHaveLength(SESSION_TITLE_MAX_LENGTH);
  });

  it('does not split surrogate pairs', () => {
    const input = `${'a'.repeat(SESSION_TITLE_MAX_LENGTH - 1)}😀tail`;
    const title = deriveSessionTitle(input);
    expect([...title]).toHaveLength(SESSION_TITLE_MAX_LENGTH);
    expect(title.endsWith('😀')).toBe(true);
  });

  it('[session-chat/session-title-image-only] 纯图片首条消息使用文件名', () => {
    expect(deriveSessionTitle('screenshot.png')).toBe('screenshot.png');
    expect(deriveSessionTitle('  设计稿  final.jpg ')).toBe('设计稿 final.jpg');
  });
});

describe('[session-chat/rename-session-normalize] normalizeSessionTitle', () => {
  it('collapses whitespace, trims, and treats whitespace-only as empty', () => {
    expect(normalizeSessionTitle('  hello   world  ')).toBe('hello world');
    expect(normalizeSessionTitle('a\tb\r\nc')).toBe('a b c');
    expect(normalizeSessionTitle('')).toBe('');
    expect(normalizeSessionTitle(' \n\t\r\n ')).toBe('');
  });

  it('truncates by Unicode code point without splitting surrogate pairs', () => {
    const input = '😀'.repeat(SESSION_TITLE_MAX_LENGTH + 5);
    const title = normalizeSessionTitle(input);
    expect([...title]).toHaveLength(SESSION_TITLE_MAX_LENGTH);
    expect(title.endsWith('😀')).toBe(true);
  });

  it('keeps exactly 80 code points and truncates 81', () => {
    expect([...normalizeSessionTitle('x'.repeat(80))]).toHaveLength(80);
    expect([...normalizeSessionTitle('x'.repeat(81))]).toHaveLength(80);
  });
});
