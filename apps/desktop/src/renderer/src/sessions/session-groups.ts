import { groupSessionsByStatus, type SessionStatusGroup } from '@agentgo/core/presentation';
import type { Session } from '@agentgo/client/daemon';
import { projectStatusLabel } from '../shell/labels.js';

export interface DesktopSessionGroup {
  group: SessionStatusGroup;
  sessions: Session[];
}

/** 桌面端会话列表（侧边栏与项目页）共用的状态分组：排序、分组并隐藏空组。 */
export function groupDesktopSessionsByStatus(
  sessions: readonly Session[],
): DesktopSessionGroup[] {
  return groupSessionsByStatus(
    sessions.map((session) => ({
      session,
      id: session.id,
      status: projectStatusLabel(session.status),
      lastUserMessageAt: session.lastUserMessageAt,
      createdAt: session.createdAt,
    })),
  )
    .filter((entry) => entry.sessions.length > 0)
    .map(({ group, sessions: grouped }) => ({
      group,
      sessions: grouped.map((entry) => entry.session),
    }));
}
