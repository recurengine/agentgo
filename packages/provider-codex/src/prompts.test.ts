import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  codexPromptsDir,
  expandCodexPrompt,
  loadCodexPrompts,
  matchCodexPrompt,
} from './prompts.js';

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function promptsDir(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'agentgo-codex-prompts-'));
  dirs.push(root);
  const dir = join(root, 'prompts');
  await mkdir(dir, { recursive: true });
  return dir;
}

describe('codexPromptsDir', () => {
  it('prefers CODEX_HOME and falls back to ~/.codex', () => {
    expect(codexPromptsDir({ env: { CODEX_HOME: '/tmp/codex-home' } })).toBe(
      '/tmp/codex-home/prompts',
    );
    expect(codexPromptsDir({ env: {}, homeDir: '/home/alice' })).toBe(
      '/home/alice/.codex/prompts',
    );
  });
});

describe('loadCodexPrompts', () => {
  it('returns an empty list when the directory is missing', async () => {
    const root = await mkdtemp(join(tmpdir(), 'agentgo-codex-missing-'));
    dirs.push(root);
    await expect(
      loadCodexPrompts({ env: { CODEX_HOME: root } }),
    ).resolves.toEqual([]);
  });

  it('parses frontmatter and keeps only valid markdown files', async () => {
    const dir = await promptsDir();
    await writeFile(
      join(dir, 'review.md'),
      [
        '---',
        'description: "Review the current diff"',
        'argument-hint: "[branch]"',
        '---',
        '',
        'Review $ARGUMENTS on $1.',
        '',
      ].join('\n'),
    );
    await writeFile(join(dir, 'plain.md'), 'Plain body\n');
    await writeFile(join(dir, 'ignore.txt'), 'not markdown');
    await writeFile(join(dir, 'bad name.md'), 'invalid file name');

    const prompts = await loadCodexPrompts({
      env: { CODEX_HOME: join(dir, '..') },
    });
    expect(prompts.map((prompt) => prompt.name)).toEqual(['plain', 'review']);
    expect(prompts.find((prompt) => prompt.name === 'review')).toEqual({
      name: 'review',
      description: 'Review the current diff',
      argumentHint: '[branch]',
      body: 'Review $ARGUMENTS on $1.',
    });
    expect(prompts.find((prompt) => prompt.name === 'plain')?.description).toBe('');
  });
});

describe('matchCodexPrompt', () => {
  const prompts = [
    { name: 'review', description: '', body: 'Review $ARGUMENTS on $1.' },
    { name: 'plan', description: '', body: 'Plan.' },
  ];

  it('matches a command with arguments case-insensitively', () => {
    const matched = matchCodexPrompt('/Review main', prompts);
    expect(matched?.prompt.name).toBe('review');
    expect(matched?.args).toBe('main');
  });

  it('returns null for unknown commands or non-command text', () => {
    expect(matchCodexPrompt('/unknown', prompts)).toBeNull();
    expect(matchCodexPrompt('/usr/bin', prompts)).toBeNull();
    expect(matchCodexPrompt('review', prompts)).toBeNull();
  });
});

describe('expandCodexPrompt', () => {
  it('expands $ARGUMENTS, ${ARGUMENTS} and positional placeholders', () => {
    const body = 'all=$ARGUMENTS braced=${ARGUMENTS} first=$1 second=$2 missing=$3';
    expect(
      expandCodexPrompt({ name: 'review', description: '', body }, 'main fix'),
    ).toBe('all=main fix braced=main fix first=main second=fix missing=');
  });

  it('keeps user arguments literal', () => {
    expect(
      expandCodexPrompt(
        { name: 'review', description: '', body: 'Review $ARGUMENTS on $1.' },
        'explain $1 variable',
      ),
    ).toBe('Review explain $1 variable on explain.');
    expect(
      expandCodexPrompt({ name: 'review', description: '', body: 'cost $ARGUMENTS' }, '$&'),
    ).toBe('cost $&');
    expect(
      expandCodexPrompt(
        { name: 'review', description: '', body: 'cost $ARGUMENTS' },
        '$ARGUMENTS',
      ),
    ).toBe('cost $ARGUMENTS');
  });
});
