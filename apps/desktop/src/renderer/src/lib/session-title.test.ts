import { describe, expect, it } from 'vitest';
import { messages as zh } from '@agentgo/i18n';
import { sessionTitle } from './session-title.js';

describe('sessionTitle', () => {
  it('shows a trimmed title truncated to 34 characters', () => {
    expect(sessionTitle({ id: 'session-abcdef', title: '  hello world  ' }, zh)).toBe('hello world');
    expect(sessionTitle({ id: 'session-abcdef', title: 'x'.repeat(40) }, zh)).toBe('x'.repeat(34));
  });

  it('falls back to the session id when the title is empty', () => {
    expect(sessionTitle({ id: '1234567890', title: '' }, zh)).toBe('会话 12345678');
    expect(sessionTitle({ id: '1234567890', title: '   ' }, zh)).toBe('会话 12345678');
  });
});
