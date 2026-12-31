import { readdir, readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** A Codex custom prompt loaded from `$CODEX_HOME/prompts/*.md`. */
export interface CodexPrompt {
  /** File stem, used as the slash command name. */
  name: string;
  description: string;
  argumentHint?: string;
  /** Prompt body with frontmatter removed. */
  body: string;
}

export interface CodexPromptOptions {
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
}

const MAX_PROMPT_BYTES = 64 * 1024;
const MAX_PROMPTS = 200;
const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

/** Directory Codex reads custom prompts from, before home isolation. */
export function codexPromptsDir(options: CodexPromptOptions = {}): string {
  const env = options.env ?? process.env;
  const configured = env.CODEX_HOME?.trim();
  if (configured !== undefined && configured.length > 0) {
    return join(configured, 'prompts');
  }
  return join(options.homeDir ?? homedir(), '.codex', 'prompts');
}

function headerValue(header: string, key: string): string | undefined {
  const pattern = new RegExp(`^\\s*${key.replace(/[-]/g, '\\-')}\\s*:\\s*(.*)$`, 'i');
  for (const line of header.split('\n')) {
    const match = pattern.exec(line);
    if (match === null) continue;
    let value = match[1]?.trim() ?? '';
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    return value;
  }
  return undefined;
}

function parsePromptFile(raw: string): { description: string; argumentHint?: string; body: string } {
  const normalized = raw.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  if (lines[0]?.trim() !== '---') {
    return { description: '', body: normalized.trim() };
  }
  let end = -1;
  for (let index = 1; index < lines.length; index += 1) {
    if (lines[index]?.trim() === '---') {
      end = index;
      break;
    }
  }
  if (end === -1) {
    return { description: '', body: normalized.trim() };
  }
  const header = lines.slice(1, end).join('\n');
  const body = lines.slice(end + 1).join('\n').replace(/^\n+/, '').trim();
  const description = headerValue(header, 'description') ?? '';
  const argumentHint =
    headerValue(header, 'argument-hint') ?? headerValue(header, 'argument_hint');
  return {
    description,
    ...(argumentHint === undefined || argumentHint.length === 0 ? {} : { argumentHint }),
    body,
  };
}

function isMissingPath(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

/**
 * Read custom prompts from disk. Missing directories yield an empty list;
 * other filesystem errors propagate so callers can surface an error state.
 */
export async function loadCodexPrompts(
  options: CodexPromptOptions = {},
): Promise<CodexPrompt[]> {
  const dir = codexPromptsDir(options);
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (isMissingPath(error)) return [];
    throw error;
  }
  const names = entries
    .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.md'))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b))
    .slice(0, MAX_PROMPTS);
  const prompts: CodexPrompt[] = [];
  for (const filename of names) {
    const name = filename.slice(0, -'.md'.length);
    if (!NAME_PATTERN.test(name)) continue;
    const path = join(dir, filename);
    try {
      const info = await stat(path);
      if (!info.isFile() || info.size > MAX_PROMPT_BYTES) continue;
      const raw = await readFile(path, 'utf8');
      const parsed = parsePromptFile(raw);
      prompts.push({
        name,
        description: parsed.description,
        ...(parsed.argumentHint === undefined
          ? {}
          : { argumentHint: parsed.argumentHint }),
        body: parsed.body,
      });
    } catch (error) {
      if (isMissingPath(error)) continue;
      throw error;
    }
  }
  return prompts;
}

/** Find the prompt addressed by a `^/name( args)?$` input. */
export function matchCodexPrompt(
  text: string,
  prompts: readonly CodexPrompt[],
): { prompt: CodexPrompt; args: string } | null {
  const match = /^\/([A-Za-z0-9][A-Za-z0-9_-]*)(?:\s+([\s\S]*))?$/.exec(text.trim());
  if (match === null) return null;
  const name = match[1]?.toLowerCase() ?? '';
  const prompt = prompts.find((candidate) => candidate.name.toLowerCase() === name);
  if (prompt === undefined) return null;
  return { prompt, args: (match[2] ?? '').trim() };
}

/** Expand `$ARGUMENTS`, `${ARGUMENTS}` and `$1`..`$9` in a prompt body. */
export function expandCodexPrompt(prompt: CodexPrompt, args: string): string {
  const positional = args.length === 0 ? [] : args.split(/\s+/);
  // Positional substitution runs only over the original body so that `$1` in
  // the user's arguments is preserved literally. Argument insertion uses
  // split/join so `$&`, `$'` and similar replacement patterns stay literal.
  const withPositional = prompt.body.replace(
    /\$([1-9])/g,
    (_, index: string) => positional[Number(index) - 1] ?? '',
  );
  // A function replacer inserts the arguments literally: `$&`, `$1` and even
  // a literal `$ARGUMENTS` typed by the user are not interpreted again.
  return withPositional.replace(/\$\{ARGUMENTS\}|\$ARGUMENTS/g, () => args);
}
