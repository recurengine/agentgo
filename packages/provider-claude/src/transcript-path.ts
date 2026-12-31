import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Claude Code names a project directory by replacing every non-alphanumeric
 * character in the cwd with `-` (the SDK truncates long keys; AgentGo
 * workspaces are short enough that truncation does not apply).
 */
export function claudeProjectKey(cwd: string): string {
  const sanitized = cwd.replace(/[^a-zA-Z0-9]/g, '-');
  return sanitized.length <= 200 ? sanitized : sanitized.slice(0, 200);
}

export function claudeProjectsRoot(configDir: string | null, homeDir: string): string {
  return join(configDir ?? join(homeDir, '.claude'), 'projects');
}

function projectDirs(root: string): string[] {
  try {
    return readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
  } catch {
    return [];
  }
}

/**
 * Find the project directory that already contains Claude transcripts. Falls
 * back to the computed key so a first seeded session lands where the CLI will
 * look for it.
 */
export function claudeProjectDir(input: {
  configDir: string | null;
  homeDir: string;
  cwd: string;
}): string {
  const root = claudeProjectsRoot(input.configDir, input.homeDir);
  for (const project of projectDirs(root)) {
    const dir = join(root, project);
    try {
      if (readdirSync(dir).some((name) => name.endsWith('.jsonl'))) return dir;
    } catch {
      // ignore unreadable project directories
    }
  }
  return join(root, claudeProjectKey(input.cwd));
}

export interface ClaudeTranscriptFile {
  path: string;
  subpath?: string;
}

/** Discover the main and subagent transcripts for one native session id. */
/** Discover the main and subagent transcripts for one native session id in one project directory. */
export function findClaudeTranscriptFilesIn(input: {
  projectDir: string;
  nativeSessionId: string;
}): ClaudeTranscriptFile[] {
  if (input.nativeSessionId.length === 0) return [];
  const files: ClaudeTranscriptFile[] = [];
  const main = join(input.projectDir, `${input.nativeSessionId}.jsonl`);
  if (existsSync(main) && statSync(main).isFile()) {
    files.push({ path: main });
  }
  const subRoot = join(input.projectDir, input.nativeSessionId, 'subagents');
  try {
    for (const name of readdirSync(subRoot)) {
      if (!name.endsWith('.jsonl')) continue;
      files.push({
        path: join(subRoot, name),
        subpath: `subagents/${name.slice(0, -'.jsonl'.length)}`,
      });
    }
  } catch {
    // no subagent transcripts
  }
  return files;
}

export function findClaudeTranscriptFiles(input: {
  configDir: string | null;
  homeDir: string;
  nativeSessionId: string;
}): ClaudeTranscriptFile[] {
  if (input.nativeSessionId.length === 0) return [];
  const root = claudeProjectsRoot(input.configDir, input.homeDir);
  const files: ClaudeTranscriptFile[] = [];
  for (const project of projectDirs(root)) {
    files.push(
      ...findClaudeTranscriptFilesIn({
        projectDir: join(root, project),
        nativeSessionId: input.nativeSessionId,
      }),
    );
  }
  return files;
}
