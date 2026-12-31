import { describe, expect, it } from 'vitest';
import { isRedundantRawItem } from './raw.js';

describe('isRedundantRawItem', () => {
  it('marks Responses echo and tool scaffolding as redundant', () => {
    const types = [
      'function_call',
      'function_call_output',
      'custom_tool_call',
      'custom_tool_call_output',
      'local_shell_call',
      'local_shell_call_output',
      'web_search_call',
      'userMessage',
    ];
    for (const type of types) {
      expect(isRedundantRawItem(type, { type })).toBe(true);
    }
  });

  it('treats every non-assistant message as an echo', () => {
    for (const role of ['user', 'developer', 'system', undefined]) {
      expect(isRedundantRawItem('message', { type: 'message', role })).toBe(true);
    }
    expect(isRedundantRawItem('message', undefined)).toBe(true);
    expect(isRedundantRawItem('message', 'not-an-object')).toBe(true);
  });

  it('keeps assistant messages, reasoning and genuinely unknown items', () => {
    expect(isRedundantRawItem('message', { role: 'assistant' })).toBe(false);
    expect(isRedundantRawItem('reasoning', { id: 'r1' })).toBe(false);
    expect(isRedundantRawItem('agentMessage', { id: 'a1' })).toBe(false);
    expect(isRedundantRawItem('futureThreadItem', { id: 'f1' })).toBe(false);
    expect(isRedundantRawItem(undefined, { id: 'x' })).toBe(false);
  });
});
