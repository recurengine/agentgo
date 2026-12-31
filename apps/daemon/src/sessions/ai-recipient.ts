import { createHmac, randomBytes } from 'node:crypto';
import type { MobileAiRecipient } from '@agentgo/core/mobile';
import { endpointForProtocol, type CatalogProvider, type TurnSnapshot } from '@agentgo/llm/model';
import { DaemonError } from '../errors.js';

// Process-local so that configuration details cannot be guessed from the ID and
// a restarted computer always requires a fresh confirmation.
const key = randomBytes(32);

export function changedRecipient(): never {
  throw new DaemonError('failed_precondition', 'ai_recipient_changed');
}

export function gatewayBaseUrl(provider: CatalogProvider, snapshot: TurnSnapshot): string {
  if (snapshot.resolvedProtocol === undefined) return changedRecipient();
  const endpoint = endpointForProtocol(provider.endpoints, snapshot.resolvedProtocol);
  if (endpoint === null || !endpoint.baseUrl) return changedRecipient();
  return endpoint.baseUrl;
}

export function aiRecipient(
  sessionId: string,
  agentId: string,
  snapshot: TurnSnapshot,
  provider: CatalogProvider,
): MobileAiRecipient {
  const baseUrl = snapshot.route === 'gateway' ? gatewayBaseUrl(provider, snapshot) : '';
  const name = provider.name.trim();
  const model = snapshot.modelRef.modelId.trim();
  if (!name || !model || provider.providerId !== snapshot.modelRef.providerId) return changedRecipient();
  let origin = '';
  if (snapshot.route === 'gateway') {
    const url = URL.parse(baseUrl);
    if (!url || !['http:', 'https:'].includes(url.protocol)) return changedRecipient();
    origin = url.origin;
  } else if (provider.kind !== 'builtin') {
    return changedRecipient();
  }
  // Bind the entire route (including path and upstream alias). Only the
  // display name, public model alias and origin go back over the sealed relay.
  const id = createHmac('sha256', key).update(JSON.stringify([
    'ai-sharing-v1', sessionId, agentId, provider.providerId, name, model,
    snapshot.route, snapshot.resolvedProtocol, snapshot.resolvedUpstreamModelId, baseUrl,
  ])).digest('hex');
  return { id, provider: name, model, origin, idle: false };
}
