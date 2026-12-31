import type {
  CustomProvider,
  EffortLevel,
  OfficialSubscription,
  Protocol as ProtoProtocol,
  ProviderOauthStatus,
} from '@agentgo/proto/daemon';
import type { UseProviderUsageResult } from './usage/use-provider-usage.js';

/** Usage data shared by the Providers list pane and detail page. */
export type ProviderUsageView = Pick<
  UseProviderUsageResult,
  'providerUsages' | 'officialUsages' | 'loading' | 'refreshOne'
>;

/** Shared selection state for the Providers list pane and detail page. */
export interface ProvidersViewState {
  providers: readonly CustomProvider[];
  officialSubscriptions: readonly OfficialSubscription[];
  providerId: string | null;
  officialAgentId: string | null;
}

export interface ProviderEndpointValue {
  protocol: ProtoProtocol;
  baseUrl: string;
  authStyle?: string;
  authHeader?: string;
  headers?: Record<string, string>;
  query?: Record<string, string>;
  extraBodyJson?: string;
  allowLoopback?: boolean;
}

export interface ProviderModelValue {
  modelId: string;
  upstreamModelId: string;
  capabilities?: {
    toolCalling: boolean;
    vision: boolean;
    reasoning: boolean;
    contextWindow: bigint;
    effortLevels: EffortLevel[];
  };
  bindings: Array<{ protocol: ProtoProtocol; upstreamModelId: string }>;
}

export interface ProviderOAuthFlow {
  loginId: string;
  userCode: string;
  verificationUri: string;
  expiresAt: number;
  intervalSeconds: number;
}

export interface ProviderOAuthPollResult {
  status: ProviderOauthStatus;
  credentialRef: string;
  intervalSeconds: number;
}

export interface ProviderDialogValue {
  providerId?: string;
  name: string;
  apiKey: string;
  credentialRef?: string;
  presetId: string;
  regionId: string;
  category: string;
  endpoints: ProviderEndpointValue[];
  models: ProviderModelValue[];
  /** 所选预设的默认模型；为空表示未配置。 */
  defaultModelId: string;
  /** 所选预设的默认思考强度；未配置时为 UNSPECIFIED。 */
  defaultEffort: EffortLevel;
}
