import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type MouseEvent as ReactMouseEvent,
  type SetStateAction,
} from 'react';
import type { DaemonClient } from '@agentgo/client/daemon';
import { fillTemplate } from '@agentgo/i18n';
import type { Session } from '@agentgo/client/daemon';
import { upsertSession } from '../lib/session-list.js';
import { useMessages } from '../lib/i18n.js';
import { localizedError } from '../lib/errors.js';
import { sessionTitle } from '../lib/session-title.js';
import type { NavKey } from '../shell/nav.js';
import type { SessionMenuState } from '../sessions/types.js';
import { listAllSessions } from '../lib/list-all-sessions.js';

export interface UseSessionActionsOptions {
  client: DaemonClient | null;
  nav: NavKey;
  sessions: Session[];
  setSessions: Dispatch<SetStateAction<Session[]>>;
  setProjectSessions: Dispatch<SetStateAction<Session[]>>;
  setSelected: Dispatch<SetStateAction<string | null>>;
  pushToast: (message: string) => void;
  invalidateSessionList: () => void;
}

export interface UseSessionActionsResult {
  sessionMenu: SessionMenuState | null;
  sessionDeleteTargetId: string | null;
  sessionRenameTargetId: string | null;
  openSessionMenu: (sessionId: string, event: ReactMouseEvent<HTMLButtonElement>) => void;
  requestDeleteSession: (sessionId: string) => void;
  requestRenameSession: (sessionId: string) => void;
  openWorkingDirectory: (sessionId: string) => void;
  closeSessionDeleteDialog: () => void;
  closeSessionRenameDialog: () => void;
  deleteSession: () => Promise<void>;
  renameSession: (title: string) => Promise<void>;
}

