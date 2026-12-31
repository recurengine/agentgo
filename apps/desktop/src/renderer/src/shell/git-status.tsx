import type { ReactElement } from 'react';
import { fillTemplate, type Messages } from '@agentgo/i18n';
import { useMessages } from '../lib/i18n.js';
import { SessionGitState } from '@agentgo/proto/daemon';
import type { Session } from '@agentgo/client/daemon';

type GitStatus = NonNullable<Session['gitStatus']>;

/** 会话副行分支名的悬停/读屏说明；不产生常驻可见文字。 */
export function gitStatusDescription(status: GitStatus, m: Messages): string {
  const copy = m.desktop.sessions.gitStatus;
  if (status.state === SessionGitState.UNCOMMITTED) {
    return status.changeCount > 0
      ? fillTemplate(copy.uncommittedChanges, { count: status.changeCount })
      : copy.uncommitted;
  }
  if (status.branch.length > 0) {
    return fillTemplate(copy.unmergedBranch, {
      branch: status.branch,
      count: status.commitCount,
    });
  }
  return fillTemplate(copy.unmerged, { count: status.commitCount });
}

/**
 * 桌面端会话副行的分支名。会话携带 Git 状态时，分支名本身以状态背景色呈现；
 * 状态说明通过悬停标题与读屏文本提供，不出现常驻可见的状态文字。
 */
export function SessionBranch({
  branch,
  status,
  sessionId,
}: {
  branch: string;
  status: Session['gitStatus'];
  sessionId?: string;
}): ReactElement {
  const m = useMessages();
  const knownStatus =
    branch.length > 0 && status !== undefined && status.state !== SessionGitState.UNSPECIFIED
      ? status
      : undefined;
  const stateClass =
    knownStatus === undefined
      ? ''
      : knownStatus.state === SessionGitState.UNCOMMITTED
        ? ' has-git-status is-uncommitted'
        : ' has-git-status is-unmerged';
  const description = knownStatus === undefined ? undefined : gitStatusDescription(knownStatus, m);
  return (
    <span
      className={`session-branch truncate${stateClass}`}
      title={description ?? branch}
      {...(sessionId === undefined ? {} : { 'data-testid': `session-branch-${sessionId}` })}
    >
      <span className="session-branch-label">{branch}</span>
      {description !== undefined && <span className="sr-only">，{description}</span>}
    </span>
  );
}
