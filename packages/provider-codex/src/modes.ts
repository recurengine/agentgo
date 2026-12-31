import type { AgentMode, EffortLevel } from '@agentgo/provider';

/**
 * Modes exposed by the Codex adapter.
 * `default` and `plan` are the terminal's collaboration modes; `auto` keeps
 * the default collaboration mode and routes approvals through Codex's native
 * automatic approval review ("Approve for me").
 */
export const CODEX_MODES: readonly AgentMode[] = [
  { id: 'default' },
  { id: 'plan' },
  { id: 'auto' },
];

export type CodexModeKind = 'default' | 'plan';
export type CodexModeId = 'default' | 'plan' | 'auto';
export type CodexApprovalsReviewer = 'user' | 'auto_review';

/**
 * Map a generic mode id to a Codex collaboration mode.
 * - undefined/empty/'default': default collaboration mode
 * - 'plan': plan collaboration mode
 * - 'auto': default collaboration mode with automatic approval review
 * - other: unknown mode, fail closed
 */
export function codexModeKind(mode: string | undefined): CodexModeKind | null {
  if (mode === undefined || mode.length === 0 || mode === 'default' || mode === 'auto') {
    return 'default';
  }
  if (mode === 'plan') return 'plan';
  return null;
}

/** Normalize a validated mode id for display. */
export function codexModeId(mode: string | undefined): CodexModeId {
  if (mode === 'plan' || mode === 'auto') return mode;
  return 'default';
}

/**
 * Map a mode id to the app-server approval reviewer.
 * - 'auto': Codex-native automatic approval review (Guardian)
 * - undefined/empty/'default'/'plan': route approvals to the user
 */
export function codexApprovalsReviewer(mode: string | undefined): CodexApprovalsReviewer {
  return mode === 'auto' ? 'auto_review' : 'user';
}

export interface CodexCollaborationMode {
  mode: CodexModeKind;
  settings: {
    model: string;
    reasoning_effort: EffortLevel;
    developer_instructions: null;
  };
}

/**
 * Build the `turn/start.collaborationMode` payload. `developer_instructions: null`
 * makes app-server inject the built-in instructions for the selected mode.
 */
export function codexCollaborationMode(
  mode: CodexModeKind,
  model: string,
  effort: EffortLevel,
): CodexCollaborationMode {
  return {
    mode,
    settings: {
      model,
      reasoning_effort: effort,
      developer_instructions: null,
    },
  };
}
