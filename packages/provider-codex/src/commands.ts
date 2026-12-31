import type { CommandIntent } from '@agentgo/core/agent-command';
import type { TokenUsage } from '@agentgo/core/usage-stats';

export type CodexNativeCommandName =
  | 'compact'
  | 'review'
  | 'init'
  | 'new'
  | 'clear'
  | 'status'
  | 'usage'
  | 'pwd'
  | 'diff';

export interface CodexNativeCommandDefinition {
  name: CodexNativeCommandName;
  description: string;
  argumentHint?: string;
  acceptsArguments: boolean;
}

/** Commands mapped by the adapter to stable app-server RPCs or local actions. */
export const CODEX_NATIVE_COMMANDS: readonly CodexNativeCommandDefinition[] = [
  {
    name: 'compact',
    description: 'Compress the conversation context.',
    acceptsArguments: false,
  },
  {
    name: 'review',
    description: 'Review code changes.',
    argumentHint: '[--base <branch> | --commit <sha> | --custom <instructions>]',
    acceptsArguments: true,
  },
  {
    name: 'init',
    description: 'Create or update AGENTS.md for this project.',
    acceptsArguments: false,
  },
  {
    name: 'new',
    description: 'Start a new Codex conversation thread.',
    acceptsArguments: false,
  },
  {
    name: 'clear',
    description: 'Clear the conversation and start a new Codex thread.',
    acceptsArguments: false,
  },
  {
    name: 'status',
    description: 'Show session and thread status.',
    acceptsArguments: false,
  },
  {
    name: 'usage',
    description: 'Show token usage for this thread.',
    acceptsArguments: false,
  },
  {
    name: 'pwd',
    description: 'Show the workspace directory.',
    acceptsArguments: false,
  },
  {
    name: 'diff',
    description: 'Show the current git diff.',
    acceptsArguments: false,
  },
];

export function findCodexNativeCommand(
  intent: CommandIntent,
): CodexNativeCommandDefinition | null {
  const name = intent.name.toLowerCase();
  return CODEX_NATIVE_COMMANDS.find((command) => command.name === name) ?? null;
}

export type CodexReviewTarget =
  | { type: 'uncommittedChanges' }
  | { type: 'baseBranch'; branch: string }
  | { type: 'commit'; sha: string; title: string | null }
  | { type: 'custom'; instructions: string };

export type ParseReviewTargetResult =
  | { ok: true; target: CodexReviewTarget }
  | { ok: false; message: string };

const REVIEW_SHA = /^[0-9a-fA-F]{7,64}$/;

/**
 * Parse the text arguments of `/review`. Codex's TUI uses a picker; agentgo
 * exposes the same four targets through explicit text arguments.
 */
export function parseReviewTarget(args: string): ParseReviewTargetResult {
  const trimmed = args.trim();
  if (trimmed.length === 0) {
    return { ok: true, target: { type: 'uncommittedChanges' } };
  }
  const parts = trimmed.split(/\s+/);
  const head = parts[0] ?? '';
  const rest = parts.slice(1);
  if (head === '--uncommitted') {
    if (rest.length > 0) {
      return { ok: false, message: 'Usage: /review --uncommitted (no arguments).' };
    }
    return { ok: true, target: { type: 'uncommittedChanges' } };
  }
  if (head === '--base') {
    const branch = rest[0];
    if (branch === undefined || rest.length !== 1) {
      return { ok: false, message: 'Usage: /review --base <branch>.' };
    }
    return { ok: true, target: { type: 'baseBranch', branch } };
  }
  if (head === '--commit') {
    const sha = rest[0];
    if (sha === undefined || !REVIEW_SHA.test(sha)) {
      return { ok: false, message: 'Usage: /review --commit <sha> [title].' };
    }
    const title = rest.slice(1).join(' ').trim();
    return {
      ok: true,
      target: { type: 'commit', sha, title: title.length === 0 ? null : title },
    };
  }
  if (head === '--custom') {
    const instructions = rest.join(' ').trim();
    if (instructions.length === 0) {
      return { ok: false, message: 'Usage: /review --custom <instructions>.' };
    }
    return { ok: true, target: { type: 'custom', instructions } };
  }
  if (head.startsWith('--')) {
    return { ok: false, message: `Unknown /review option: ${head}` };
  }
  return { ok: true, target: { type: 'custom', instructions: trimmed } };
}

export function formatReviewOutput(value: unknown): string {
  const text = typeof value === 'string' ? value.trim() : '';
  return capLocalCommandOutput(text.length === 0 ? 'Review finished.' : text);
}

export interface CodexStatusRateLimit {
  label: string;
  usedPercent: number;
  windowDurationMins?: number | null;
  resetsAt?: number | null;
}

export interface CodexStatusUsage {
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
}

