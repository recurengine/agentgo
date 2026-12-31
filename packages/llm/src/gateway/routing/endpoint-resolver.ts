import {
  candidateProtocols,
  effectiveAuthStyle,
  endpointForProtocol,
  endpointRequiresCredential,
  effectiveUpstreamModelId,
  isProtocolPairSupported,
  joinEndpointUrl,
  orderedCandidates,
  type CatalogProvider,
  type ProviderEndpoint,
  type Protocol,
  type ProviderModel,
} from '../../model/index.js';
import { GatewayError, type ResolvedEndpoint } from '../types.js';

export interface ResolveEndpointInput {
  provider: CatalogProvider;
  model: ProviderModel;
  inboundProtocol: Protocol;
  hasCredential: (keyRef: string) => boolean;
}

function metadataFor(endpoint: ProviderEndpoint): Pick<
  ResolvedEndpoint,
  'authStyle' | 'authHeader' | 'headers' | 'query' | 'extraBody' | 'allowLoopback'
> {
  return {
    authStyle: effectiveAuthStyle(endpoint),
    ...(endpoint.authHeader === undefined || endpoint.authHeader.length === 0
      ? {}
      : { authHeader: endpoint.authHeader }),
    ...(endpoint.headers === undefined ? {} : { headers: endpoint.headers }),
    ...(endpoint.query === undefined ? {} : { query: endpoint.query }),
    ...(endpoint.extraBody === undefined ? {} : { extraBody: endpoint.extraBody }),
    ...(endpoint.allowLoopback === true ? { allowLoopback: true } : {}),
  };
}

export function resolveEndpoint(input: ResolveEndpointInput): ResolvedEndpoint {
  const candidates = candidateProtocols(input.provider, input.model);
  if (candidates.length === 0) {
    throw new GatewayError(
      'provider_endpoint_missing',
      'model has no usable endpoint protocol binding',
      400,
    );
  }
  if (candidates.includes(input.inboundProtocol)) {
    const endpoint = endpointForProtocol(input.provider.endpoints, input.inboundProtocol);
    if (endpoint === null) {
      throw new GatewayError('provider_endpoint_missing', 'same-protocol endpoint missing', 400);
    }
    const requiresCredential = endpointRequiresCredential(endpoint);
    const keyRef = endpoint.keyRef ?? input.provider.keyRef ?? null;
    if (
      requiresCredential &&
      (keyRef === null || keyRef.trim().length === 0 || !input.hasCredential(keyRef))
    ) {
      throw new GatewayError('credential_missing', 'same-protocol endpoint credential missing', 401);
    }
    return {
      endpointProtocol: input.inboundProtocol,
      outboundProtocol: input.inboundProtocol,
      mode: 'passthrough',
      protocolPair: `${input.inboundProtocol}->${input.inboundProtocol}`,
      upstreamModelId: effectiveUpstreamModelId(input.model, input.inboundProtocol),
      baseUrl: endpoint.baseUrl,
      ...metadataFor(endpoint),
      keyRef: requiresCredential ? keyRef : null,
    };
  }
  const ordered = orderedCandidates(input.inboundProtocol, candidates);
  let sawSupported = false;
  for (const outbound of ordered) {
    if (!isProtocolPairSupported(input.inboundProtocol, outbound)) continue;
    sawSupported = true;
    const endpoint = endpointForProtocol(input.provider.endpoints, outbound);
    if (endpoint === null) continue;
    const requiresCredential = endpointRequiresCredential(endpoint);
    const keyRef = endpoint.keyRef ?? input.provider.keyRef ?? null;
    if (
      requiresCredential &&
      (keyRef === null || keyRef.trim().length === 0 || !input.hasCredential(keyRef))
    ) {
      continue;
    }
    return {
      endpointProtocol: outbound,
      outboundProtocol: outbound,
      mode: 'translated',
      protocolPair: `${input.inboundProtocol}->${outbound}`,
      upstreamModelId: effectiveUpstreamModelId(input.model, outbound),
      baseUrl: endpoint.baseUrl,
      ...metadataFor(endpoint),
      keyRef: requiresCredential ? keyRef : null,
    };
  }
  if (!sawSupported) {
    throw new GatewayError(
      'gateway_protocol_unsupported',
      `no implemented protocol pair for ${input.inboundProtocol}`,
      400,
    );
  }
  throw new GatewayError('credential_missing', 'all candidate endpoints lack credentials', 401);
}

function appendQuery(url: string, query: Record<string, string> | undefined): string {
  if (query === undefined || Object.keys(query).length === 0) return url;
  const separator = url.indexOf('?');
  const base = separator < 0 ? url : url.slice(0, separator);
  const params = new URLSearchParams(separator < 0 ? '' : url.slice(separator + 1));
  for (const [key, value] of Object.entries(query)) params.set(key, value);
  const encoded = params.toString();
  return encoded.length === 0 ? base : `${base}?${encoded}`;
}

export function upstreamUrlFor(
  resolved: ResolvedEndpoint,
  inboundPath: string,
): string {
  let url: string;
  if (inboundPath === '/v1/messages/count_tokens') {
    url = `${joinEndpointUrl(resolved.baseUrl, 'anthropic_messages')}/count_tokens`;
  } else if (resolved.outboundProtocol === 'gemini_generate_content') {
    const action = resolved.mode === 'translated' || inboundPath.includes(':streamGenerateContent')
      ? 'streamGenerateContent?alt=sse'
      : 'generateContent';
    url = `${resolved.baseUrl.replace(/\/$/, '')}/v1beta/models/${encodeURIComponent(resolved.upstreamModelId)}:${action}`;
  } else {
    url = joinEndpointUrl(resolved.baseUrl, resolved.outboundProtocol);
  }
  return appendQuery(url, resolved.query);
}
