import type { ServerClients } from '@agentgo/client/server';
import type { CloudSessionStore } from './session.js';

/**
 * Forward a mobile RPC through the authenticated cloud
 * session and re-wrap the server reply in the local `reply` field.
 */
export async function forward<TRequest extends object, TReply>(
  session: CloudSessionStore,
  pick: (clients: ServerClients) => (request: TRequest) => Promise<TReply>,
  request: TRequest | undefined,
): Promise<{ reply: TReply }> {
  const reply = await session.withSession((clients) =>
    pick(clients)(request ?? ({} as TRequest)),
  );
  return { reply };
}
