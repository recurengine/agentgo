import { GatewayError } from '../types.js';

const metadataHosts = new Set([
  'metadata.google.internal',
  'metadata',
  'instance-data',
]);

function ipv4Parts(host: string): number[] | null {
  const parts = host.split('.').map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return null;
  }
  return parts;
}

function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host === '::1' || host === '0:0:0:0:0:0:0:1') return true;
  const parts = ipv4Parts(host);
  return parts !== null && parts[0] === 127;
}

function isBlockedNonLoopback(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (metadataHosts.has(host)) return true;
  if (host.startsWith('fe80:') || host.startsWith('fc') || host.startsWith('fd')) return true;
  const parts = ipv4Parts(host);
  if (parts === null) return false;
  const [a = 0, b = 0] = parts;
  if (a === 0) return true;
  if (a === 169 && b === 254) return true;
  if (a === 100 && b === 100) return true;
  return false;
}

export interface SsrfOptions {
  allowLoopback?: boolean;
}

export function assertSafeEndpointUrl(baseUrl: string, options: SsrfOptions = {}): URL {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new GatewayError('invalid_request', `invalid endpoint baseUrl: ${baseUrl}`, 400);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new GatewayError('invalid_request', 'endpoint baseUrl must be http(s)', 400);
  }
  const loopback = isLoopbackHost(url.hostname);
  if (loopback && options.allowLoopback === true) return url;
  if (loopback || isBlockedNonLoopback(url.hostname)) {
    throw new GatewayError(
      'permission_denied',
      'endpoint resolves to a loopback, link-local, or metadata address',
      400,
    );
  }
  return url;
}
