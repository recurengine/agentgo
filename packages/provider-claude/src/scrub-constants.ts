/** Claude Code environment switches scrubbed before spawning the CLI. */
export const CLAUDE_CODE_ROUTE_ENV = [
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_FOUNDRY',
] as const;

/** API key authentication is a legitimate first-party direct credential. */
export const NATIVE_KEEP_ANTHROPIC = new Set(['ANTHROPIC_API_KEY']);
