import { describe, expect, it } from 'vitest';
import {
  CODEX_INIT_PROMPT,
  CODEX_INIT_PROMPT_VERSION,
  CODEX_NATIVE_COMMANDS,
  LOCAL_COMMAND_OUTPUT_LIMIT,
  capLocalCommandOutput,
  findCodexNativeCommand,
  formatInvalidArguments,
  formatReviewOutput,
  formatStatus,
  formatUsage,
  parseReviewTarget,
} from './commands.js';

describe('[codex-agent-adapter/native-command-list] native command catalog', () => {
  it('declares the nine supported commands in order', () => {
    expect(CODEX_NATIVE_COMMANDS.map((command) => command.name)).toEqual([
      'compact',
      'review',
      'init',
      'new',
      'clear',
      'status',
      'usage',
      'pwd',
      'diff',
    ]);
    for (const command of CODEX_NATIVE_COMMANDS) {
      expect(command.description.length).toBeGreaterThan(0);
    }
    expect(CODEX_NATIVE_COMMANDS.find((command) => command.name === 'review')?.argumentHint)
      .toContain('--base');
  });

  it('[codex-agent-adapter/native-command-priority] matches names case-insensitively', () => {
    expect(findCodexNativeCommand({ name: 'COMPACT', args: '' })?.name).toBe('compact');
    expect(findCodexNativeCommand({ name: 'Review', args: '--base main' })?.name).toBe('review');
    expect(findCodexNativeCommand({ name: 'unknown', args: '' })).toBeNull();
  });

  it('[codex-agent-adapter/command-out-of-scope] excludes TUI-only commands', () => {
    const names = CODEX_NATIVE_COMMANDS.map((command) => command.name);
    for (const name of ['model', 'permissions', 'fork', 'undo', 'theme', 'vim']) {
      expect(names).not.toContain(name);
      expect(findCodexNativeCommand({ name, args: '' })).toBeNull();
    }
  });
});

describe('[codex-agent-adapter/command-review-targets] review target parsing', () => {
  it('defaults to uncommitted changes', () => {
    expect(parseReviewTarget('')).toEqual({
      ok: true,
      target: { type: 'uncommittedChanges' },
    });
    expect(parseReviewTarget('   ')).toEqual({
      ok: true,
      target: { type: 'uncommittedChanges' },
    });
    expect(parseReviewTarget('--uncommitted')).toEqual({
      ok: true,
      target: { type: 'uncommittedChanges' },
    });
  });

  it('maps a base branch', () => {
    expect(parseReviewTarget('--base main')).toEqual({
      ok: true,
      target: { type: 'baseBranch', branch: 'main' },
    });
  });

  it('maps a commit with optional title', () => {
    expect(parseReviewTarget('--commit abc1234')).toEqual({
      ok: true,
      target: { type: 'commit', sha: 'abc1234', title: null },
    });
    expect(parseReviewTarget('--commit abc1234 Fix UI colors')).toEqual({
      ok: true,
      target: { type: 'commit', sha: 'abc1234', title: 'Fix UI colors' },
    });
  });

  it('maps custom instructions with or without the flag', () => {
    expect(parseReviewTarget('--custom focus on tests')).toEqual({
      ok: true,
      target: { type: 'custom', instructions: 'focus on tests' },
    });
    expect(parseReviewTarget('focus on tests')).toEqual({
      ok: true,
      target: { type: 'custom', instructions: 'focus on tests' },
    });
  });

  it('rejects invalid arguments', () => {
    expect(parseReviewTarget('--uncommitted extra').ok).toBe(false);
    expect(parseReviewTarget('--base').ok).toBe(false);
    expect(parseReviewTarget('--base main extra').ok).toBe(false);
    expect(parseReviewTarget('--commit').ok).toBe(false);
    expect(parseReviewTarget('--commit nothex').ok).toBe(false);
    expect(parseReviewTarget('--custom').ok).toBe(false);
    expect(parseReviewTarget('--unknown value').ok).toBe(false);
  });
});

