/**
 * Cross-agent slash-command catalog model and pure helpers.
 *
 * Command names never include the leading `/`. Adapters normalize whatever the
 * underlying CLI reports into this shape; clients use the helpers below for
 * triggering, filtering and insertion so desktop, mobile and Daemon behave the
 * same way.
 */

export type AgentCommandState = 'ready' | 'unsupported' | 'unavailable' | 'error';

export interface AgentCommand {
  /** Canonical command name without the leading `/`. */
  name: string;
  /** May be empty when the CLI does not provide one. */
  description: string;
  /** Hint for arguments, e.g. `<file>`; never inserted literally. */
  argumentHint?: string;
  /** Alternate names that resolve to this command. */
  aliases?: string[];
  /** True when the command belongs to the CLI itself. */
  builtin?: boolean;
  /** Diagnostic origin, e.g. claude, acp, codex-prompt. */
  source?: string;
}

export interface AgentCommandList {
  commands: AgentCommand[];
  state: AgentCommandState;
  /** Stable machine code such as turn_running, session_ended, timeout. */
  code?: string;
  /** Human-readable fallback detail for the UI. */
  detail?: string;
}

export interface SlashDraft {
  /** Text after the leading `/`, without surrounding whitespace. */
  query: string;
}

export const MAX_AGENT_COMMANDS = 500;
const MAX_ALIASES = 20;

const COMMAND_PREFIX = /^\/([A-Za-z0-9][A-Za-z0-9_.:-]*)(?:\s|$)/;

export interface CommandIntent {
  /** Command name without the leading slash, exactly as typed. */
  name: string;
  /** Arguments after the command name, trimmed; empty for a bare command. */
  args: string;
}

/**
 * True for text that looks like `/name` or `/name args` (and not like an
 * absolute path such as `/usr/bin`). Used for guards that should not affect
 * ordinary messages beginning with a slash.
 */
export function isCommandShapedText(text: string): boolean {
  return COMMAND_PREFIX.test(text);
}

/**
 * Parse the leading command of a user message. Returns undefined for ordinary
 * text and absolute paths so callers can treat those as normal messages.
 */
export function parseCommandIntent(text: string): CommandIntent | undefined {
  const match = COMMAND_PREFIX.exec(text);
  if (match === null) return undefined;
  return {
    name: match[1] ?? '',
    args: text.slice(match[0].length).trim(),
  };
}

/**
 * Return the command query only while the whole input is a single `/token`
 * with no whitespace. Once the user types an argument the menu closes.
 */
export function slashDraft(value: string): SlashDraft | null {
  if (!value.startsWith('/')) return null;
  if (/\s/.test(value)) return null;
  return { query: value.slice(1) };
}

/**
 * Filter commands by name prefix first, then alias prefix. Case-insensitive,
 * stable order for ties.
 */
export function filterAgentCommands(
  commands: readonly AgentCommand[],
  query: string,
): AgentCommand[] {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) return [...commands];
  const ranked: Array<{ command: AgentCommand; rank: number; index: number }> = [];
  commands.forEach((command, index) => {
    const name = command.name.toLowerCase();
    let rank: number | null = null;
    if (name === needle) rank = 0;
    else if (name.startsWith(needle)) rank = 1;
    else {
      for (const alias of command.aliases ?? []) {
        const normalized = alias.toLowerCase();
        if (normalized === needle) {
          rank = 2;
          break;
        }
        if (normalized.startsWith(needle)) rank = 3;
      }
    }
    if (rank !== null) ranked.push({ command, rank, index });
  });
  ranked.sort((a, b) => a.rank - b.rank || a.index - b.index);
  return ranked.map((entry) => entry.command);
}

/**
 * Text to insert when the user selects a command. A trailing space is only
 * added when the command actually takes arguments; the hint itself is never
 * inserted so it cannot be sent as an argument by accident.
 */
export function insertAgentCommand(command: AgentCommand): string {
  const name = command.name.replace(/^\/+/, '').trim();
  const hint = command.argumentHint?.trim() ?? '';
  return `/${name}${hint.length > 0 ? ' ' : ''}`;
}

function cleanName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const name = value.replace(/^\/+/, '').trim();
  return name.length === 0 ? null : name;
}

function cleanAliases(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const aliases: string[] = [];
  for (const entry of value) {
    const name = cleanName(entry);
    if (name === null) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    aliases.push(name);
    if (aliases.length >= MAX_ALIASES) break;
  }
  return aliases;
}

/**
 * Normalize adapter output: strip leading slashes, drop empty names, dedupe by
 * case-insensitive name (builtin rows win) and cap the list size.
 */
export function normalizeAgentCommands(
  commands: readonly AgentCommand[],
): AgentCommand[] {
  const byKey = new Map<string, { command: AgentCommand; index: number }>();
  for (const raw of commands) {
    const name = cleanName(raw?.name);
    if (name === null) continue;
    const key = name.toLowerCase();
    const description = typeof raw.description === 'string' ? raw.description : '';
    const argumentHint =
      typeof raw.argumentHint === 'string' && raw.argumentHint.trim().length > 0
        ? raw.argumentHint.trim()
        : undefined;
    const aliases = cleanAliases(raw.aliases);
    const builtin = raw.builtin === true ? true : undefined;
    const source =
      typeof raw.source === 'string' && raw.source.trim().length > 0
        ? raw.source.trim()
        : undefined;
    const command: AgentCommand = {
      name,
      description,
      ...(argumentHint === undefined ? {} : { argumentHint }),
      ...(aliases.length === 0 ? {} : { aliases }),
      ...(builtin === undefined ? {} : { builtin }),
      ...(source === undefined ? {} : { source }),
    };
    const existing = byKey.get(key);
    if (existing === undefined) {
      byKey.set(key, { command, index: byKey.size });
      continue;
    }
    if (command.builtin === true && existing.command.builtin !== true) {
      byKey.set(key, { command, index: existing.index });
    }
  }
  return [...byKey.values()]
    .sort((a, b) => a.index - b.index)
    .slice(0, MAX_AGENT_COMMANDS)
    .map((entry) => entry.command);
}


/** Unavailable probe codes after which retrying command discovery can succeed. */
export const RETRYABLE_COMMAND_UNAVAILABLE_CODES: ReadonlySet<string> = new Set([
  'unauthenticated',
  'credential_missing',
  'model_unavailable',
  'model_retired',
  'commands_not_announced',
  'command_probe_timeout',
  'worker_unavailable',
  'worker_not_open',
  'worker_closed',
  'session_not_open',
  'remote_timeout',
]);

/** Whether the command menu should offer a retry action for this state/code. */
export function isCommandStatusRetryable(
  status: string,
  code: string | undefined,
): boolean {
  if (status === 'error') return true;
  if (status !== 'unavailable') return false;
  return RETRYABLE_COMMAND_UNAVAILABLE_CODES.has(code ?? '');
}
