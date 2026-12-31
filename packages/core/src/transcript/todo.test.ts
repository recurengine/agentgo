import { describe, expect, it } from 'vitest';
import { isTodoToolName, parseTodoList } from './todo.js';

describe('isTodoToolName', () => {
  it('matches TodoWrite spellings only', () => {
    expect(isTodoToolName('TodoWrite')).toBe(true);
    expect(isTodoToolName('todo_write')).toBe(true);
    expect(isTodoToolName('Write')).toBe(false);
    expect(isTodoToolName('mcp__slack__write')).toBe(false);
    expect(isTodoToolName(undefined)).toBe(false);
  });
});

describe('parseTodoList', () => {
  it('parses input.todos and computes progress', () => {
    const view = parseTodoList({
      input: {
        todos: [
          { content: 'design', status: 'completed' },
          { content: 'implement', status: 'in_progress', activeForm: 'implementing' },
          { content: 'test', status: 'pending' },
        ],
      },
    });
    expect(view?.total).toBe(3);
    expect(view?.completed).toBe(1);
    expect(view?.inProgress?.content).toBe('implement');
    expect(view?.items[1]?.activeForm).toBe('implementing');
  });

  it('falls back to result.structured.newTodos', () => {
    const view = parseTodoList({
      result: {
        structured: {
          newTodos: [
            { content: 'one', status: 'completed' },
            { content: 'two', status: 'pending' },
          ],
        },
      },
    });
    expect(view?.items.map((item) => item.content)).toEqual(['one', 'two']);
    expect(view?.completed).toBe(1);
  });

  it('accepts string items and normalizes status aliases', () => {
    const view = parseTodoList({
      input: {
        items: ['plain', { text: 'working', status: 'in-progress' }, { title: 'done', status: 'done' }],
      },
    });
    expect(view?.items.map((item) => item.status)).toEqual([
      'pending',
      'in_progress',
      'completed',
    ]);
  });

  it('returns undefined for empty or invalid lists', () => {
    expect(parseTodoList({ input: { todos: [] } })).toBeUndefined();
    expect(parseTodoList({ input: { todos: [{ status: 'pending' }] } })).toBeUndefined();
    expect(parseTodoList({ input: { count: 2 } })).toBeUndefined();
  });
});
