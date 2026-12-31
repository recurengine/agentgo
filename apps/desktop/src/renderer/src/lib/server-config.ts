import { DEFAULT_SERVER_URL } from '@agentgo/core/server-url';

export interface ServerStartupPlan {
  /** Effective address for this start. */
  effectiveUrl: string;
  /** Whether the Daemon runtime must be updated. */
  push: boolean;
}

export interface ServerStartupInput {
  /** Normalized Daemon user preference, or null when none is stored. */
  daemonPreference: string | null;
  /** Normalized Daemon runtime address, or null when unknown. */
  daemonRuntime: string | null;
  /** Normalized dev-only Vite override. */
  devOverride: string | null;
  /** Normalized build-injected default address, or null when not injected. */
  buildDefaultUrl: string | null;
}

/**
 * Decide the effective server address at startup.
 *
 * Precedence: Daemon preference > dev override > build default > Daemon
 * runtime > development default. The desktop never persists the address, so
 * only the Daemon preference is a user choice.
 */
export function resolveServerStartup(input: ServerStartupInput): ServerStartupPlan {
  const effectiveUrl =
    input.daemonPreference ??
    input.devOverride ??
    input.buildDefaultUrl ??
    input.daemonRuntime ??
    DEFAULT_SERVER_URL;
  return {
    effectiveUrl,
    push: input.daemonRuntime !== effectiveUrl,
  };
}
