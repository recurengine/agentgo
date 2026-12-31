import { describe, expect, it } from 'vitest';
import type { TranscriptItem } from '@agentgo/core/transcript';
import { establishesNativeContext, hasConversationContent } from './context-handoff.js';

function user(text: string): TranscriptItem {
  return { type: 'user', id: 'u1', text, status: 'completed' };
}

function agentMessage(text: string): TranscriptItem {
  return { type: 'agentMessage', id: 'a1', text, provider: 'fake', status: 'completed' };
}

describe('hasConversationContent', () => {
  it('空 transcript 没有对话内容', () => {
    expect(hasConversationContent([])).toBe(false);
  });

  it('仅 Agent 切换标记或 turn 状态不算对话内容', () => {
    const items: TranscriptItem[] = [
      { type: 'agentSwitch', id: 'switch-1', agentId: 'fake-agent-b' },
      { type: 'turnStatus', id: 'status-t1', turnId: 't1', status: 'failed' },
    ];
    expect(hasConversationContent(items)).toBe(false);
  });

  it('空白用户消息不算对话内容', () => {
    expect(hasConversationContent([user('   \n\t')])).toBe(false);
  });

  it.each([
    ['user', user('hello')],
    ['agentMessage', agentMessage('hello')],
    [
      'reasoning',
      {
        type: 'reasoning',
        id: 'r1',
        summary: [],
        content: [],
        provider: 'fake',
        status: 'completed',
      } satisfies TranscriptItem,
    ],
    [
      'toolCall',
      {
        type: 'toolCall',
        id: 't1',
        name: 'Read',
        kind: 'other',
        provider: 'fake',
        status: 'completed',
      } satisfies TranscriptItem,
    ],
    [
      'raw',
      { type: 'raw', id: 'raw-1', provider: 'fake', item: { type: 'unknown' } } satisfies TranscriptItem,
    ],
  ])('%s 视为对话内容', (_name, item) => {
    expect(hasConversationContent([item])).toBe(true);
  });
});

describe('establishesNativeContext', () => {
  it('completed 与 canceled 保留原生上下文，failed 不保留', () => {
    expect(establishesNativeContext('completed')).toBe(true);
    expect(establishesNativeContext('canceled')).toBe(true);
    expect(establishesNativeContext('failed')).toBe(false);
    expect(establishesNativeContext('running')).toBe(false);
  });
});