/** Session row action menu, rename, and permanent-delete flows. */
export function useSessionActions({
  client,
  nav,
  sessions,
  setSessions,
  setProjectSessions,
  setSelected,
  pushToast,
  invalidateSessionList,
}: UseSessionActionsOptions): UseSessionActionsResult {
  const m = useMessages();
  const [sessionMenu, setSessionMenu] = useState<SessionMenuState | null>(null);
  const [sessionDeleteTargetId, setSessionDeleteTargetId] = useState<string | null>(null);
  const [sessionRenameTargetId, setSessionRenameTargetId] = useState<string | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  const openSessionMenu = useCallback(
    (sessionId: string, event: ReactMouseEvent<HTMLButtonElement>): void => {
      event.stopPropagation();
      triggerRef.current = event.currentTarget;
      const rect = event.currentTarget.getBoundingClientRect();
      setSessionMenu((current) =>
        current?.sessionId === sessionId
          ? null
          : {
              sessionId,
              top: Math.min(rect.bottom + 4, Math.max(8, window.innerHeight - 124)),
              left: Math.min(rect.left, Math.max(8, window.innerWidth - 168)),
            },
      );
    },
    [],
  );

  const requestDeleteSession = useCallback((sessionId: string): void => {
    setSessionMenu(null);
    setSessionDeleteTargetId(sessionId);
  }, []);

  const closeSessionDeleteDialog = useCallback((): void => {
    setSessionDeleteTargetId(null);
  }, []);

  const requestRenameSession = useCallback((sessionId: string): void => {
    setSessionMenu(null);
    setSessionRenameTargetId(sessionId);
  }, []);

  const closeSessionRenameDialog = useCallback((): void => {
    setSessionRenameTargetId(null);
  }, []);

  const openWorkingDirectory = useCallback(
    (sessionId: string): void => {
      setSessionMenu(null);
      const directory = sessions.find((session) => session.id === sessionId)?.projectPath;
      const openDirectory = window.agentgo?.openDirectory;
      const failed = (): void => {
        pushToast(m.desktop.sessions.openWorkingDirectoryFailed);
      };
      if (directory === undefined || directory.length === 0 || openDirectory === undefined) {
        failed();
        return;
      }
      void openDirectory(directory)
        .then((result) => {
          if (!result.opened) failed();
        })
        .catch(failed);
    },
    [m, pushToast, sessions],
  );

  const renameSession = useCallback(
    async (title: string): Promise<void> => {
      if (sessionRenameTargetId === null) return;
      const targetId = sessionRenameTargetId;
      if (!sessions.some((session) => session.id === targetId)) {
        setSessionRenameTargetId(null);
        return;
      }
      if (client === null) throw localizedError(m.desktop.errors.daemonDisconnected);
      const response = await client.setSessionTitle({ sessionId: targetId, title });
      const updated = response.session;
      if (updated === undefined) throw localizedError(m.desktop.errors.noSessionReturned);
      setSessions((previous) =>
        previous.some((session) => session.id === updated.id)
          ? upsertSession(previous, updated)
          : previous,
      );
      setProjectSessions((previous) =>
        previous.some((session) => session.id === updated.id)
          ? upsertSession(previous, updated)
          : previous,
      );
      setSessionRenameTargetId(null);
    },
    [client, sessionRenameTargetId, sessions, setProjectSessions, setSessions],
  );

  const deleteSession = useCallback(async (): Promise<void> => {
    if (sessionDeleteTargetId === null) return;
    const targetId = sessionDeleteTargetId;
    const target = sessions.find((session) => session.id === targetId);
    if (target === undefined) {
      setSessionDeleteTargetId(null);
      return;
    }
    if (client === null) throw localizedError(m.desktop.errors.daemonDisconnected);
    const title = sessionTitle(target, m);
    const response = await client.deleteSession({ sessionId: targetId });
    invalidateSessionList();
    setSessionDeleteTargetId(null);
    setSessionMenu(null);
    setSessions((previous) => previous.filter((session) => session.id !== targetId));
    setProjectSessions((previous) => previous.filter((session) => session.id !== targetId));
    setSelected((current) => (current === targetId ? null : current));
    const warningCount = response.warnings.length;
    pushToast(
      fillTemplate(
        warningCount > 0
          ? m.desktop.sessions.deletedToastWarnings
          : m.desktop.sessions.deletedToast,
        { title, count: warningCount },
      ),
    );
    try {
      const listed = await listAllSessions(client);
      setSessions(listed);
      setSelected((current) =>
        current !== null && listed.some((session) => session.id === current)
          ? current
          : null,
      );
    } catch {
      // 删除已成功；刷新失败由后续轮询恢复。
    }
  }, [
    client,
    invalidateSessionList,
    pushToast,
    sessionDeleteTargetId,
    sessions,
    setProjectSessions,
    setSelected,
    setSessions,
  ]);

  useEffect(() => {
    if (sessionMenu === null) return;
    const closeOnPointer = (event: PointerEvent): void => {
      const target = event.target as HTMLElement | null;
      if (
        target?.closest('[data-testid="session-action-menu"]') === null &&
        target?.closest('[data-testid^="session-more-actions-"]') === null
      ) {
        setSessionMenu(null);
      }
    };
    const closeOnKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      setSessionMenu(null);
      const trigger = triggerRef.current;
      triggerRef.current = null;
      if (trigger !== null && trigger.isConnected) trigger.focus();
    };
    const closeOnViewport = (): void => setSessionMenu(null);
    window.addEventListener('pointerdown', closeOnPointer);
    window.addEventListener('keydown', closeOnKey);
    window.addEventListener('scroll', closeOnViewport, true);
    window.addEventListener('resize', closeOnViewport);
    return () => {
      window.removeEventListener('pointerdown', closeOnPointer);
      window.removeEventListener('keydown', closeOnKey);
      window.removeEventListener('scroll', closeOnViewport, true);
      window.removeEventListener('resize', closeOnViewport);
    };
  }, [sessionMenu]);

  useEffect(() => {
    if (nav !== 'sessions') {
      setSessionMenu(null);
      setSessionDeleteTargetId(null);
      setSessionRenameTargetId(null);
    }
  }, [nav]);

  useEffect(() => {
    if (
      sessionDeleteTargetId !== null &&
      !sessions.some((session) => session.id === sessionDeleteTargetId)
    ) {
      setSessionDeleteTargetId(null);
    }
  }, [sessions, sessionDeleteTargetId]);

  useEffect(() => {
    if (
      sessionRenameTargetId !== null &&
      !sessions.some((session) => session.id === sessionRenameTargetId)
    ) {
      setSessionRenameTargetId(null);
    }
  }, [sessions, sessionRenameTargetId]);

  return {
    sessionMenu,
    sessionDeleteTargetId,
    sessionRenameTargetId,
    openSessionMenu,
    requestDeleteSession,
    requestRenameSession,
    openWorkingDirectory,
    closeSessionDeleteDialog,
    closeSessionRenameDialog,
    deleteSession,
    renameSession,
  };
}
