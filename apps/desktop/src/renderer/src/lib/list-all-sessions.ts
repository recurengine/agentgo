import type { Session } from '@agentgo/client/daemon';

interface SessionPage {
  sessions: Session[];
  hasMore: boolean;
  nextUpdatedAt?: bigint | undefined;
  nextSessionId?: string | undefined;
}

interface SessionPageClient {
  listSessions(request: {
    beforeUpdatedAt?: bigint;
    beforeSessionId?: string;
    limit?: number;
  }): Promise<SessionPage>;
}

/** 逐页取完会话；需要完整集合的调用不能假设第一页就是全部。 */
export async function listAllSessions(client: SessionPageClient): Promise<Session[]> {
  const sessions = new Map<string, Session>();
  let beforeUpdatedAt: bigint | undefined;
  let beforeSessionId: string | undefined;
  while (true) {
    const page = await client.listSessions({
      ...(beforeUpdatedAt === undefined ? {} : { beforeUpdatedAt }),
      ...(beforeSessionId === undefined ? {} : { beforeSessionId }),
    });
    for (const session of page.sessions) sessions.set(session.id, session);
    if (!page.hasMore) return [...sessions.values()];
    if (page.nextUpdatedAt === undefined || page.nextSessionId === undefined) {
      throw new Error('session list pagination made no progress');
    }
    beforeUpdatedAt = page.nextUpdatedAt;
    beforeSessionId = page.nextSessionId;
  }
}
