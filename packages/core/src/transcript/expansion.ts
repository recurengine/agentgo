/** Secondary toggles that must survive list virtualization. */
export type ExpansionFlag = 'diff' | 'todo';

export interface TranscriptExpansion {
  isExpanded(id: string): boolean;
  toggleItem(id: string): void;
  getFlag(id: string, flag: ExpansionFlag): boolean;
  setFlag(id: string, flag: ExpansionFlag, value: boolean): void;
  subscribe(id: string, flag: ExpansionFlag | null, listener: () => void): () => void;
}

interface ItemState {
  expanded: boolean;
  flags: Partial<Record<ExpansionFlag, boolean>>;
}

function listenerKey(id: string, flag: ExpansionFlag | null): string {
  return flag === null ? id : `${id}\u0000${flag}`;
}

/**
 * Session-scoped expansion state kept outside React so a toggle only
 * re-renders the subscribers of that block, never the whole transcript.
 */
export class ExpansionStore implements TranscriptExpansion {
  private readonly items = new Map<string, ItemState>();
  private readonly listeners = new Map<string, Set<() => void>>();

  isExpanded(id: string): boolean {
    return this.items.get(id)?.expanded === true;
  }

  toggleItem(id: string): void {
    const current = this.items.get(id);
    this.items.set(id, {
      expanded: current?.expanded !== true,
      flags: current?.flags ?? {},
    });
    this.notify(id, null);
  }

  getFlag(id: string, flag: ExpansionFlag): boolean {
    return this.items.get(id)?.flags[flag] === true;
  }

  setFlag(id: string, flag: ExpansionFlag, value: boolean): void {
    const current = this.items.get(id);
    this.items.set(id, {
      expanded: current?.expanded === true,
      flags: { ...current?.flags, [flag]: value },
    });
    this.notify(id, flag);
  }

  subscribe(id: string, flag: ExpansionFlag | null, listener: () => void): () => void {
    const key = listenerKey(id, flag);
    const set = this.listeners.get(key) ?? new Set<() => void>();
    set.add(listener);
    this.listeners.set(key, set);
    return () => {
      const current = this.listeners.get(key);
      if (current === undefined) return;
      current.delete(listener);
      if (current.size === 0) this.listeners.delete(key);
    };
  }

  private notify(id: string, flag: ExpansionFlag | null): void {
    const set = this.listeners.get(listenerKey(id, flag));
    if (set === undefined) return;
    for (const listener of [...set]) listener();
  }
}
