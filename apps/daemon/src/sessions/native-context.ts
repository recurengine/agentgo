import type { EventEnvelope } from '@agentgo/core/events';
import {
  buildCompactedTranscript,
  type TranscriptRow,
} from '@agentgo/core/transcript';
import {
  buildContextBundle,
  contextBundleHasContent,
  renderContextText,
  type ContextBundle,
} from '@agentgo/core/context';
import type {
  AgentDescriptor,
  AgentEvent,
  NativeContextCapabilities,
  NativeContextRef,
  NativeContextResumeInput,
  NativeContextResumeResult,
  NativeContextStatus,
} from '@agentgo/provider';
import type { SessionRecord } from '../store/index.js';
import type {
  EventRepository,
  NativeContextRepository,
  NativeTransferRepository,
  NativeContextRecord,
} from '../store/index.js';

export interface NativeWorker {
  descriptor: AgentDescriptor;
  nativeContextCapabilities?(): NativeContextCapabilities | undefined;
  nativeContextStatus?(): NativeContextStatus | undefined;
  resumeNativeContext?(
    input: NativeContextResumeInput,
  ): Promise<NativeContextResumeResult>;
}

/** How an adapter can receive prior context for a turn. */
export type NativeContextDelivery = 'out-of-band' | 'prompt' | 'text';

/** Classify delivery from the adapter's declared seed strategy. */
export function contextDeliveryFor(
  capabilities: NativeContextCapabilities | undefined,
): NativeContextDelivery {
  if (capabilities === undefined || !capabilities.supported) return 'text';
  if (capabilities.seed === 'native-jsonl' || capabilities.seed === 'native-inject') {
    return 'out-of-band';
  }
  if (capabilities.seed === 'acp-prompt') return 'prompt';
  return 'text';
}

export interface NativeCommandIntent {
  /** Command name without the leading slash. */
  name: string;
  /** True when the input is exactly `/name` with no arguments. */
  lone: boolean;
}

export interface NativeTurnPlan {
  mode: 'native' | 'seed' | 'delta' | 'new' | 'fallback' | 'deferred' | 'reset';
  delivery: NativeContextDelivery;
  ref?: NativeContextRef;
  context?: ContextBundle;
  transferId?: string;
  fallbackText?: string;
  /** Present iff mode === 'deferred': the durable range still to be delivered. */
  deferred?: { fromSeq: number; throughSeq: number };
}

export interface NativeContextCoordinatorOptions {
  events: EventRepository;
  nativeContexts: NativeContextRepository;
  transfers: NativeTransferRepository;
  now: () => number;
  emitDurable: (sessionId: string, type: string, payload: unknown, turnId?: string) => void;
}

function rowsOf(events: readonly EventEnvelope[]): TranscriptRow[] {
  return events.map((event) => ({
    seq: event.seq,
    type: event.type,
    payload: event.payload,
    ...(event.rowKind === undefined ? {} : { rowKind: event.rowKind }),
    ...(event.turnId === undefined ? {} : { turnId: event.turnId }),
    ...(event.createdAt === undefined ? {} : { createdAt: event.createdAt }),
    ...(event.uuid === undefined ? {} : { uuid: event.uuid }),
    ...(event.parentUuid === undefined ? {} : { parentUuid: event.parentUuid }),
    ...(event.subpath === undefined ? {} : { subpath: event.subpath }),
    ...(event.isSidechain === undefined ? {} : { isSidechain: event.isSidechain }),
    ...(event.timestamp === undefined ? {} : { timestamp: event.timestamp }),
    ...(event.provider === undefined ? {} : { provider: event.provider }),
  }));
}

/**
 * Owns the per-(session, agent, route) native-session ledger and
 * decides whether a turn continues a native session, seeds one, or falls back
 * to durable text.
 */
export class NativeContextCoordinator {
  private readonly routes = new Map<string, 'native' | 'gateway'>();

