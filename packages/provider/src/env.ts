/** Shared child-process environment helpers for provider adapters. */

/**
 * Ensure the local loopback hosts bypass any configured proxy. Gateway
 * endpoints are reached through 127.0.0.1/localhost, so a proxy inherited from
 * the host environment would break them.
 */
export function addLoopbackNoProxy(env: NodeJS.ProcessEnv): void {
  const current = env.NO_PROXY ?? env.no_proxy ?? '';
  const parts = current
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  for (const host of ['127.0.0.1', 'localhost', '::1']) {
    if (!parts.includes(host)) parts.push(host);
  }
  const value = parts.join(',');
  env.NO_PROXY = value;
  env.no_proxy = value;
}
