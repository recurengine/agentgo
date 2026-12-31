import type { ReactElement } from 'react';
import type { Session } from '@agentgo/client/daemon';
import { fillTemplate } from '@agentgo/i18n';
import { useMessages } from '../lib/i18n.js';
import { projectStatusLabel } from '../shell/labels.js';
import type { SessionMenuState } from './types.js';

export interface SessionActionMenuProps {
  menu: SessionMenuState | null;
  session: Session | undefined;
  onRename: (sessionId: string) => void;
  onOpenWorkingDirectory: (sessionId: string) => void;
  onDelete: (sessionId: string) => void;
}

export function SessionActionMenu({
  menu,
  session,
  onRename,
  onOpenWorkingDirectory,
  onDelete,
}: SessionActionMenuProps): ReactElement | null {
  const m = useMessages();
  const copy = m.desktop.sessions;
  if (menu === null || session === undefined) return null;
  const status = projectStatusLabel(session.status);
  const busy = status === 'running' || status === 'pending';
  return (
    <div
      className="session-menu session-menu-fixed"
      role="menu"
      data-testid="session-action-menu"
      style={{ top: menu.top, left: menu.left }}
    >
      <button
        type="button"
        className="session-menu-item"
        role="menuitem"
        data-testid="session-rename"
        autoFocus
        onClick={() => onRename(session.id)}
      >
        {copy.rename}
      </button>
      <button
        type="button"
        className="session-menu-item"
        role="menuitem"
        data-testid="session-open-working-directory"
        onClick={() => onOpenWorkingDirectory(session.id)}
      >
        {copy.openWorkingDirectory}
      </button>
      <button
        type="button"
        className="session-menu-item is-danger"
        role="menuitem"
        data-testid="session-delete"
        aria-disabled={busy ? 'true' : undefined}
        aria-label={
          busy ? fillTemplate(copy.deleteAriaBusy, { hint: copy.busyHint }) : copy.delete
        }
        title={busy ? copy.busyHint : undefined}
        onClick={() => {
          if (busy) return;
          onDelete(session.id);
        }}
      >
        {copy.delete}
      </button>
    </div>
  );
}
