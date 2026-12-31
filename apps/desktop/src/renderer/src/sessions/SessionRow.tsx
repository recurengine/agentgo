import { memo } from 'react';
import type { MouseEvent as ReactMouseEvent } from 'react';
import { useLanguage, useMessages } from '../lib/i18n.js';
import type { Session } from '@agentgo/client/daemon';
import { sessionTitle } from '../lib/session-title.js';
import { SessionBranch } from '../shell/git-status.js';
import { Icon } from '../shell/icons.js';
import { AgentMark, formatAbsoluteTime, relativeTime, useRelativeTimeLabels } from '../shell/labels.js';

export const SessionGroupLabel = memo(function SessionGroupLabel({
  label,
  count,
  first,
}: {
  label: string;
  count: number;
  first?: boolean;
}) {
  return (
    <div className={first === true ? 'group-label is-first' : 'group-label'}>
      {label}
      <span className="count">{count}</span>
    </div>
  );
});

export const SessionRow = memo(function SessionRow({
  session,
  projectName,
  agentName,
  selected,
  menuOpen,
  testId,
  onSelectSession,
  onOpenSessionMenu,
}: {
  session: Session;
  projectName: string | undefined;
  agentName: string;
  selected: boolean;
  menuOpen: boolean;
  testId?: string;
  onSelectSession: (sessionId: string) => void;
  onOpenSessionMenu: (sessionId: string, event: ReactMouseEvent<HTMLButtonElement>) => void;
}) {
  const m = useMessages();
  const language = useLanguage();
  const relativeLabels = useRelativeTimeLabels();
  const branch = session.gitBranch;
  return (
    <div className={selected ? 'list-item session-item is-active' : 'list-item session-item'}>
      <button
        type="button"
        data-testid={testId ?? `session-${session.id}`}
        className="session-select"
        aria-current={selected ? 'true' : undefined}
        onClick={() => onSelectSession(session.id)}
      >
        <AgentMark agentId={session.agentId} label={agentName} />
        <div className="li-main">
          <div className="li-title truncate">{sessionTitle(session, m)}</div>
          <div className="li-sub">
            {projectName !== undefined && (
              <span className="project-name truncate">{projectName}</span>
            )}
            {branch !== undefined && branch.length > 0 && (
              <>
                {projectName !== undefined && <span className="sep">·</span>}
                <SessionBranch
                  branch={branch}
                  status={session.gitStatus}
                  sessionId={session.id}
                />
              </>
            )}
            <span className="li-time" title={formatAbsoluteTime(session.lastUserMessageAt, language)}>
              {relativeTime(session.lastUserMessageAt, relativeLabels)}
            </span>
          </div>
        </div>
      </button>
      <div className="session-item-actions">
        <button
          type="button"
          className="session-item-more"
          data-testid={`session-more-actions-${session.id}`}
          aria-label={m.desktop.sessions.moreActions}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          title={m.desktop.sessions.moreActions}
          onClick={(event) => onOpenSessionMenu(session.id, event)}
        >
          <Icon name="more-horizontal" />
        </button>
      </div>
    </div>
  );
});
