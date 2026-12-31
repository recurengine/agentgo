import type { EventEnvelope, LiveEventEnvelope } from '@agentgo/core/events';

type DurableListener = (event: EventEnvelope) => void;
type LiveListener = (event: LiveEventEnvelope) => void;
type CatalogListener = () => void;

export class EventBus {
  private readonly durable = new Map<string, Set<DurableListener>>();
  private readonly live = new Map<string, Set<LiveListener>>();
  private readonly catalog = new Set<CatalogListener>();

  subscribeDurable(sessionId: string, listener: DurableListener): () => void {
    return add(this.durable, sessionId, listener);
  }

  subscribeLive(sessionId: string, listener: LiveListener): () => void {
    return add(this.live, sessionId, listener);
  }

  subscribeCatalog(listener: CatalogListener): () => void {
    this.catalog.add(listener);
    return () => {
      this.catalog.delete(listener);
    };
  }

  publishDurable(event: EventEnvelope): void {
    publish(this.durable, event.sessionId, event);
  }

  publishLive(event: LiveEventEnvelope): void {
    publish(this.live, event.sessionId, event);
  }

  publishCatalog(): void {
    for (const listener of [...this.catalog]) listener();
  }
}

function add<T>(
  listeners: Map<string, Set<(event: T) => void>>,
  sessionId: string,
  listener: (event: T) => void,
): () => void {
  const set = listeners.get(sessionId) ?? new Set<(event: T) => void>();
  set.add(listener);
  listeners.set(sessionId, set);
  return () => {
    set.delete(listener);
    if (set.size === 0) listeners.delete(sessionId);
  };
}

function publish<T>(
  listeners: Map<string, Set<(event: T) => void>>,
  sessionId: string,
  event: T,
): void {
  const set = listeners.get(sessionId);
  if (set === undefined) return;
  for (const listener of set) listener(event);
}
