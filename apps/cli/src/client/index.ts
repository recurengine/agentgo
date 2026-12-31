import { createDaemonClient } from '@agentgo/client/daemon';
import { daemonBaseUrl, type EndpointInfo } from '@agentgo/config/endpoint';

export function daemonClientFor(endpoint: EndpointInfo) {
  return createDaemonClient({
    baseUrl: daemonBaseUrl(endpoint.port),
    token: endpoint.token,
  });
}

export async function daemonInfo(
  endpoint: EndpointInfo,
  timeout = 2_000,
): Promise<{ version: string; protocolVersion: number; buildId: string }> {
  const client = daemonClientFor(endpoint);
  const timeoutPromise = new Promise<never>((_, reject) => {
    const timer = setTimeout(() => reject(new Error('daemon info timeout')), timeout);
    timer.unref?.();
  });
  return Promise.race([client.getDaemonInfo({}), timeoutPromise]);
}