  constructor(private readonly options: NativeContextCoordinatorOptions) {}

  rememberRoute(sessionId: string, route: 'native' | 'gateway'): void {
    this.routes.set(sessionId, route);
  }

  forget(sessionId: string): void {
    this.routes.delete(sessionId);
  }

  routeFor(sessionId: string): 'native' | 'gateway' {
    return this.routes.get(sessionId) ?? 'native';
  }

  capabilities(worker: NativeWorker): NativeContextCapabilities | undefined {
    return worker.nativeContextCapabilities?.() ?? worker.descriptor.nativeContext;
  }

  deliveryFor(worker: NativeWorker): NativeContextDelivery {
    return contextDeliveryFor(this.capabilities(worker));
  }

  isResetCommand(worker: NativeWorker, name: string): boolean {
    const capabilities = this.capabilities(worker);
    if (capabilities === undefined || !capabilities.supported) return false;
    const needle = name.replace(/^\/+/, '').trim().toLowerCase();
    if (needle.length === 0) return false;
    return (capabilities.resetCommands ?? []).some(
      (command) => command.replace(/^\/+/, '').trim().toLowerCase() === needle,
    );
  }

  prepare(input: {
    session: SessionRecord;
    worker: NativeWorker;
    route: 'native' | 'gateway';
    head: number;
    command?: NativeCommandIntent;
  }): NativeTurnPlan | undefined {
    const capabilities = this.capabilities(input.worker);
    if (capabilities === undefined || !capabilities.supported) return undefined;
    const { session, worker, route, head } = input;
    const delivery = contextDeliveryFor(capabilities);
    const descriptor = worker.descriptor;
    const key = this.keyFor(session, route);
    let ledger = this.options.nativeContexts.get(key);
    if (ledger === null) {
      ledger = this.createLedger(session, route);
    }
    const status = worker.nativeContextStatus?.();
    if (status?.state === 'unavailable' && ledger.state === 'ready') {
      this.options.nativeContexts.markState(key, 'stale', this.options.now(), status.reason);
      ledger = this.options.nativeContexts.get(key) ?? ledger;
    }

    if (input.command?.lone === true && this.isResetCommand(worker, input.command.name)) {
      const resumable =
        ledger.nativeSessionId !== undefined &&
        ledger.state !== 'stale' &&
        ledger.state !== 'failed';
      return {
        mode: 'reset',
        delivery,
        ...(resumable ? { ref: this.toRef(ledger) } : {}),
      };
    }

    if (
      ledger.nativeSessionId !== undefined &&
      ledger.state === 'ready' &&
      ledger.coveredThroughSeq >= head
    ) {
      return { mode: 'native', delivery, ref: this.toRef(ledger) };
    }

    if (ledger.nativeSessionId !== undefined && ledger.state !== 'stale' && ledger.state !== 'failed') {
      const delta = this.bundleForRange(
        session,
        ledger.coveredThroughSeq,
        head,
        'delta',
        descriptor.provider,
        ledger.nativeSessionId,
      );
      if (delta !== undefined && contextBundleHasContent(delta)) {
        if (input.command !== undefined && delivery !== 'out-of-band') {
          return {
            mode: 'deferred',
            delivery,
            ref: this.toRef(ledger),
            deferred: { fromSeq: ledger.coveredThroughSeq, throughSeq: head },
          };
        }
        return this.planSeedOrFallback(
          session,
          route,
          capabilities,
          'delta',
          delta,
          delivery,
          this.toRef(ledger),
        );
      }
      if (ledger.coveredThroughSeq < head) {
        this.options.nativeContexts.markCovered(
          key,
          head,
          ledger.state,
          this.options.now(),
        );
      }
      return { mode: 'native', delivery, ref: this.toRef(ledger) };
    }

    // No resumable native session (for example a freshly imported session):
    // the full seed is delivered to a brand-new native session, so the plan
    // must not carry a resume ref -- adapters create a new session and seed the
    // history without touching the CLI session the history came from.
    const full = this.bundleForRange(session, 0, head, 'seed', descriptor.provider);
    if (full === undefined || !contextBundleHasContent(full)) {
      return { mode: 'new', delivery };
    }
    if (input.command !== undefined && delivery !== 'out-of-band') {
      return { mode: 'deferred', delivery, deferred: { fromSeq: 0, throughSeq: head } };
    }
    return this.planSeedOrFallback(session, route, capabilities, 'seed', full, delivery);
  }

