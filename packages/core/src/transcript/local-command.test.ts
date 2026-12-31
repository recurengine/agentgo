import { describe, expect, it } from 'vitest';
import {
  localCommandOutputForDisplay,
  localCommandText,
  parseLocalCommandText,
  stripAnsiEscapes,
} from './local-command.js';

const command = (name: string, args?: string, message?: string): string =>
  `<command-name>/${name}</command-name>\n            <command-message>${message ?? name}</command-message>\n            <command-args>${args ?? ''}</command-args>`;

describe('[session-chat/local-command-fail-open] 本地命令解析', () => {
  it('parses a command envelope with and without arguments', () => {
    expect(parseLocalCommandText(command('clear'))).toEqual({
      kind: 'command',
      command: { name: 'clear', raw: command('clear') },
    });
    expect(parseLocalCommandText(command('compact', 'focus on tests'))).toMatchObject({
      kind: 'command',
      command: { name: 'compact', args: 'focus on tests' },
    });
  });

  it('keeps a description only when it differs from the name', () => {
    expect(
      parseLocalCommandText(command('review', '', 'Review the current changes')),
    ).toMatchObject({
      kind: 'command',
      command: { name: 'review', message: 'Review the current changes' },
    });
  });

  it('recognizes caveat and stdout envelopes', () => {
    expect(
      parseLocalCommandText(
        '<local-command-caveat>The command below was run directly in Claude Code.</local-command-caveat>',
      ),
    ).toMatchObject({ kind: 'caveat' });
    expect(
      parseLocalCommandText(
        '<local-command-stdout>\u001b[2mCompacted\u001b[22m (ctrl+o)</local-command-stdout>',
      ),
    ).toEqual({
      kind: 'output',
      text: 'Compacted (ctrl+o)',
      raw: '<local-command-stdout>\u001b[2mCompacted\u001b[22m (ctrl+o)</local-command-stdout>',
    });
  });

  it('fails open for ordinary text and partial envelopes', () => {
    expect(parseLocalCommandText('/clear')).toBeNull();
    expect(parseLocalCommandText('please keep <command-name>x</command-name> as text')).toBeNull();
    expect(parseLocalCommandText('<command-name>/clear</command-name> trailing prose')).toBeNull();
    expect(parseLocalCommandText('<command-name></command-name>')).toBeNull();
  });

  it('formats display text and strips ANSI escapes', () => {
    expect(localCommandText({ name: 'clear' })).toBe('/clear');
    expect(localCommandText({ name: 'compact', args: 'focus' })).toBe('/compact focus');
    expect(stripAnsiEscapes('\u001b[31mred\u001b[0m')).toBe('red');
  });
});

describe('[session-chat/local-command-status-timezone] /status 时间本地化', () => {
  const output = 'Rate limits: 7d: 16% used, resets 2026-12-17T07:57:29.000Z';

  it('rewrites UTC timestamps in /status output through the formatter', () => {
    const at = Date.parse('2026-12-17T07:57:29.000Z');
    expect(
      localCommandOutputForDisplay({ name: 'status', output }, (value) => `local:${value}`),
    ).toBe(`Rate limits: 7d: 16% used, resets local:${at}`);
  });

  it('leaves other commands, empty output and malformed timestamps unchanged', () => {
    expect(localCommandOutputForDisplay({ name: 'pwd', output }, () => 'x')).toBe(output);
    expect(localCommandOutputForDisplay({ name: 'status' }, () => 'x')).toBeUndefined();
    expect(
      localCommandOutputForDisplay(
        { name: 'status', output: 'resets 2026-13-99T99:99:99.000Z' },
        () => 'x',
      ),
    ).toBe('resets 2026-13-99T99:99:99.000Z');
  });
});
