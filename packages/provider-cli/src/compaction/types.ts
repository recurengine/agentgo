/** One compaction record observed in a CLI's own session storage. */
export interface CompactionObservation {
  /** Summary the CLI wrote for this compaction, when readable. */
  summary?: string;
}

/**
 * Observes a CLI's persisted session storage for compaction records produced
 * during one turn. Polls are synchronous, side-effect free and never throw.
 */
export interface CompactionMonitor {
  /** Compactions appended since the previous poll, in record order. */
  poll(): CompactionObservation[];
  dispose(): void;
}

export interface CompactionContext {
  agentId: string;
  sessionId: string;
  workspacePath: string;
  route: 'native' | 'gateway';
  /** Environment the CLI was spawned with (gateway env already applied). */
  env: NodeJS.ProcessEnv;
  /** Per-session gateway config directory when the route is gateway. */
  configDir?: string;
}