  invalidateResume(
    session: SessionRecord,
    route: 'native' | 'gateway',
    reason: string,
  ): void {
    const key = this.keyFor(session, route);
    const ledger = this.options.nativeContexts.get(key);
    if (ledger === null) return;
    const now = this.options.now();
    this.options.nativeContexts.markState(key, 'stale', now, reason);
    this.emitNativeChanged(key, 'stale', ledger.coveredThroughSeq);
  }

  onNativeEvent(
    session: SessionRecord,
    event: Extract<AgentEvent, { type: 'native_context' }>,
    options?: { transferId?: string },
  ): void {
    const now = this.options.now();
    const key = {
      sessionId: session.id,
      agentId: event.ref.agentId,
      route: event.ref.route,
    };
    const existing = this.options.nativeContexts.get(key);
    const base: NativeContextRecord =
      existing ?? this.createLedger({ ...session, agentId: event.ref.agentId }, event.ref.route);
    if (event.action === 'invalidated') {
      this.options.nativeContexts.markState(key, 'stale', now, event.reason);
      this.emitNativeChanged(key, 'stale', base.coveredThroughSeq);
      return;
    }
    // A new native session has never seen the old coverage; replay it on the
    // next ordinary turn instead of resuming from a stale watermark.
    const rebound =
      existing?.nativeSessionId !== undefined &&
      existing.nativeSessionId !== event.ref.nativeSessionId;
    const coveredThroughSeq = rebound ? 0 : base.coveredThroughSeq;
    const state = event.action === 'resumed' ? 'ready' : 'seeding';
    this.options.nativeContexts.upsert({
      ...base,
      kind: event.ref.kind,
      nativeSessionId: event.ref.nativeSessionId,
      agentVersion: event.ref.agentVersion ?? base.agentVersion,
      storageRoot: event.ref.storageRoot ?? base.storageRoot,
      workspacePath: event.ref.workspacePath,
      state,
      coveredThroughSeq,
      updatedAt: now,
    });
    if (options?.transferId !== undefined) {
      const transfer = this.options.transfers.get(options.transferId);
      if (
        transfer !== null &&
        (transfer.status === 'pending' || transfer.status === 'transferring')
      ) {
        this.options.transfers.markStatus(options.transferId, 'injected', {
          completedAt: now,
        });
      }
    }
    this.emitNativeChanged(key, state, coveredThroughSeq);
  }

