import { describe, expect, it } from 'vitest';
import {
  filterAgentCommands,
  insertAgentCommand,
  isCommandShapedText,
  normalizeAgentCommands,
  parseCommandIntent,
  slashDraft,
  type AgentCommand,
} from './index.js';

function command(overrides: Partial<AgentCommand> = {}): AgentCommand {
  return {
    name: 'compact',
    description: 'Compact the conversation',
    ...overrides,
  };
}

describe('isCommandShapedText', () => {
  it('accepts /name and /name args but not absolute paths', () => {
    expect(isCommandShapedText('/compact')).toBe(true);
    expect(isCommandShapedText('/compact focus')).toBe(true);
    expect(isCommandShapedText('/project:plan')).toBe(true);
    expect(isCommandShapedText('/output-style:new')).toBe(true);
    expect(isCommandShapedText('/usr/bin')).toBe(false);
    expect(isCommandShapedText('/usr/bin is missing')).toBe(false);
    expect(isCommandShapedText('/')).toBe(false);
  });
});

describe('parseCommandIntent', () => {
  it('parses the leading command and trimmed args', () => {
    expect(parseCommandIntent('/clear')).toEqual({ name: 'clear', args: '' });
    expect(parseCommandIntent('/compact focus on tests')).toEqual({
      name: 'compact',
      args: 'focus on tests',
    });
    expect(parseCommandIntent('/project:plan')).toEqual({ name: 'project:plan', args: '' });
    expect(parseCommandIntent('/foo:bar\nnext line')).toEqual({
      name: 'foo:bar',
      args: 'next line',
    });
  });

  it('ignores ordinary text and absolute paths', () => {
    expect(parseCommandIntent('/usr/bin')).toBeUndefined();
    expect(parseCommandIntent('/usr/bin is missing')).toBeUndefined();
    expect(parseCommandIntent('hello')).toBeUndefined();
    expect(parseCommandIntent('/')).toBeUndefined();
  });
});

describe('slashDraft', () => {
  it('opens for the first token only', () => {
    expect(slashDraft('/')).toEqual({ query: '' });
    expect(slashDraft('/co')).toEqual({ query: 'co' });
    expect(slashDraft('/compact now')).toBeNull();
    expect(slashDraft('/compact\nnow')).toBeNull();
    expect(slashDraft('compact')).toBeNull();
    expect(slashDraft(' /compact')).toBeNull();
  });
});

describe('filterAgentCommands', () => {
  const commands: AgentCommand[] = [
    command({ name: 'compact', description: 'Compact' }),
    command({ name: 'config', description: 'Config' }),
    command({ name: 'review', description: 'Review', aliases: ['rv', 'code-review'] }),
  ];

  it('matches name prefixes case-insensitively, then alias prefixes', () => {
    expect(filterAgentCommands(commands, 'CO').map((item) => item.name)).toEqual([
      'compact',
      'config',
      'review',
    ]);
  });

  it('matches aliases after names', () => {
    expect(filterAgentCommands(commands, 'rv').map((item) => item.name)).toEqual(['review']);
    expect(filterAgentCommands(commands, 'code').map((item) => item.name)).toEqual(['review']);
  });

  it('returns every command for an empty query', () => {
    expect(filterAgentCommands(commands, '').map((item) => item.name)).toEqual([
      'compact',
      'config',
      'review',
    ]);
  });

  it('returns no matches without changing the input list', () => {
    expect(filterAgentCommands(commands, 'zzz')).toEqual([]);
    expect(commands.map((item) => item.name)).toEqual(['compact', 'config', 'review']);
  });
});

describe('insertAgentCommand', () => {
  it('inserts a slash and a trailing space only when arguments are expected', () => {
    expect(insertAgentCommand(command())).toBe('/compact');
    expect(insertAgentCommand(command({ argumentHint: '<file>' }))).toBe('/compact ');
    expect(insertAgentCommand(command({ argumentHint: '   ' }))).toBe('/compact');
  });

  it('strips an accidental leading slash from the canonical name', () => {
    expect(insertAgentCommand(command({ name: '/compact' }))).toBe('/compact');
  });
});

describe('normalizeAgentCommands', () => {
  it('strips leading slashes and drops empty names', () => {
    expect(
      normalizeAgentCommands([
        command({ name: '/compact' }),
        command({ name: '   ' }),
        command({ name: 'init', description: '' }),
      ]),
    ).toEqual([
      { name: 'compact', description: 'Compact the conversation' },
      { name: 'init', description: '' },
    ]);
  });

  it('dedupes case-insensitively with builtin precedence', () => {
    const result = normalizeAgentCommands([
      command({ name: 'review', description: 'custom' }),
      command({ name: 'Review', description: 'builtin', builtin: true }),
    ]);
    expect(result).toEqual([
      { name: 'Review', description: 'builtin', builtin: true },
    ]);
  });

  it('normalizes aliases and caps the list', () => {
    const result = normalizeAgentCommands([
      command({
        name: 'review',
        aliases: ['/rv', 'rv', '', 42 as unknown as string],
      }),
    ]);
    expect(result[0]?.aliases).toEqual(['rv']);
  });

  it('keeps at most 500 commands', () => {
    const many = Array.from({ length: 620 }, (_, index) =>
      command({ name: `command-${index}` }),
    );
    expect(normalizeAgentCommands(many)).toHaveLength(500);
  });
});