export interface CodexStatusInput {
  model?: string;
  provider?: string;
  reasoning?: string;
  route: 'native' | 'gateway';
  mode?: 'default' | 'plan' | 'auto';
  workspace: string;
  permissions?: string;
  account?: string;
  rateLimits?: readonly CodexStatusRateLimit[];
  threadAttached: boolean;
  usage?: CodexStatusUsage | null;
  contextWindow?: { usedTokens: number; windowTokens: number } | null;
  unavailable?: readonly string[];
}

function formatRateLimitWindow(minutes: number | null | undefined): string | null {
  if (minutes === null || minutes === undefined || minutes <= 0) return null;
  if (minutes % 1440 === 0) return `${minutes / 1440}d`;
  if (minutes % 60 === 0) return `${minutes / 60}h`;
  return `${minutes}m`;
}

function formatRateLimit(limit: CodexStatusRateLimit): string {
  const label = formatRateLimitWindow(limit.windowDurationMins) ?? limit.label;
  const usedPercent = Math.max(0, Math.min(100, Math.round(limit.usedPercent)));
  const reset =
    limit.resetsAt === null || limit.resetsAt === undefined
      ? ''
      : `, resets ${new Date(limit.resetsAt * 1000).toISOString()}`;
  return `${label}: ${usedPercent}% used${reset}`;
}

/**
 * Codex TUI 风格的本地状态摘要。Deliberately omits native thread ids,
 * gateway credentials/URLs, account email and workspace names. Optional
 * fields are omitted instead of being fabricated when upstream data is
 * unavailable.
 */
export function formatStatus(input: CodexStatusInput): string {
  const lines = [
    'Agent: Codex',
    `Model: ${input.model ?? 'default'}`,
  ];
  if (input.provider !== undefined) lines.push(`Provider: ${input.provider}`);
  if (input.reasoning !== undefined) lines.push(`Reasoning: ${input.reasoning}`);
  lines.push(
    `Route: ${input.route}`,
    `Mode: ${input.mode ?? 'default'}`,
    `Workspace: ${input.workspace}`,
  );
  if (input.permissions !== undefined) lines.push(`Permissions: ${input.permissions}`);
  if (input.account !== undefined) lines.push(`Account: ${input.account}`);
  lines.push(`Thread: ${input.threadAttached ? 'attached' : 'not started'}`);
  if (input.threadAttached && input.usage !== undefined && input.usage !== null) {
    lines.push(
      `Tokens: input ${input.usage.inputTokens} (cached ${input.usage.cachedInputTokens}), output ${input.usage.outputTokens}`,
    );
  }
  if (input.contextWindow !== undefined && input.contextWindow !== null) {
    const { usedTokens, windowTokens } = input.contextWindow;
    const percent =
      windowTokens > 0 ? Math.round((usedTokens / windowTokens) * 100) : 0;
    lines.push(
      `Context window: ${usedTokens} / ${windowTokens} tokens (${percent}% used)`,
    );
  }
  if (input.rateLimits !== undefined && input.rateLimits.length > 0) {
    lines.push(`Rate limits: ${input.rateLimits.map(formatRateLimit).join('; ')}`);
  }
  if (input.unavailable !== undefined && input.unavailable.length > 0) {
    lines.push(`Unavailable: ${input.unavailable.join('; ')}`);
  }
  return lines.join('\n');
}

export function formatUsage(total: TokenUsage | null): string {
  if (total === null) {
    return 'Usage is not available for this thread yet. It is reported after the next model response.';
  }
  const input = total.inputTokens ?? 0;
  const cached = total.cachedInputTokens ?? 0;
  const output = total.outputTokens ?? 0;
  return [
    `Input tokens: ${input}`,
    `Cached input tokens: ${cached}`,
    `Output tokens: ${output}`,
    `Total tokens: ${input + output}`,
  ].join('\n');
}

export function formatInvalidArguments(name: string): string {
  return `Usage: /${name} (no arguments).`;
}

export const LOCAL_COMMAND_OUTPUT_LIMIT = 64 * 1024;

export function capLocalCommandOutput(
  text: string,
  limit = LOCAL_COMMAND_OUTPUT_LIMIT,
): string {
  if (text.length <= limit) return text;
  return `${text.slice(0, limit)}\n\n[output truncated]`;
}

/**
 * Equivalent of Codex 0.174's `/init` action: the TUI submits a bundled prompt
 * to `turn/start`. agentgo keeps its own copy so runtime never reads the Codex
 * installation, which may be unavailable in packaged distributions.
 *
 * Version marker: codex-0.174-init-equivalent.
 */
export const CODEX_INIT_PROMPT_VERSION = 'codex-0.174-init-equivalent';

export const CODEX_INIT_PROMPT = [
  'Generate or update a file named AGENTS.md at the repository root that serves as a contributor guide for this project.',
  'If AGENTS.md already exists, update it instead of replacing it.',
  'Keep the document concise (200-400 words) and cover: project structure, build and test commands, coding style, testing conventions, and commit/PR conventions.',
  'Inspect the repository so every section reflects the actual code and tooling; do not invent commands or directories.',
  'Title it "Repository Guidelines".',
].join('\n');
