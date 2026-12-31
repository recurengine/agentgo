export type Protocol = 'anthropic_messages' | 'openai_chat' | 'openai_responses' | 'gemini_generate_content';

export type Route = 'native' | 'gateway';

export const EFFORT_LEVELS = [
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
  'ultra',
  'persistent',
] as const;

export type EffortLevel = (typeof EFFORT_LEVELS)[number];

export type CredentialSource = 'subscription' | 'apiKey' | 'gatewayToken' | 'none';

export type AuthStyle = 'x-api-key' | 'bearer' | 'x-goog-api-key' | 'header' | 'none';

export type AvailabilityState = 'available' | 'degraded' | 'unavailable';

/**
 * Native login state of the Agent CLI behind an official provider.
 * `unknown` means the state could not be determined; it must not be
 * treated as unauthenticated.
 */
export type NativeAuthStatus = 'authenticated' | 'unauthenticated' | 'unknown';

export type AvailabilityReason =
  | 'agent_not_installed'
  | 'agent_not_authenticated'
  | 'agent_no_endpoint_override'
  | 'agent_no_model_switch'
  | 'credential_missing'
  | 'credential_expired'
  | 'gateway_protocol_unsupported'
  | 'gateway_unsupported'
  | 'provider_endpoint_missing'
  | 'model_no_tool_calling'
  | 'model_context_too_small'
  | 'model_retired'
  | 'provider_unreachable'
  | 'custom_capability_unknown'
  | 'subscription_machine_bound';

export interface ModelRef {
  providerId: string;
  modelId: string;
}

export interface ModelCapabilities {
  toolCalling: boolean;
  vision: boolean;
  reasoning: boolean;
  contextWindow: number;
  effortLevels: EffortLevel[];
}

export interface ProtocolBinding {
  protocol: Protocol;
  upstreamModelId?: string;
  capabilities?: Partial<ModelCapabilities>;
}

export interface ProviderEndpoint {
  protocol: Protocol;
  baseUrl: string;
  authStyle?: AuthStyle;
  /** Required when authStyle is `header`; names the header carrying the API key. */
  authHeader?: string;
  /** Static headers sent with every upstream request. */
  headers?: Record<string, string>;
  /** Static query parameters appended to every upstream URL. */
  query?: Record<string, string>;
  /** Extra top-level request body fields filled in when absent from the request. */
  extraBody?: Record<string, unknown>;
  /** Explicitly permit loopback targets for this endpoint (local runtimes). */
  allowLoopback?: boolean;
  keyRef?: string;
}

export interface ProviderModel {
  modelId: string;
  upstreamModelId: string;
  capabilities: ModelCapabilities;
  bindings: ProtocolBinding[];
  /**
   * Internal entries kept for legacy model refs (for example the `default`
   * sentinel). Hidden models resolve for availability but are never listed
   * in the model picker.
   */
  hidden?: boolean;
}

export type ProviderKind = 'builtin' | 'custom';

export interface CustomProvider {
  providerId: string;
  name: string;
  /** Provider-level credential; omitted when every endpoint is unauthenticated or uses endpoint keys. */
  keyRef?: string;
  endpoints: ProviderEndpoint[];
  models: ProviderModel[];
  presetId?: string;
  regionId?: string;
  category?: string;
  defaultModelId?: string;
  defaultEffort?: EffortLevel;
}

export interface CatalogProvider {
  providerId: string;
  name: string;
  kind: ProviderKind;
  keyRef?: string;
  endpoints: ProviderEndpoint[];
  models: ProviderModel[];
  presetId?: string;
  regionId?: string;
  category?: string;
  defaultModelId?: string;
  defaultEffort?: EffortLevel;
}

export interface AgentModelProfile {
  agentId: string;
  inboundProtocol: Protocol;
  requiresToolCalling: boolean;
  minContextWindow: number;
  supportsModelSwitch: boolean;
  switchMode: 'perTurn' | 'sessionControl' | 'restartResume' | 'unsupported';
  /** Whether this agent can route traffic through the gateway. */
  gatewayRouting: boolean;
  /** Builtin provider id that is official for this Agent, when mapped. */
  officialProviderId?: string;
  /** Native CLI login state; unknown must not be treated as unauthenticated. */
  nativeAuth?: NativeAuthStatus;
  /**
   * Model ids the CLI can select natively. Undefined means all; an array
   * restricts builtin native models (used by ACP CLIs that only honor the
   * default model).
   */
  nativeModelIds?: readonly string[];
}

export interface ModelAvailability {
  state: AvailabilityState;
  reasons: AvailabilityReason[];
  route: Route;
  credentialSource: CredentialSource;
  endpointProtocol?: Protocol;
  protocolPair?: string;
  effectiveEffortLevels: EffortLevel[];
  warnings: string[];
}

export interface DesiredModel {
  modelRef: ModelRef;
  effort: EffortLevel;
  source: 'user' | 'default' | 'migration' | 'agent_observed' | 'plan_approval';
  updatedAt: number;
}

export interface TurnSnapshot {
  turnId: string;
  modelRef: ModelRef;
  effort: EffortLevel;
  route: Route;
  /**
   * Agent execution mode frozen for this turn. This is an execution-policy
   * annotation; it does not participate in model availability resolution.
   */
  mode?: string;
  resolvedProtocol?: Protocol;
  resolvedUpstreamModelId?: string;
  agentVersion?: string;
  gatewayVersion?: string;
}

export interface SnapshotResolution {
  snapshot: TurnSnapshot;
  availability: ModelAvailability;
  adjustedEffort: boolean;
}
