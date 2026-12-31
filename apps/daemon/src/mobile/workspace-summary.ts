import { resolve } from 'node:path';
import { createInflightCache } from '@agentgo/core/async';
import type { SessionManager } from '../sessions/index.js';
import { probeChanges } from '../sessions/inspect.js';

const DEBOUNCE_MS = 500;
const MAX_WAIT_MS = 2_000;
const SNAPSHOT_TTL_MS = 200;

export interface WorkspaceSummary {
  changesCount: number;
  revision: string;
  error: string;
}

interface SessionWatch {
  workspace: string;
  subscribers: Set<string>;
  stop: () => void;
}

interface WorkspaceTimer {
  timer: ReturnType<typeof setTimeout>;
  firstAt: number;
}

export type WorkspaceSummarySender = (
  connId: string,
  sessionId: string,
  summary: WorkspaceSummary,
) => void;

/**
 * Pushes a lightweight changes summary to phones that are currently subscribed
 * to a session's live events. Probes are debounced per workspace, shared by
 * every session that points at the same workspace, and only emitted when the
 * revision changed for that connection.
 */
export class WorkspaceSummaryService {
  private readonly watches = new Map<string, SessionWatch>();
  private readonly timers = new Map<string, WorkspaceTimer>();
  private readonly snapshots = new Map<string, { value: WorkspaceSummary; at: number }>();
  private readonly lastPushed = new Map<string, string>();
  private readonly inflight = createInflightCache<string, WorkspaceSummary>();
  private disposed = false;

  constructor(
    private readonly manager: SessionManager,
    private readonly send: WorkspaceSummarySender,
  ) {}

  addSubscriber(connId: string, sessionId: string): void {
    if (this.disposed) return;
    let watch = this.watches.get(sessionId);
    if (watch === undefined) {
      let workspace: string;
      try {
        workspace = this.manager.workspacePathFor(sessionId);
      } catch {
        return;
      }
      const stop = this.manager.observeDurable(sessionId, () => {
        this.schedule(workspace);
      });
      watch = { workspace, subscribers: new Set(), stop };
      this.watches.set(sessionId, watch);
    }
    watch.subscribers.add(connId);
    void this.push(connId, sessionId, true);
  }

  removeSubscriber(connId: string, sessionId: string): void {
    const watch = this.watches.get(sessionId);
    if (watch === undefined) return;
    watch.subscribers.delete(connId);
    this.lastPushed.delete(this.subscriberKey(connId, sessionId));
    if (watch.subscribers.size > 0) return;
    watch.stop();
    this.watches.delete(sessionId);
    this.cleanupWorkspace(watch.workspace);
  }

  reset(): void {
    for (const timer of this.timers.values()) clearTimeout(timer.timer);
    this.timers.clear();
    for (const watch of this.watches.values()) watch.stop();
    this.watches.clear();
    this.lastPushed.clear();
    this.snapshots.clear();
    this.inflight.clear();
  }

  dispose(): void {
    this.disposed = true;
    this.reset();
  }

  private schedule(workspace: string): void {
    if (this.disposed) return;
    const now = Date.now();
    const existing = this.timers.get(workspace);
    if (existing !== undefined) {
      clearTimeout(existing.timer);
      const remaining = existing.firstAt + MAX_WAIT_MS - now;
      const delay = Math.max(0, Math.min(DEBOUNCE_MS, remaining));
      existing.timer = setTimeout(() => this.fire(workspace), delay);
      return;
    }
    const timer = setTimeout(() => this.fire(workspace), DEBOUNCE_MS);
    this.timers.set(workspace, { timer, firstAt: now });
  }

  private fire(workspace: string): void {
    this.timers.delete(workspace);
    void this.refresh(workspace);
  }

  private async refresh(workspace: string): Promise<void> {
    if (this.disposed) return;
    const watches = [...this.watches].filter(([, watch]) => watch.workspace === workspace);
    if (watches.length === 0) return;
    let summary: WorkspaceSummary;
    try {
      summary = await this.summaryFor(workspace, true);
    } catch {
      return;
    }
    if (this.disposed) return;
    for (const [sessionId] of watches) {
      const current = this.watches.get(sessionId);
      if (current === undefined) continue;
      for (const connId of current.subscribers) {
        this.emit(connId, sessionId, summary, false);
      }
    }
  }

  private async push(connId: string, sessionId: string, force: boolean): Promise<void> {
    const watch = this.watches.get(sessionId);
    if (watch === undefined) return;
    let summary: WorkspaceSummary;
    try {
      summary = await this.summaryFor(watch.workspace, true);
    } catch {
      return;
    }
    if (this.disposed) return;
    const current = this.watches.get(sessionId);
    if (current === undefined || !current.subscribers.has(connId)) return;
    this.emit(connId, sessionId, summary, force);
  }

  private emit(
    connId: string,
    sessionId: string,
    summary: WorkspaceSummary,
    force: boolean,
  ): void {
    const key = this.subscriberKey(connId, sessionId);
    if (!force && this.lastPushed.get(key) === summary.revision) return;
    this.lastPushed.set(key, summary.revision);
    this.send(connId, sessionId, summary);
  }

  private summaryFor(workspace: string, force = false): Promise<WorkspaceSummary> {
    const key = resolve(workspace);
    if (!force) {
      const cached = this.snapshots.get(key);
      if (cached !== undefined && Date.now() - cached.at < SNAPSHOT_TTL_MS) {
        return Promise.resolve(cached.value);
      }
    }
    return this.inflight.run(
      key,
      async () => {
        const probe = await probeChanges(workspace);
        const value: WorkspaceSummary = {
          changesCount: probe.count,
          revision: probe.revision,
          error: probe.error,
        };
        this.snapshots.set(key, { value, at: Date.now() });
        return value;
      },
      force ? { replace: true } : {},
    );
  }

  private cleanupWorkspace(workspace: string): void {
    for (const watch of this.watches.values()) {
      if (watch.workspace === workspace) return;
    }
    const timer = this.timers.get(workspace);
    if (timer !== undefined) clearTimeout(timer.timer);
    this.timers.delete(workspace);
    this.snapshots.delete(resolve(workspace));
  }

  private subscriberKey(connId: string, sessionId: string): string {
    return `${connId}:${sessionId}`;
  }
}
