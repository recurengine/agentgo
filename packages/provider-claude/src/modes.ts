import type { PermissionMode } from '@anthropic-ai/claude-agent-sdk';
import type { AgentMode } from '@agentgo/provider';

/** Modes exposed by the Claude adapter. Danger modes are never declared. */
export const CLAUDE_MODES: readonly AgentMode[] = [
  { id: 'default' },
  { id: 'plan' },
  { id: 'auto' },
  { id: 'acceptEdits' },
];

const PERMISSION_MODES: Record<string, PermissionMode> = {
  default: 'default',
  plan: 'plan',
  auto: 'auto',
  acceptEdits: 'acceptEdits',
};

/**
 * Map a generic mode id to the Claude Agent SDK permission mode.
 * Missing/empty mode keeps the current default; unknown ids return null so the
 * adapter can fail closed instead of silently changing behavior.
 */
export function claudePermissionMode(mode: string | undefined): PermissionMode | null {
  if (mode === undefined || mode.length === 0) return 'default';
  return PERMISSION_MODES[mode] ?? null;
}
