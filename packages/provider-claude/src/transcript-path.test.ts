import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { claudeProjectKey, findClaudeTranscriptFiles } from './transcript-path.js';

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('claude transcript path', () => {
  it('derives the SDK project key', () => {
    expect(claudeProjectKey('/Users/dev/code/demo')).toBe('-Users-dev-code-demo');
  });

  it('finds the main and subagent transcripts', async () => {
    const home = await mkdtemp(join(tmpdir(), 'agentgo-claude-path-'));
    dirs.push(home);
    const project = join(home, '.claude', 'projects', '-work-demo');
    const subagents = join(project, 'native-1', 'subagents');
    await mkdir(subagents, { recursive: true });
    await writeFile(join(project, 'native-1.jsonl'), '{"type":"user"}\n');
    await writeFile(join(subagents, 'agent-a.jsonl'), '{"type":"assistant"}\n');
    const files = findClaudeTranscriptFiles({
      configDir: null,
      homeDir: home,
      nativeSessionId: 'native-1',
    });
    expect(files.map((file) => file.subpath ?? '').sort()).toEqual(
      ['', 'subagents/agent-a'].sort(),
    );
  });
});
