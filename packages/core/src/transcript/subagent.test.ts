import { describe, expect, it } from 'vitest';
import type { ToolCallItem } from './types.js';
import { subagentView } from './subagent.js';

function task(overrides: Partial<ToolCallItem> = {}): ToolCallItem {
  return {
    type: 'toolCall',
    id: 'task-1',
    name: 'Task',
    kind: 'other',
    ...overrides,
  };
}

describe('subagentView', () => {
  it('extracts prompt, text, thinking and result', () => {
    const view = subagentView(
      task({
        input: { description: 'Explore', prompt: 'Find the code' },
        subagentItems: [
          { type: 'agentMessage', id: 'a1', text: 'Looking around' },
          {
            type: 'reasoning',
            id: 'r1',
            summary: ['plan'],
            content: ['inspect files'],
            text: 'done',
          },
          { type: 'raw', id: 'raw1', itemType: 'tool_use', item: { name: 'Read' } },
        ],
      }),
      'Found it',
    );
    expect(view?.description).toBe('Explore');
    expect(view?.prompt).toBe('Find the code');
    expect(view?.messages).toEqual([
      { id: 'a1', type: 'text', text: 'Looking around' },
      { id: 'r1', type: 'thinking', text: 'plan\ninspect files\ndone' },
    ]);
    expect(view?.resultText).toBe('Found it');
  });

  it('falls back to description when prompt is absent', () => {
    const view = subagentView(task({ input: { description: 'Explore' } }), undefined);
    expect(view?.prompt).toBe('Explore');
    expect(view?.messages).toEqual([]);
  });

  it('returns undefined when no subagent data is available', () => {
    expect(subagentView(task(), undefined)).toBeUndefined();
    expect(subagentView(task({ input: { command: 'ls' } }), '   ')).toBeUndefined();
  });
});
