/**
 * Claude Code records local slash commands in its native transcript as XML-ish
 * envelopes spread over three rows:
 *
 *   user   <local-command-caveat>…</local-command-caveat>
 *   user   <command-name>/compact</command-name>…<command-args></command-args>
 *   system <local-command-stdout>…</local-command-stdout>  (subtype local_command)
 *
 * Agentgo projects the durable rows into client-visible transcript items, so
 * these envelopes are normalized there instead of showing raw tags.
 */

export interface LocalCommand {
  /** Command name without the leading slash. */
  name: string;
  /** Arguments after the command name, trimmed; omitted when empty. */
  args?: string;
  /** CLI-provided description, omitted when it merely repeats the name. */
  message?: string;
  /** Cleaned stdout, omitted when empty. */
  output?: string;
  /** True when the command produced an error result. */
  isError?: boolean;
  /** Stable diagnostic code for error results. */
  code?: string;
  /** Original envelope text, kept for diagnostics; never rendered. */
  raw?: string;
}

export type ParsedLocalCommand =
  | { kind: 'command'; command: LocalCommand }
  | { kind: 'caveat'; raw: string }
  | { kind: 'output'; text: string; raw: string };

/** Default visible lines for local-command output before expanding. */
export const LOCAL_COMMAND_PREVIEW_LINES = 16;

const COMMAND_ENVELOPE =
  /^\s*<command-name>([\s\S]*?)<\/command-name>\s*(?:<command-message>([\s\S]*?)<\/command-message>\s*)?(?:<command-args>([\s\S]*?)<\/command-args>\s*)?$/;
const CAVEAT_ENVELOPE = /^\s*<local-command-caveat>([\s\S]*?)<\/local-command-caveat>\s*$/;
const STDOUT_ENVELOPE =
  /^\s*<local-command-stdout>([\s\S]*?)<\/local-command-stdout>\s*$/;
const STDERR_ENVELOPE =
  /^\s*<local-command-stderr>([\s\S]*?)<\/local-command-stderr>\s*$/;

/** Strip CSI/OSC ANSI escape sequences while preserving tabs and newlines. */
export function stripAnsiEscapes(text: string): string {
  return text
    // eslint-disable-next-line no-control-regex -- ANSI escapes are control sequences.
    .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, '')
    // eslint-disable-next-line no-control-regex -- ANSI escapes are control sequences.
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '');
}

function normalizedName(value: string): string | undefined {
  const name = value.replace(/^\/+/, '').trim();
  return name.length === 0 ? undefined : name;
}

function trimmedOrUndefined(value: string | undefined): string | undefined {
  const text = value?.trim() ?? '';
  return text.length === 0 ? undefined : text;
}

/**
 * Parse a complete local-command envelope. Returns null for ordinary text and
 * for malformed/partial envelopes so callers can fail open to the raw text.
 */
export function parseLocalCommandText(text: string): ParsedLocalCommand | null {
  const caveat = CAVEAT_ENVELOPE.exec(text);
  if (caveat !== null) return { kind: 'caveat', raw: text };

  const stdout = STDOUT_ENVELOPE.exec(text) ?? STDERR_ENVELOPE.exec(text);
  if (stdout !== null) {
    return { kind: 'output', text: stripAnsiEscapes(stdout[1] ?? ''), raw: text };
  }

  const command = COMMAND_ENVELOPE.exec(text);
  if (command === null) return null;
  const name = normalizedName(command[1] ?? '');
  if (name === undefined) return null;
  const args = trimmedOrUndefined(command[3]);
  const message = trimmedOrUndefined(command[2]);
  return {
    kind: 'command',
    command: {
      name,
      ...(args === undefined ? {} : { args }),
      ...(message === undefined || message.toLowerCase() === name.toLowerCase()
        ? {}
        : { message }),
      raw: text,
    },
  };
}

/** Client-facing text for a local command, e.g. `/compact focus`. */
export function localCommandText(command: Pick<LocalCommand, 'name' | 'args'>): string {
  return `/${command.name}${command.args === undefined ? '' : ` ${command.args}`}`;
}

const UTC_TIMESTAMP = /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z\b/g;

/**
 * Codex reports rate-limit reset times inside `/status` as UTC ISO strings.
 * Localize them for display without changing the durable transcript; other
 * local commands keep their raw output.
 */
export function localCommandOutputForDisplay(
  command: Pick<LocalCommand, 'name' | 'output'>,
  formatTimestamp: (at: number) => string,
): string | undefined {
  if (command.output === undefined) return undefined;
  if (command.name.toLowerCase() !== 'status') return command.output;
  return command.output.replace(UTC_TIMESTAMP, (match) => {
    const at = Date.parse(match);
    return Number.isNaN(at) ? match : formatTimestamp(at);
  });
}
