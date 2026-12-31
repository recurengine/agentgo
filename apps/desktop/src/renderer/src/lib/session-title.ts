import { sessionTitle as coreSessionTitle } from '@agentgo/core/presentation';
import type { Messages } from '@agentgo/i18n';

export function sessionTitle(
  session: { id: string; title: string },
  messages: Messages,
): string {
  return coreSessionTitle(session, { untitled: messages.common.untitledSession });
}
