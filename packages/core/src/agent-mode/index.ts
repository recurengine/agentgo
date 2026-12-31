/**
 * Cross-agent execution mode helpers shared by desktop and mobile.
 *
 * Adapters declare only the ids they can actually apply; UI labels live in
 * `@agentgo/i18n` and fall back to the raw id for future values.
 */

export interface AgentModeInfo {
  id: string;
}

/** First declared mode is the agent default; empty when the agent has no modes. */
export function defaultAgentMode(modes: readonly AgentModeInfo[] | undefined): string {
  return modes?.[0]?.id ?? '';
}

/** Clamp a desired mode to one the agent declares, falling back to its default. */
export function supportedAgentMode(
  desired: string | null | undefined,
  modes: readonly AgentModeInfo[] | undefined,
): string {
  if (desired !== null && desired !== undefined && desired.length > 0) {
    if (modes?.some((mode) => mode.id === desired) === true) return desired;
  }
  return defaultAgentMode(modes);
}

/**
 * Next mode in declared order, wrapping at the end.
 * Unknown/empty current selects the agent default; no modes returns ''.
 */
export function nextAgentMode(
  current: string | null | undefined,
  modes: readonly AgentModeInfo[] | undefined,
): string {
  if (modes === undefined || modes.length === 0) return '';
  const index = modes.findIndex((mode) => mode.id === current);
  if (index < 0) return defaultAgentMode(modes);
  return modes[(index + 1) % modes.length]?.id ?? '';
}
