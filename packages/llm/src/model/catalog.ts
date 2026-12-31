import type {
  AgentModelProfile,
  AuthStyle,
  CatalogProvider,
  CustomProvider,
  EffortLevel,
  ModelCapabilities,
  ModelRef,
  Protocol,
  ProviderEndpoint,
  ProviderModel,
} from './types.js';
import { EFFORT_LEVELS } from './types.js';

export const AUTH_STYLES: readonly AuthStyle[] = [
  'x-api-key',
  'bearer',
  'x-goog-api-key',
  'header',
  'none',
];
const AUTH_STYLE_SET = new Set<string>(AUTH_STYLES);

export function isAuthStyle(value: string): value is AuthStyle {
  return AUTH_STYLE_SET.has(value);
}

const fullEffort: EffortLevel[] = ['low', 'medium', 'high'];

function fakeModel(modelId: string): ProviderModel {
  return {
    modelId,
    upstreamModelId: modelId,
    capabilities: {
      toolCalling: true,
      vision: false,
      reasoning: false,
      contextWindow: 128_000,
      effortLevels: fullEffort,
    },
    bindings: [],
  };
}

function nativeModel(
  modelId: string,
  capabilities: Partial<ModelCapabilities> = {},
): ProviderModel {
  return {
    modelId,
    upstreamModelId: modelId,
    capabilities: {
      toolCalling: true,
      vision: true,
      reasoning: true,
      contextWindow: 200_000,
      effortLevels: fullEffort,
      ...capabilities,
    },
    bindings: [],
  };
}

/** Legacy sentinel kept resolvable for old sessions but never listed. */
function hiddenNativeModel(
  modelId: string,
  capabilities: Partial<ModelCapabilities> = {},
): ProviderModel {
  return { ...nativeModel(modelId, capabilities), hidden: true };
}

export const BUILTIN_PROVIDERS: CatalogProvider[] = [
  {
    providerId: 'fake',
    name: 'Fake',
    kind: 'builtin',
    endpoints: [],
    models: [fakeModel('fake-model-a'), fakeModel('fake-model-b')],
  },
  {
    providerId: 'anthropic',
    name: 'Anthropic',
    kind: 'builtin',
    endpoints: [],
    // Static fallback snapshot. Runtime discovery through the Claude Agent
    // SDK replaces these models when the CLI reports a catalog; `default`
    // remains only for legacy sessions and is never listed.
    models: [
      hiddenNativeModel('default', { contextWindow: 1_000_000 }),
      nativeModel('claude-opus-5-5', { contextWindow: 1_000_000 }),
      nativeModel('claude-sonnet-5-5', { contextWindow: 1_000_000 }),
    ],
  },
  {
    providerId: 'openai',
    name: 'OpenAI',
    kind: 'builtin',
    endpoints: [],
    // Snapshot of `codex debug models --bundled` picker-visible presets at
    // implementation time. Runtime discovery is authoritative; this list is
    // the offline/CLI-missing fallback.
    models: [
      hiddenNativeModel('default', { contextWindow: 500_000 }),
      nativeModel('gpt-6.2-sol', { contextWindow: 500_000 }),
      nativeModel('gpt-6.2-astra', { contextWindow: 272_000 }),
      nativeModel('gpt-6.1-terra', { contextWindow: 500_000 }),
      nativeModel('gpt-6.1-sol', { contextWindow: 500_000 }),
      nativeModel('gpt-6-astra', { contextWindow: 272_000 }),
      nativeModel('gpt-6-sol', { contextWindow: 272_000 }),
      nativeModel('gpt-6-luna', { contextWindow: 272_000 }),
      nativeModel('gpt-5.6-sol', { contextWindow: 272_000 }),
      nativeModel('gpt-5.6-terra', { contextWindow: 272_000 }),
      nativeModel('gpt-5.6-luna', { contextWindow: 272_000 }),
      nativeModel('gpt-5.5', { contextWindow: 272_000 }),
    ],
  },
  {
    providerId: 'gemini',
    name: 'Google Gemini',
    kind: 'builtin',
    endpoints: [],
    models: [nativeModel('default', { contextWindow: 1_000_000 }), nativeModel('gemini-4-carbon', { contextWindow: 1_000_000 })],
  },
  {
    providerId: 'xai',
    name: 'xAI',
    kind: 'builtin',
    endpoints: [],
    models: [nativeModel('default', { contextWindow: 500_000 }), nativeModel('grok-4.7', { contextWindow: 500_000 })],
  },
  {
    providerId: 'deepseek',
    name: 'DeepSeek',
    kind: 'builtin',
    endpoints: [],
    models: [nativeModel('default', { contextWindow: 1_000_000 }), nativeModel('deepseek-flash', { contextWindow: 1_000_000 })],
  },
  {
    providerId: 'qwen',
    name: 'Qwen',
    kind: 'builtin',
    endpoints: [],
    models: [nativeModel('default', { contextWindow: 1_000_000 }), nativeModel('qwen3.8-max', { contextWindow: 1_000_000 })],
  },
  {
    providerId: 'kimi',
    name: 'Kimi',
    kind: 'builtin',
    endpoints: [],
    models: [nativeModel('default', { contextWindow: 1_000_000 }), nativeModel('kimi-k3.1-pro', { contextWindow: 1_000_000 })],
  },
  {
    providerId: 'glm',
    name: 'GLM',
    kind: 'builtin',
    endpoints: [],
    models: [nativeModel('default', { contextWindow: 1_000_000 }), nativeModel('glm-5.3', { contextWindow: 1_000_000 })],
  },
  {
    providerId: 'minimax',
    name: 'MiniMax',
    kind: 'builtin',
    endpoints: [],
    models: [nativeModel('default', { contextWindow: 1_000_000 }), nativeModel('MiniMax-M3', { contextWindow: 1_000_000 })],
  },
];

