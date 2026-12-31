import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import {
  ExpansionStore,
  type ExpansionFlag,
  type TranscriptExpansion,
} from '@agentgo/core/transcript';

export type { ExpansionFlag, TranscriptExpansion } from '@agentgo/core/transcript';

export const TranscriptExpansionContext = createContext<TranscriptExpansion | null>(null);

interface ExpansionState {
  key: string | null;
  store: ExpansionStore;
}

/** Session-scoped per-item expansion; resets when the session key changes. */
export function useTranscriptExpansionState(sessionKey: string | null): TranscriptExpansion {
  const [state, setState] = useState<ExpansionState>(() => ({
    key: sessionKey,
    store: new ExpansionStore(),
  }));
  if (state.key !== sessionKey) {
    setState({ key: sessionKey, store: new ExpansionStore() });
  }
  return state.store;
}

export function TranscriptExpansionProvider({
  value,
  children,
}: {
  value: TranscriptExpansion;
  children: ReactNode;
}) {
  return (
    <TranscriptExpansionContext.Provider value={value}>
      {children}
    </TranscriptExpansionContext.Provider>
  );
}

/** Store used when a block is rendered without the transcript provider (tests). */
function useFallbackStore(): ExpansionStore {
  const ref = useRef<ExpansionStore | null>(null);
  if (ref.current === null) ref.current = new ExpansionStore();
  return ref.current;
}

/** Per-block expansion with a local fallback for standalone component tests. */
export function useItemExpansion(id: string): { expanded: boolean; toggle: () => void } {
  const context = useContext(TranscriptExpansionContext);
  const fallback = useFallbackStore();
  const store = context ?? fallback;
  const subscribe = useCallback(
    (listener: () => void) => store.subscribe(id, null, listener),
    [store, id],
  );
  const getSnapshot = useCallback(() => store.isExpanded(id), [store, id]);
  const expanded = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const toggle = useCallback(() => store.toggleItem(id), [store, id]);
  return useMemo(() => ({ expanded, toggle }), [expanded, toggle]);
}

/** Per-block secondary toggle (oversized diff, full todo list). */
export function useItemFlag(
  id: string,
  flag: ExpansionFlag,
): { value: boolean; setValue: (value: boolean) => void } {
  const context = useContext(TranscriptExpansionContext);
  const fallback = useFallbackStore();
  const store = context ?? fallback;
  const subscribe = useCallback(
    (listener: () => void) => store.subscribe(id, flag, listener),
    [store, id, flag],
  );
  const getSnapshot = useCallback(() => store.getFlag(id, flag), [store, id]);
  const value = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const setValue = useCallback(
    (next: boolean) => store.setFlag(id, flag, next),
    [store, id, flag],
  );
  return useMemo(() => ({ value, setValue }), [value, setValue]);
}
