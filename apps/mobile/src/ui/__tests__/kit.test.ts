import { messages as zh } from '@agentgo/i18n';
import type { MobileSession } from '@agentgo/core/mobile';
import { mobileSessionTitle, sortMobileSessionsByLastUserMessage } from '../kit';

function session(title: string, id = 'session-abcdef'): MobileSession {
  return {
    id,
    agentId: 'fake-agent',
    status: 'completed',
    title,
    createdAt: 1,
    updatedAt: 1,
    lastUserMessageAt: 1,
    lastSeq: 0,
  };
}

describe('[mobile-workspace/session-title] mobileSessionTitle', () => {
  it('shows a trimmed title truncated to 34 characters', () => {
    expect(mobileSessionTitle(session('  hello world  '), zh)).toBe('hello world');
    expect(mobileSessionTitle(session('x'.repeat(40)), zh)).toBe('x'.repeat(34));
  });

  it('falls back to the session id when the title is empty', () => {
    expect(mobileSessionTitle(session('', '1234567890'), zh)).toBe('会话 12345678');
    expect(mobileSessionTitle(session('   ', '1234567890'), zh)).toBe('会话 12345678');
  });
});

describe('[mobile-workspace/session-list-order] 会话排序与分组', () => {
  function at(id: string, createdAt: number, lastUserMessageAt: number): MobileSession {
    return { ...session('', id), createdAt, lastUserMessageAt };
  }

  it('按最后用户消息时间倒序，相同值时按创建时间倒序、再按 id 升序', () => {
    const list = [
      at('c', 200, 100),
      at('b', 100, 300),
      at('a', 200, 300),
      at('d', 100, 300),
    ];
    expect(sortMobileSessionsByLastUserMessage(list).map((item) => item.id)).toEqual([
      'a',
      'b',
      'd',
      'c',
    ]);
  });
});