export const DEFAULT_MODEL_REF: ModelRef = {
  providerId: 'fake',
  modelId: 'fake-model-a',
};

export function mergeCatalog(customProviders: readonly CustomProvider[]): CatalogProvider[] {
  return [
    ...BUILTIN_PROVIDERS,
    ...customProviders.map((provider) => ({
      ...provider,
      kind: 'custom' as const,
    })),
  ];
}

export function findProvider(
  catalog: readonly CatalogProvider[],
  providerId: string,
): CatalogProvider | null {
  return catalog.find((provider) => provider.providerId === providerId) ?? null;
}

export function findModel(
  catalog: readonly CatalogProvider[],
  ref: ModelRef,
): { provider: CatalogProvider; model: ProviderModel } | null {
  const provider = findProvider(catalog, ref.providerId);
  if (provider === null) return null;
  const model = provider.models.find((candidate) => candidate.modelId === ref.modelId);
  return model === undefined ? null : { provider, model };
}

export function mergeCapabilities(
  base: ModelCapabilities,
  overrides: Partial<ModelCapabilities> | undefined,
): ModelCapabilities {
  if (overrides === undefined) return base;
  return {
    ...base,
    ...overrides,
    effortLevels: overrides.effortLevels ?? base.effortLevels,
  };
}

export function stripTrailingSlash(value: string): string {
  return value.endsWith('/') ? value.slice(0, -1) : value;
}

export function resourcePathFor(protocol: Protocol): string {
  switch (protocol) {
    case 'anthropic_messages':
      return '/v1/messages';
    case 'openai_chat':
      return '/chat/completions';
    case 'openai_responses':
      return '/responses';
    case 'gemini_generate_content':
      return '/v1beta/models';
  }
}

export function joinEndpointUrl(baseUrl: string, protocol: Protocol): string {
  return `${stripTrailingSlash(baseUrl)}${resourcePathFor(protocol)}`;
}