describe('local command formatting', () => {
  it('[codex-agent-adapter/command-status-real-data] formats Codex status without PII or secrets', () => {
    const status = formatStatus({
      model: 'gpt-5.1-codex',
      provider: 'openai',
      reasoning: 'high',
      route: 'gateway',
      mode: 'plan',
      workspace: '/tmp/ws',
      permissions: 'on-request / workspace-write',
      account: 'ChatGPT (plus)',
      rateLimits: [
        {
          label: 'primary',
          usedPercent: 20,
          windowDurationMins: 300,
          resetsAt: 1767225600,
        },
        { label: 'secondary', usedPercent: 5, windowDurationMins: 10080 },
      ],
      threadAttached: true,
      usage: { inputTokens: 10, cachedInputTokens: 4, outputTokens: 3 },
      contextWindow: { usedTokens: 13, windowTokens: 258000 },
    });
    expect(status).toContain('Model: gpt-5.1-codex');
    expect(status).toContain('Provider: openai');
    expect(status).toContain('Reasoning: high');
    expect(status).toContain('Route: gateway');
    expect(status).toContain('Workspace: /tmp/ws');
    expect(status).toContain('Permissions: on-request / workspace-write');
    expect(status).toContain('Account: ChatGPT (plus)');
    expect(status).toContain('Thread: attached');
    expect(status).toContain('Tokens: input 10 (cached 4), output 3');
    expect(status).toContain('Context window: 13 / 258000 tokens (0% used)');
    expect(status).toContain('Rate limits: 5h: 20% used, resets 2026-01-01T00:00:00.000Z');
    expect(status).toContain('7d: 5% used');
    expect(status).not.toContain('thread-1');
    expect(status).not.toContain('@');
    expect(status).not.toContain('gateway-token');
    expect(status).not.toContain('App server');
  });

  it('[codex-agent-adapter/command-status-new-session] omits thread usage before attach', () => {
    const status = formatStatus({
      model: 'default',
      route: 'native',
      workspace: '/tmp/ws',
      threadAttached: false,
      usage: { inputTokens: 10, cachedInputTokens: 4, outputTokens: 3 },
    });
    expect(status).toContain('Thread: not started');
    expect(status).not.toContain('Tokens:');
    expect(status).not.toContain('App server');
  });

  it('[codex-agent-adapter/command-status-degraded] lists unavailable data', () => {
    const status = formatStatus({
      route: 'native',
      workspace: '/tmp/ws',
      threadAttached: false,
      unavailable: ['config (rpc -32601)', 'rate limits (rpc -32601)'],
    });
    expect(status).toContain(
      'Unavailable: config (rpc -32601); rate limits (rpc -32601)',
    );
  });

  it('formats usage and the unavailable state', () => {
    expect(
      formatUsage({ inputTokens: 10, cachedInputTokens: 4, outputTokens: 3 }),
    ).toBe(
      ['Input tokens: 10', 'Cached input tokens: 4', 'Output tokens: 3', 'Total tokens: 13'].join(
        '\n',
      ),
    );
    expect(formatUsage(null)).toContain('not available');
  });

  it('formats review output and truncates long text', () => {
    expect(formatReviewOutput('Looks good.')).toBe('Looks good.');
    expect(formatReviewOutput('')).toBe('Review finished.');
    const truncated = formatReviewOutput('x'.repeat(LOCAL_COMMAND_OUTPUT_LIMIT + 10));
    expect(truncated.endsWith('[output truncated]')).toBe(true);
    expect(truncated.length).toBeLessThan(LOCAL_COMMAND_OUTPUT_LIMIT + 100);
  });

  it('caps local command output', () => {
    expect(capLocalCommandOutput('short')).toBe('short');
    const capped = capLocalCommandOutput('x'.repeat(10), 5);
    expect(capped).toBe('xxxxx\n\n[output truncated]');
  });

  it('formats invalid argument usage and exposes the init prompt', () => {
    expect(formatInvalidArguments('compact')).toBe('Usage: /compact (no arguments).');
    expect(CODEX_INIT_PROMPT).toContain('AGENTS.md');
    expect(CODEX_INIT_PROMPT_VERSION).toBe('codex-0.174-init-equivalent');
  });
});
