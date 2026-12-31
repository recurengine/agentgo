import type { AuthStyle, CatalogProvider, ModelRef, Protocol, TurnSnapshot } from '../model/index.js';

export type GatewayErrorCode =
  | 'auth_invalid'
  | 'permission_denied'
  | 'model_not_found'
  | 'invalid_request'
  | 'context_length'
  | 'rate_limited'
  | 'overloaded'
  | 'timeout'
  | 'canceled'
  | 'content_filtered'
  | 'unsupported_capability'
  | 'upstream_error'
  | 'provider_endpoint_missing'
  | 'gateway_protocol_unsupported'
  | 'credential_missing'
  | 'provider_unreachable';

export class GatewayError extends Error {
  constructor(
    readonly code: GatewayErrorCode,
    message: string,
    readonly status = 400,
    readonly retryAfter?: string,
  ) {
    super(message);
    this.name = 'GatewayError';
  }
}

export interface GatewayTokenRecord {
  token: string;
  sessionId: string;
  turnId: string;
  agentId: string;
  allowedModelRefs: ModelRef[];
  credentialRef: string | null;
  snapshot: TurnSnapshot;
  /** Shared with the active turn. A phone may attach consent after the desktop started it. */
  endpointConsent?: { baseUrl?: string };
  expiresAt: number;
}

export interface GatewayLogEntry {
  sessionIdHash: string;
  modelRef: ModelRef;
  protocolPair: string;
  status: number;
  latency: number;
  usage?: { inputTokens?: number; outputTokens?: number };
}

export interface ModelGatewayOptions {
  resolveProvider: (ref: ModelRef) => CatalogProvider | null;
  getCredential: (keyRef: string) => Promise<string | null>;
  allowLoopback?: boolean;
  now?: () => number;
  logger?: (entry: GatewayLogEntry) => void;
  fetch?: typeof globalThis.fetch;
}

export interface ModelGateway {
  url: string;
  port: number;
  registerTurn(record: Omit<GatewayTokenRecord, 'expiresAt'> & { ttl?: number }): void;
  revokeTurn(turnId: string): void;
  revokeSession(sessionId: string): void;
  close(): Promise<void>;
}

export interface ResolvedEndpoint {
  endpointProtocol: Protocol;
  outboundProtocol: Protocol;
  mode: 'passthrough' | 'translated';
  protocolPair: string;
  upstreamModelId: string;
  baseUrl: string;
  authStyle: AuthStyle;
  authHeader?: string;
  headers?: Record<string, string>;
  query?: Record<string, string>;
  extraBody?: Record<string, unknown>;
  allowLoopback?: boolean;
  keyRef: string | null;
}
