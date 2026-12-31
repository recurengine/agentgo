import { useCallback } from 'react';
import type { MobileChangesResult, MobileLiveEvent } from '@agentgo/core/mobile';
import { CHANGES_REFRESH_MS } from './workspace-types.js';
import type { WorkspaceStore } from './use-workspace-store.js';

export function useWorkspaceChanges(store: WorkspaceStore) {
  const {
    relayRef,
    connectionRef,
    generationRef,
    sessionRef,
    tabRef,
    filesCopy,
    setSummary,
    setChangesLoading,
    setChangesError,
    setChangesTruncated,
    writeChanges,
    clearDiffStates,
    changesLoadedRef,
    changesRevisionRef,
    changesInFlightRef,
    changesDirtyRef,
    expandedChangesRef,
    setExpandedChanges,
    diffStatesRef,
    fetchChangesRef,
    fetchDiffRef,
    refreshTimerRef,
    diffRetryRef,
  } = store;

  const fetchChanges = useCallback(async (): Promise<void> => {
    const relay = relayRef.current;
    if (relay === null || connectionRef.current !== 'online') return;
    if (changesInFlightRef.current) {
      changesDirtyRef.current = true;
      return;
    }
    changesInFlightRef.current = true;
    const generation = generationRef.current;
    setChangesLoading(true);
    try {
      const known =
        changesLoadedRef.current && changesRevisionRef.current.length > 0
          ? changesRevisionRef.current
          : undefined;
      const result = (await relay.request('get_changes', {
        sessionId: sessionRef.current,
        ...(known === undefined ? {} : { knownRevision: known }),
      })) as MobileChangesResult;
      if (generation !== generationRef.current) return;
      const revision = typeof result.revision === 'string' ? result.revision : '';
      const error = typeof result.error === 'string' ? result.error : '';
      if (error.length > 0) {
        setChangesError(error);
        return;
      }
      let revisionChanged = false;
      if (result.unchanged !== true) {
        revisionChanged =
          revision.length > 0 &&
          changesRevisionRef.current.length > 0 &&
          revision !== changesRevisionRef.current;
        writeChanges(result.changes ?? []);
        changesLoadedRef.current = true;
        changesRevisionRef.current = revision;
        setChangesTruncated(result.truncated === true);
      } else if (revision.length > 0) {
        changesRevisionRef.current = revision;
        if (!changesLoadedRef.current) changesDirtyRef.current = true;
      }
      setChangesError(null);
      if (revisionChanged) {
        clearDiffStates();
        for (const path of expandedChangesRef.current) void fetchDiffRef.current(path);
      }
    } catch (error) {
      if (generation === generationRef.current) {
        setChangesError(error instanceof Error ? error.message : filesCopy.loadWorkspaceFailed);
      }
    } finally {
      if (generation === generationRef.current) {
        changesInFlightRef.current = false;
        setChangesLoading(false);
        if (changesDirtyRef.current) {
          changesDirtyRef.current = false;
          void fetchChangesRef.current();
        }
      }
    }
  }, [clearDiffStates, relayRef, writeChanges]);
  fetchChangesRef.current = fetchChanges;

  const scheduleChangesRefresh = useCallback(() => {
    if (refreshTimerRef.current !== null) clearTimeout(refreshTimerRef.current);
    refreshTimerRef.current = setTimeout(() => {
      refreshTimerRef.current = null;
      void fetchChangesRef.current();
    }, CHANGES_REFRESH_MS);
  }, []);

  const openChange = useCallback((path: string) => {
    if (!expandedChangesRef.current.has(path)) {
      const next = new Set(expandedChangesRef.current);
      next.add(path);
      expandedChangesRef.current = next;
      setExpandedChanges(next);
    }
    const state = diffStatesRef.current.get(path);
    if (
      state === undefined ||
      state.status === 'error' ||
      state.cached ||
      (state.revision.length > 0 && state.revision !== changesRevisionRef.current)
    ) {
      void fetchDiffRef.current(path);
    }
  }, []);

  const closeChange = useCallback((path: string) => {
    if (!expandedChangesRef.current.has(path)) return;
    const next = new Set(expandedChangesRef.current);
    next.delete(path);
    expandedChangesRef.current = next;
    setExpandedChanges(next);
  }, []);

  const retryChangeDiff = useCallback((path: string) => {
    diffRetryRef.current.delete(path);
    void fetchDiffRef.current(path);
  }, []);

  const handleSummaryEvent = useCallback(
    (event: MobileLiveEvent): boolean => {
      if (event.type !== 'workspace.summary') return false;
      if (event.sessionId !== sessionRef.current) return true;
      let payload: { changesCount?: unknown; revision?: unknown } = {};
      try {
        payload = JSON.parse(event.payloadJson) as typeof payload;
      } catch {
        return true;
      }
      const count =
        typeof payload.changesCount === 'number' && Number.isFinite(payload.changesCount)
          ? payload.changesCount
          : 0;
      const revision = typeof payload.revision === 'string' ? payload.revision : '';
      const next = { count, revision };
      setSummary(next);
      if (
        revision.length > 0 &&
        tabRef.current === 'changes' &&
        changesLoadedRef.current &&
        revision !== changesRevisionRef.current
      ) {
        scheduleChangesRefresh();
      }
      return true;

    },
    [scheduleChangesRefresh],
  );
  return {
    fetchChanges,
    scheduleChangesRefresh,
    openChange,
    closeChange,
    retryChangeDiff,
    handleSummaryEvent,
  };
}
