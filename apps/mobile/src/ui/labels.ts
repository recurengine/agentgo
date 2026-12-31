import { fillTemplate, type Messages } from '@agentgo/i18n';
import type { MobileSession } from '@agentgo/core/mobile';
import type { SessionStatusGroup } from '@agentgo/core/presentation';

export function sessionStatusGroupLabel(
  group: SessionStatusGroup,
  m: Messages,
): string {
  return m.common.sessionStatus.groups[group];
}

export function sessionStatusLabel(status: string, m: Messages): string {
  switch (status) {
    case 'running':
      return m.common.sessionStatus.running;
    case 'pending':
      return m.common.sessionStatus.pending;
    case 'ended':
      return m.common.sessionStatus.ended;
    default:
      return m.common.sessionStatus.completed;
  }
}

export function agentLoginStatusLabel(status: string, m: Messages): string {
  switch (status) {
    case 'authenticated':
      return m.common.loginStatus.authenticated;
    case 'unauthenticated':
      return m.common.loginStatus.unauthenticated;
    default:
      return m.common.loginStatus.unknown;
  }
}

/** Git 状态圆点的读屏说明；界面上不显示该文字。 */
export function gitStatusLabel(
  status: MobileSession['gitStatus'],
  m: Messages,
): string | undefined {
  if (status === undefined) return undefined;
  if (status.state === 'uncommitted') {
    return status.changeCount > 0
      ? fillTemplate(m.common.gitStatus.uncommittedChanges, {
          count: status.changeCount,
        })
      : m.common.gitStatus.uncommitted;
  }
  if (status.branch.length > 0) {
    return fillTemplate(m.common.gitStatus.unmergedBranch, {
      branch: status.branch,
      count: status.commitCount,
    });
  }
  return fillTemplate(m.common.gitStatus.unmerged, { count: status.commitCount });
}