  onTurnFinalized(
    session: SessionRecord,
    status: 'completed' | 'failed' | 'canceled',
    options: {
      error?: string;
      plan?: NativeTurnPlan;
      /** True for Daemon-level text deferral where no native plan exists. */
      deferred?: boolean;
      /** The adapter bound a different native session than the plan expected. */
      rebound?: boolean;
    } = {},
  ): void {
    const now = this.options.now();
    const route = this.routeFor(session.id);
    const key = this.keyFor(session, route);
    const ledger = this.options.nativeContexts.get(key);
    const error = options.error;
    const transferId = options.plan?.transferId;
    const transfer =
      transferId === undefined ? null : this.options.transfers.get(transferId);
    const deferred = options.deferred === true || options.plan?.mode === 'deferred';
    const reset = options.plan?.mode === 'reset';
    if (ledger === null || ledger.nativeSessionId === undefined) {
      if (transfer !== null) {
        this.options.transfers.markStatus(transfer.id, status === 'completed' ? 'committed' : 'failed', {
          ...(status === 'completed' ? {} : { error: { code: status, message: error ?? status } }),
          completedAt: now,
        });
      }
      return;
    }
    if (deferred) {
      if (status === 'completed') {
        // Keep the watermark behind so the next ordinary turn seeds the
        // deferred command turn and everything before it.
        this.options.nativeContexts.markCovered(key, ledger.coveredThroughSeq, 'ready', now);
        if (transfer !== null) {
          this.options.transfers.markStatus(transfer.id, 'committed', { completedAt: now });
        }
        this.emitNativeChanged(key, 'ready', ledger.coveredThroughSeq);
        return;
      }
      if (status === 'canceled') {
        this.options.nativeContexts.markState(key, 'ready', now);
        if (transfer !== null) {
          this.options.transfers.markStatus(transfer.id, 'committed', { completedAt: now });
        }
        this.emitNativeChanged(key, 'ready', ledger.coveredThroughSeq);
        return;
      }
      this.options.nativeContexts.markState(key, 'stale', now, error);
      if (transfer !== null) {
        this.options.transfers.markStatus(transfer.id, 'failed', {
          error: { code: 'turn_failed', message: error ?? 'turn failed' },
          completedAt: now,
        });
      }
      this.emitNativeChanged(key, 'stale', ledger.coveredThroughSeq);
      return;
    }
    if (reset) {
      if (status === 'completed') {
        const head = this.options.events.lastSeq(session.id);
        this.options.nativeContexts.markCovered(key, head, 'ready', now);
        this.emitNativeChanged(key, 'ready', head);
        return;
      }
      // A reset that did not complete must not drop history.
      this.options.nativeContexts.markState(
        key,
        'stale',
        now,
        status === 'canceled' ? 'reset_canceled' : error,
      );
      this.emitNativeChanged(key, 'stale', ledger.coveredThroughSeq);
      return;
    }
    if (status === 'completed') {
      const head = this.options.events.lastSeq(session.id);
      const covered = options.rebound === true ? ledger.coveredThroughSeq : head;
      this.options.nativeContexts.markCovered(key, covered, 'ready', now);
      if (transfer !== null) {
        this.options.transfers.markStatus(transfer.id, 'committed', { completedAt: now });
      }
      this.emitNativeChanged(key, 'ready', covered);
      return;
    }
    if (status === 'canceled') {
      const head = this.options.events.lastSeq(session.id);
      const covered = options.rebound === true ? ledger.coveredThroughSeq : head;
      this.options.nativeContexts.markCovered(key, covered, 'dirty', now);
      if (transfer !== null) {
        this.options.transfers.markStatus(transfer.id, 'committed', { completedAt: now });
      }
      this.emitNativeChanged(key, 'dirty', covered);
      return;
    }
    this.options.nativeContexts.markState(key, 'stale', now, error);
    if (transfer !== null) {
      this.options.transfers.markStatus(transfer.id, 'failed', {
        error: { code: 'turn_failed', message: error ?? 'turn failed' },
        completedAt: now,
      });
    }
    this.emitNativeChanged(key, 'stale', ledger.coveredThroughSeq);
  }

  private planSeedOrFallback(
    session: SessionRecord,
    route: 'native' | 'gateway',
    capabilities: NativeContextCapabilities,
    kind: 'seed' | 'delta',
    context: ContextBundle,
    delivery: NativeContextDelivery,
    ref?: NativeContextRef,
  ): NativeTurnPlan {
    if (capabilities.seed === 'none') {
      const transferId = this.recordTransfer(session, route, 'fallback', kind, context);
      return {
        mode: 'fallback',
        delivery,
        context,
        transferId,
        fallbackText: renderContextText(context),
      };
    }
    const transferId = this.recordTransfer(
      session,
      route,
      kind === 'seed' ? 'full' : 'delta',
      kind,
      context,
    );
    return {
      mode: kind,
      delivery,
      ...(ref === undefined ? {} : { ref }),
      context,
      transferId,
    };
  }

