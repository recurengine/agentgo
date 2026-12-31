import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import type { DaemonClient } from '@agentgo/client/daemon';
import type { SessionChangeView, SessionFileView, SessionTab } from '../sessions/types.js';

export interface UseSessionTabsOptions {
  client: DaemonClient | null;
  selected: string | null;
}

export interface SessionTabsController {
  tab: SessionTab;
  setTab: Dispatch<SetStateAction<SessionTab>>;
  changes: SessionChangeView[];
  sessionFiles: SessionFileView[];
  tabError: string | null;
}

/**
 * Owns the selected session's changes/files tab state. Both lists load eagerly
 * for the selected session so the header tab counts stay visible regardless of
 * the active tab; switching tabs refreshes both lists.
 */
export function useSessionTabs({
  client,
  selected,
}: UseSessionTabsOptions): SessionTabsController {
  const [tab, setTab] = useState<SessionTab>('chat');
  const [changes, setChanges] = useState<SessionChangeView[]>([]);
  const [sessionFiles, setSessionFiles] = useState<SessionFileView[]>([]);
  const [changesError, setChangesError] = useState<string | null>(null);
  const [filesError, setFilesError] = useState<string | null>(null);
  const loadedSession = useRef<{ client: DaemonClient; selected: string } | null>(null);

  useEffect(() => {
    if (client === null || selected === null) {
      loadedSession.current = null;
      setChanges([]);
      setSessionFiles([]);
      setChangesError(null);
      setFilesError(null);
      return;
    }
    let active = true;
    const sessionChanged =
      loadedSession.current === null ||
      loadedSession.current.client !== client ||
      loadedSession.current.selected !== selected;
    loadedSession.current = { client, selected };
    if (sessionChanged) {
      setChanges([]);
      setSessionFiles([]);
    }
    setChangesError(null);
    setFilesError(null);
    void client
      .getSessionChanges({ sessionId: selected })
      .then((response) => {
        if (!active) return;
        setChanges(
          response.changes.map((change) => ({
            path: change.path,
            status: change.status,
            diff: change.diff,
            binary: change.binary,
            truncated: change.truncated,
          })),
        );
        setChangesError(response.error.length > 0 ? response.error : null);
      })
      .catch((error: unknown) => {
        if (active) setChangesError(error instanceof Error ? error.message : 'changes failed');
      });
    void client
      .listSessionFiles({ sessionId: selected })
      .then((response) => {
        if (!active) return;
        setSessionFiles(
          response.files.map((file) => ({
            path: file.path,
            size: Number(file.size),
            updatedAt: Number(file.updatedAt),
          })),
        );
        setFilesError(response.error.length > 0 ? response.error : null);
      })
      .catch((error: unknown) => {
        if (active) setFilesError(error instanceof Error ? error.message : 'files failed');
      });
    return () => {
      active = false;
    };
  }, [client, selected, tab]);

  const tabError = tab === 'changes' ? changesError : tab === 'files' ? filesError : null;

  return { tab, setTab, changes, sessionFiles, tabError };
}
