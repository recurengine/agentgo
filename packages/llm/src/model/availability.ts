import {
  candidateProtocols,
  effectiveCapabilities,
  endpointForProtocol,
  endpointRequiresCredential,
  isProtocolPairSupported,
  orderedCandidates,
} from './catalog.js';
import type {
  AgentModelProfile,
  AvailabilityReason,
  CatalogProvider,
  CredentialSource,
  EffortLevel,
  ModelAvailability,
  ProviderEndpoint,
  ProviderModel,
} from './types.js';

export interface AvailabilityInput {
  agent: AgentModelProfile;
  provider: CatalogProvider;
  model: ProviderModel;
  hasCredential: (keyRef: string) => boolean;
}

function availableEffortLevels(model: ProviderModel): EffortLevel[] {
  return model.capabilities.effortLevels;
}

function unavailable(
  reasons: AvailabilityReason[],
  effectiveEffortLevels: EffortLevel[],
  extra: Partial<ModelAvailability> = {},
): ModelAvailability {
  return {
    state: 'unavailable',
    reasons,
    route: 'gateway',
    credentialSource: 'apiKey',
    effectiveEffortLevels,
    warnings: [],
    ...extra,
  };
}

function unavailableNative(
  reasons: AvailabilityReason[],
  effectiveEffortLevels: EffortLevel[],
): ModelAvailability {
  return unavailable(reasons, effectiveEffortLevels, {
    route: 'native',
    credentialSource: 'none',
  });
}

function credentialForEndpoint(
  endpoint: ProviderEndpoint,
  provider: CatalogProvider,
  hasCredential: (keyRef: string) => boolean,
): { ok: boolean; source: CredentialSource } {
  if (!endpointRequiresCredential(endpoint)) {
    return { ok: true, source: 'none' };
  }
  const keyRef = endpoint.keyRef ?? provider.keyRef;
  if (keyRef === undefined || keyRef.trim().length === 0 || !hasCredential(keyRef)) {
    return { ok: false, source: 'apiKey' };
  }
  return { ok: true, source: 'apiKey' };
}

export function computeAvailability(input: AvailabilityInput): ModelAvailability {
  const { agent, provider, model, hasCredential } = input;
  const effortLevels = availableEffortLevels(model);
  if (provider.kind === 'builtin') {
    // Builtin providers are the Agent's official vendors and always use the
    // CLI's own login. They must never fall back to the embedded gateway.
    // Login/model-scope gates only apply to the Agent's own official provider;
    // pure domain callers without a mapping stay ungated.
    const official =
      agent.officialProviderId === undefined ||
      provider.providerId === agent.officialProviderId;
    if (!official) {
      // Another Agent's builtin vendor cannot be executed by this Agent's CLI;
      // only the Agent's own official provider may use the native route.
      return unavailableNative(['agent_no_model_switch'], effortLevels);
    }
    if (official && agent.nativeAuth === 'unauthenticated') {
      return unavailableNative(['agent_not_authenticated'], effortLevels);
    }
    if (
      official &&
      agent.nativeModelIds !== undefined &&
      !agent.nativeModelIds.includes(model.modelId)
    ) {
      return unavailableNative(['agent_no_model_switch'], effortLevels);
    }
    return {
      state: 'available',
      reasons: [],
      route: 'native',
      credentialSource: 'none',
      effectiveEffortLevels: effortLevels,
      warnings: [],
    };
  }
  if (!agent.gatewayRouting) {
    return unavailable(['gateway_unsupported'], effortLevels);
  }
  if (agent.requiresToolCalling && !model.capabilities.toolCalling) {
    return unavailable(['model_no_tool_calling'], effortLevels);
  }
  if (model.capabilities.contextWindow < agent.minContextWindow) {
    return unavailable(['model_context_too_small'], effortLevels);
  }
  const candidates = candidateProtocols(provider, model);
  if (candidates.length === 0) {
    return unavailable(['provider_endpoint_missing'], effortLevels);
  }
  const inbound = agent.inboundProtocol;
  const sameProtocol = candidates.includes(inbound);
  const endpointForSame = sameProtocol ? endpointForProtocol(provider.endpoints, inbound) : null;
  if (sameProtocol && endpointForSame !== null) {
    const credential = credentialForEndpoint(endpointForSame, provider, hasCredential);
    if (!credential.ok) {
      return unavailable(['credential_missing'], effortLevels);
    }
    const capabilities = effectiveCapabilities(model, inbound);
    if (agent.requiresToolCalling && !capabilities.toolCalling) {
      return unavailable(['model_no_tool_calling'], capabilities.effortLevels);
    }
    return {
      state: 'available',
      reasons: [],
      route: 'gateway',
      credentialSource: credential.source,
      endpointProtocol: inbound,
      protocolPair: `${inbound}->${inbound}`,
      effectiveEffortLevels: capabilities.effortLevels,
      warnings: [],
    };
  }
  const ordered = orderedCandidates(inbound, candidates);
  let sawSupported = false;
  for (const outbound of ordered) {
    if (!isProtocolPairSupported(inbound, outbound)) continue;
    sawSupported = true;
    const endpoint = endpointForProtocol(provider.endpoints, outbound);
    if (endpoint === null) continue;
    const credential = credentialForEndpoint(endpoint, provider, hasCredential);
    if (!credential.ok) continue;
    const capabilities = effectiveCapabilities(model, outbound);
    if (agent.requiresToolCalling && !capabilities.toolCalling) {
      return unavailable(['model_no_tool_calling'], capabilities.effortLevels);
    }
    return {
      state: 'available',
      reasons: [],
      route: 'gateway',
      credentialSource: credential.source,
      endpointProtocol: outbound,
      protocolPair: `${inbound}->${outbound}`,
      effectiveEffortLevels: capabilities.effortLevels,
      warnings: ['protocol_translated'],
    };
  }
  if (!sawSupported) {
    return unavailable(['gateway_protocol_unsupported'], effortLevels);
  }
  return unavailable(['credential_missing'], effortLevels);
}