export function endpointForProtocol(
  endpoints: readonly ProviderEndpoint[],
  protocol: Protocol,
): ProviderEndpoint | null {
  return endpoints.find((endpoint) => endpoint.protocol === protocol) ?? null;
}

export function isProtocol(value: unknown): value is Protocol {
  return (
    value === 'anthropic_messages' ||
    value === 'openai_chat' ||
    value === 'openai_responses' ||
    value === 'gemini_generate_content'
  );
}

export function protocolFamily(protocol: Protocol): 'anthropic' | 'openai' | 'gemini' {
  if (protocol === 'anthropic_messages') return 'anthropic';
  if (protocol === 'gemini_generate_content') return 'gemini';
  return 'openai';
}

export function isProtocolPairSupported(inbound: Protocol, outbound: Protocol): boolean {
  if (inbound === outbound) return true;
  if (inbound === 'gemini_generate_content') return outbound !== 'gemini_generate_content';
  return outbound === 'gemini_generate_content' ||
    (inbound === 'anthropic_messages' && outbound === 'openai_chat') ||
    (inbound === 'openai_responses' &&
      (outbound === 'openai_chat' || outbound === 'anthropic_messages'));
}

/** Order candidates: same protocol family first, then supported pairs, then config order. */
export function orderedCandidates(
  inbound: Protocol,
  candidates: readonly Protocol[],
): Protocol[] {
  return [...candidates].sort((left, right) => {
    const leftSameFamily = protocolFamily(left) === protocolFamily(inbound) ? 0 : 1;
    const rightSameFamily = protocolFamily(right) === protocolFamily(inbound) ? 0 : 1;
    if (leftSameFamily !== rightSameFamily) return leftSameFamily - rightSameFamily;
    if (isProtocolPairSupported(inbound, left) !== isProtocolPairSupported(inbound, right)) {
      return isProtocolPairSupported(inbound, left) ? -1 : 1;
    }
    return candidates.indexOf(left) - candidates.indexOf(right);
  });
}

export function authStyleFor(protocol: Protocol): AuthStyle {
  if (protocol === 'anthropic_messages') return 'x-api-key';
  if (protocol === 'gemini_generate_content') return 'x-goog-api-key';
  return 'bearer';
}

export function effectiveAuthStyle(
  endpoint: Pick<ProviderEndpoint, 'protocol' | 'authStyle'>,
): AuthStyle {
  return endpoint.authStyle ?? authStyleFor(endpoint.protocol);
}

export function endpointRequiresCredential(
  endpoint: Pick<ProviderEndpoint, 'protocol' | 'authStyle'>,
): boolean {
  return effectiveAuthStyle(endpoint) !== 'none';
}

export interface EndpointSettings {
  protocol: Protocol;
  authStyle?: AuthStyle;
  authHeader?: string;
  headers?: Record<string, string>;
  query?: Record<string, string>;
  extraBody?: Record<string, unknown>;
  allowLoopback?: boolean;
}