  private recordTransfer(
    session: SessionRecord,
    route: 'native' | 'gateway',
    mode: 'full' | 'delta' | 'fallback',
    strategy: string,
    context: ContextBundle,
  ): string {
    const transferId = this.options.transfers.create({
      sessionId: session.id,
      agentId: session.agentId,
      route,
      sourceAgentId: context.sourceAgentId ?? '',
      mode,
      strategy,
      fromSeq: context.fromSeq,
      toSeq: context.throughSeq,
      status: 'pending',
      marker: '',
      seedUuids: [],
      createdAt: this.options.now(),
      completedAt: null,
    });
    this.options.transfers.updateMarker(transferId, `agentgo-context-transfer:${transferId}`);
    return transferId;
  }

  private bundleForRange(
    session: SessionRecord,
    fromSeq: number,
    throughSeq: number,
    mode: 'seed' | 'delta',
    targetProvider: string,
    ownNativeSessionId?: string,
  ): ContextBundle | undefined {
    if (throughSeq <= fromSeq) return undefined;
    const events = this.options.events.readAfter(session.id, fromSeq);
    const filtered = events.filter(
      (event) =>
        event.rowKind !== 'line' ||
        ownNativeSessionId === undefined ||
        event.nativeSessionId !== ownNativeSessionId,
    );
    const view = buildCompactedTranscript(rowsOf(filtered));
    return buildContextBundle(view.items, {
      fromSeq,
      throughSeq,
      mode,
      targetProvider,
      ...(view.compacted
        ? {
            compaction: {
              compacted: true,
              ...(view.summary === undefined ? {} : { summary: view.summary }),
            },
          }
        : {}),
    });
  }

  private createLedger(session: SessionRecord, route: 'native' | 'gateway'): NativeContextRecord {
    const now = this.options.now();
    const key = this.keyFor(session, route);
    const existing = this.options.nativeContexts.get(key);
    if (existing !== null) return existing;
    const record: NativeContextRecord = {
      ...key,
      kind: '',
      agentVersion: '',
      storageRoot: '',
      workspacePath: session.projectPath ?? '',
      state: 'empty',
      coveredThroughSeq: 0,
      createdAt: now,
      updatedAt: now,
    };
    this.options.nativeContexts.upsert(record);
    return record;
  }

  private keyFor(session: SessionRecord, route: 'native' | 'gateway') {
    return {
      sessionId: session.id,
      agentId: session.agentId,
      route,
    };
  }

  private toRef(ledger: NativeContextRecord): NativeContextRef {
    if (ledger.nativeSessionId === undefined) {
      throw new Error(`native context is missing a session id: ${ledger.sessionId}`);
    }
    if (ledger.kind === '') {
      throw new Error(`native context is missing a kind: ${ledger.sessionId}`);
    }
    return {
      logicalSessionId: ledger.sessionId,
      agentId: ledger.agentId,
      route: ledger.route,
      nativeSessionId: ledger.nativeSessionId,
      kind: ledger.kind,
      workspacePath: ledger.workspacePath,
      ...(ledger.storageRoot === '' ? {} : { storageRoot: ledger.storageRoot }),
      ...(ledger.agentVersion === '' ? {} : { agentVersion: ledger.agentVersion }),
      coveredThroughSeq: ledger.coveredThroughSeq,
    };
  }

  private emitNativeChanged(
    key: { sessionId: string; agentId: string; route: string },
    state: string,
    coveredThroughSeq: number,
  ): void {
    this.options.emitDurable(key.sessionId, 'session.native.changed', {
      agentId: key.agentId,
      route: key.route,
      state,
      coveredThroughSeq,
    });
  }
}