const HEADER_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const MAX_ENDPOINT_MAP_ENTRIES = 32;
const MAX_EXTRA_BODY_CHARS = 4096;
const RESERVED_AUTH_HEADERS = new Set([
  'host',
  'content-length',
  'connection',
  'transfer-encoding',
  'upgrade',
  'content-type',
  'accept',
  'proxy-connection',
  'te',
  'trailer',
]);
const RESERVED_STATIC_HEADERS = new Set([
  ...RESERVED_AUTH_HEADERS,
  'authorization',
  'proxy-authorization',
  'x-api-key',
  'x-goog-api-key',
  'api-key',
  'cookie',
  'set-cookie',
]);
const RESERVED_EXTRA_BODY_KEYS = new Set([
  'model',
  'messages',
  'input',
  'instructions',
  'contents',
  'system',
  'systeminstruction',
  'stream',
  'tools',
  'tool_choice',
]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function validateEndpointSettings(
  settings: EndpointSettings,
  prefix: string,
): string[] {
  const errors: string[] = [];
  if (settings.authStyle !== undefined && !AUTH_STYLE_SET.has(settings.authStyle)) {
    errors.push(`${prefix}: unknown authStyle ${String(settings.authStyle)}`);
  }
  if (settings.allowLoopback !== undefined && typeof settings.allowLoopback !== 'boolean') {
    errors.push(`${prefix}: allowLoopback must be a boolean`);
  }
  if (settings.authStyle === 'header') {
    const authHeader =
      typeof settings.authHeader === 'string' ? settings.authHeader.trim() : '';
    if (authHeader.length === 0) {
      errors.push(`${prefix}: authHeader is required for authStyle header`);
    } else if (!HEADER_NAME_RE.test(authHeader)) {
      errors.push(`${prefix}: authHeader is not a valid header name`);
    } else if (RESERVED_AUTH_HEADERS.has(authHeader.toLowerCase())) {
      errors.push(`${prefix}: authHeader ${authHeader} is reserved`);
    }
  } else if (
    settings.authHeader !== undefined &&
    (typeof settings.authHeader !== 'string' || settings.authHeader.length > 0)
  ) {
    errors.push(`${prefix}: authHeader is only allowed with authStyle header`);
  }

  const authHeaderName =
    settings.authStyle === 'header' && typeof settings.authHeader === 'string'
      ? settings.authHeader.trim().toLowerCase()
      : '';

  if (settings.headers !== undefined) {
    const entries = isPlainRecord(settings.headers) ? Object.entries(settings.headers) : [];
    if (!isPlainRecord(settings.headers)) {
      errors.push(`${prefix}: headers must be an object`);
    }
    if (entries.length > MAX_ENDPOINT_MAP_ENTRIES) {
      errors.push(`${prefix}: too many headers (max ${MAX_ENDPOINT_MAP_ENTRIES})`);
    }
    const seen = new Set<string>();
    for (const [name, value] of entries) {
      if (!HEADER_NAME_RE.test(name)) {
        errors.push(`${prefix}: invalid header name ${JSON.stringify(name)}`);
        continue;
      }
      const lower = name.toLowerCase();
      if (seen.has(lower)) {
        errors.push(`${prefix}: duplicate header ${name}`);
      }
      seen.add(lower);
      if (RESERVED_STATIC_HEADERS.has(lower)) {
        errors.push(`${prefix}: header ${name} is reserved`);
      }
      if (authHeaderName.length > 0 && lower === authHeaderName) {
        errors.push(`${prefix}: header ${name} conflicts with authHeader`);
      }
      if (typeof value !== 'string' || /[\r\n\0]/.test(value)) {
        errors.push(`${prefix}: invalid value for header ${name}`);
      }
    }
  }

  if (settings.query !== undefined) {
    const entries = isPlainRecord(settings.query) ? Object.entries(settings.query) : [];
    if (!isPlainRecord(settings.query)) {
      errors.push(`${prefix}: query must be an object`);
    }
    if (entries.length > MAX_ENDPOINT_MAP_ENTRIES) {
      errors.push(`${prefix}: too many query parameters (max ${MAX_ENDPOINT_MAP_ENTRIES})`);
    }
    for (const [name, value] of entries) {
      if (name.trim().length === 0 || /[\r\n\0]/.test(name)) {
        errors.push(`${prefix}: invalid query parameter name ${JSON.stringify(name)}`);
      }
      if (typeof value !== 'string' || /[\r\n\0]/.test(value)) {
        errors.push(`${prefix}: invalid value for query parameter ${name}`);
      }
    }
  }

  if (settings.extraBody !== undefined) {
    if (!isPlainRecord(settings.extraBody)) {
      errors.push(`${prefix}: extraBody must be a JSON object`);
    } else {
      const entries = Object.entries(settings.extraBody);
      if (entries.length > MAX_ENDPOINT_MAP_ENTRIES) {
        errors.push(`${prefix}: too many extraBody fields (max ${MAX_ENDPOINT_MAP_ENTRIES})`);
      }
      for (const [name] of entries) {
        const lower = name.toLowerCase();
        if (
          RESERVED_EXTRA_BODY_KEYS.has(lower) ||
          lower === '__proto__' ||
          lower === 'constructor' ||
          lower === 'prototype'
        ) {
          errors.push(`${prefix}: extraBody field ${name} is reserved`);
        }
      }
      let serialized: string | undefined;
      try {
        serialized = JSON.stringify(settings.extraBody);
      } catch {
        errors.push(`${prefix}: extraBody must be JSON serializable`);
      }
      if (serialized !== undefined && serialized.length > MAX_EXTRA_BODY_CHARS) {
        errors.push(`${prefix}: extraBody is too large (max ${MAX_EXTRA_BODY_CHARS} chars)`);
      }
    }
  }

  return errors;
}

export function sameModelRef(
  left: Pick<ModelRef, 'providerId' | 'modelId'> | null | undefined,
  right: Pick<ModelRef, 'providerId' | 'modelId'> | null | undefined,
): boolean {
  if (left === null || left === undefined || right === null || right === undefined) {
    return false;
  }
  return left.providerId === right.providerId && left.modelId === right.modelId;
}

export function candidateProtocols(
  provider: CatalogProvider,
  model: ProviderModel,
): Protocol[] {
  const endpointProtocols = provider.endpoints.map((endpoint) => endpoint.protocol);
  if (model.bindings.length === 0) {
    return endpointProtocols;
  }
  const bindingProtocols = model.bindings.map((binding) => binding.protocol);
  return endpointProtocols.filter((protocol) => bindingProtocols.includes(protocol));
}

export function bindingForProtocol(
  model: ProviderModel,
  protocol: Protocol,
): { upstreamModelId?: string; capabilities?: Partial<ModelCapabilities> } | null {
  return model.bindings.find((binding) => binding.protocol === protocol) ?? null;
}

export function effectiveUpstreamModelId(
  model: ProviderModel,
  protocol: Protocol,
): string {
  const binding = bindingForProtocol(model, protocol);
  return binding?.upstreamModelId ?? model.upstreamModelId;
}

export function effectiveCapabilities(
  model: ProviderModel,
  protocol: Protocol,
): ModelCapabilities {
  const binding = bindingForProtocol(model, protocol);
  return mergeCapabilities(model.capabilities, binding?.capabilities);
}

export function agentProfile(
  agentId: string,
  inboundProtocol: Protocol,
  options: Partial<
    Pick<
      AgentModelProfile,
      | 'requiresToolCalling'
      | 'minContextWindow'
      | 'supportsModelSwitch'
      | 'switchMode'
      | 'gatewayRouting'
      | 'officialProviderId'
      | 'nativeAuth'
      | 'nativeModelIds'
    >
  > = {},
): AgentModelProfile {
  return {
    agentId,
    inboundProtocol,
    requiresToolCalling: options.requiresToolCalling ?? true,
    minContextWindow: options.minContextWindow ?? 8_000,
    supportsModelSwitch: options.supportsModelSwitch ?? true,
    switchMode: options.switchMode ?? 'perTurn',
    // Callers that compute availability for real sessions must pass the
    // adapter/environment capability explicitly; the helper default keeps
    // pure domain tests concise.
    gatewayRouting: options.gatewayRouting ?? true,
    ...(options.officialProviderId === undefined
      ? {}
      : { officialProviderId: options.officialProviderId }),
    // Unknown login state stays fail-open; only an explicit unauthenticated
    // result blocks official native models.
    nativeAuth: options.nativeAuth ?? 'unknown',
    ...(options.nativeModelIds === undefined
      ? {}
      : { nativeModelIds: options.nativeModelIds }),
  };
}

export function nearestLowerEffort(
  requested: EffortLevel,
  levels: readonly EffortLevel[],
): EffortLevel {
  const order: readonly EffortLevel[] = EFFORT_LEVELS;
  const supported = order.filter((level) => levels.includes(level));
  if (supported.length === 0) return requested;
  if (supported.includes(requested)) return requested;
  const requestedIndex = order.indexOf(requested);
  for (let index = requestedIndex; index >= 0; index -= 1) {
    const candidate = order[index];
    if (candidate !== undefined && supported.includes(candidate)) return candidate;
  }
  const first = supported[0];
  return first ?? requested;
}

export function validateCustomProvider(provider: CustomProvider): string[] {
  const errors: string[] = [];
  if (BUILTIN_PROVIDERS.some((builtin) => builtin.providerId === provider.providerId)) {
    errors.push(`provider id is reserved for builtin provider: ${provider.providerId}`);
  }
  if (provider.name.trim().length === 0) errors.push('provider name is required');
  if (provider.endpoints.length === 0) errors.push('at least one endpoint is required');
  const hasProviderKey =
    provider.keyRef !== undefined && provider.keyRef.trim().length > 0;
  const protocols = new Set<Protocol>();
  for (const endpoint of provider.endpoints) {
    if (protocols.has(endpoint.protocol)) {
      errors.push(`duplicate endpoint protocol: ${endpoint.protocol}`);
    }
    protocols.add(endpoint.protocol);
    if (endpoint.baseUrl.trim().length === 0) {
      errors.push(`endpoint ${endpoint.protocol} is missing baseUrl`);
    } else {
      try {
        const url = new URL(endpoint.baseUrl);
        if (url.protocol !== 'http:' && url.protocol !== 'https:') {
          errors.push(`endpoint ${endpoint.protocol} baseUrl must be http(s)`);
        }
      } catch {
        errors.push(`endpoint ${endpoint.protocol} baseUrl is invalid`);
      }
    }
    errors.push(...validateEndpointSettings(endpoint, `endpoint ${endpoint.protocol}`));
    if (endpointRequiresCredential(endpoint)) {
      const hasEndpointKey =
        endpoint.keyRef !== undefined && endpoint.keyRef.trim().length > 0;
      if (!hasEndpointKey && !hasProviderKey) {
        errors.push(`endpoint ${endpoint.protocol} requires a credential`);
      }
    }
  }
  if (provider.endpoints.length > 1) {
    for (const model of provider.models) {
      if (model.bindings.length === 0) {
        errors.push(`model ${model.modelId} requires explicit protocol bindings`);
      }
    }
  }
  for (const model of provider.models) {
    for (const binding of model.bindings) {
      if (!protocols.has(binding.protocol)) {
        errors.push(
          `model ${model.modelId} binds unknown endpoint protocol ${binding.protocol}`,
        );
      }
    }
  }
  if (provider.defaultModelId !== undefined) {
    const defaultModel = provider.models.find(
      (model) => model.modelId === provider.defaultModelId,
    );
    if (defaultModel === undefined) {
      errors.push(`defaultModelId ${provider.defaultModelId} is not a model in this provider`);
    } else if (
      provider.defaultEffort !== undefined &&
      !defaultModel.capabilities.effortLevels.includes(provider.defaultEffort)
    ) {
      errors.push(
        `defaultEffort ${provider.defaultEffort} is not supported by model ${defaultModel.modelId}`,
      );
    }
  } else if (provider.defaultEffort !== undefined) {
    errors.push('defaultEffort requires defaultModelId');
  }
  return errors;
}

export function normalizeCustomProvider(provider: CustomProvider): CustomProvider {
  const endpoints = provider.endpoints.map((endpoint) => ({
    ...endpoint,
    baseUrl: stripTrailingSlash(endpoint.baseUrl),
  }));
  const models = provider.models.map((model) => ({
    ...model,
    bindings:
      model.bindings.length === 0 && endpoints.length === 1 && endpoints[0] !== undefined
        ? [{ protocol: endpoints[0].protocol }]
        : model.bindings,
  }));
  return { ...provider, endpoints, models };
}
