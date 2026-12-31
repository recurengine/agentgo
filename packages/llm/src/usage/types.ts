export type BuiltinUsageAdapterId =
  | 'deepseek-balance'
  | 'stepfun-balance'
  | 'siliconflow-cn-balance'
  | 'siliconflow-global-balance'
  | 'openrouter-balance'
  | 'novita-balance'
  | 'mimo-balance'
  | 'zhipu-balance'
  | 'moonshot-cn-balance'
  | 'moonshot-global-balance'
  | 'kimi-coding'
  | 'zhipu-plan'
  | 'zhipu-team-plan'
  | 'minimax-cn-plan'
  | 'minimax-global-plan'
  | 'zenmux-plan'
  | 'opencode-go'
  | 'command-code-plan'
  | 'ollama-cloud'
  | 'mimo-token-plan'
  | 'volcengine-plan';

/** 内置适配器 ID 或目录下发的规则 ID。 */
export type UsageAdapterId = BuiltinUsageAdapterId | (string & {});

export type UsageState = 'available' | 'unavailable' | 'unsupported';

export type UsageReason =
  | 'credential_missing'
  | 'credential_expired'
  | 'not_subscribed'
  | 'unauthorized'
  | 'forbidden'
  | 'rate_limited'
  | 'upstream_error'
  | 'unreachable'
  | 'timeout'
  | 'malformed_response'
  | 'disabled'
  | 'unsupported_provider'
  | 'agent_not_authenticated'
  | 'not_subscription_login';

export interface UsageAmount {
  id: string;
  label: string;
  unit: string;
  total?: string;
  granted?: string;
  toppedUp?: string;
  used?: string;
}

export interface UsageWindow {
  id: string;
  label: string;
  /** 已用百分比 0-100；展示层计算剩余。 */
  usedPercent: number;
  resetsAt?: number;
  status: 'ok' | 'rate_limited';
  usedValueUsd?: string;
  maxValueUsd?: string;
}

export interface UsageReport {
  state: UsageState;
  reason?: UsageReason;
  planName?: string;
  amounts: UsageAmount[];
  windows: UsageWindow[];
}

export interface UsageQueryContext {
  /** 供应商 API Key 或官方订阅 access token。 */
  apiKey: string;
  /** 供应商端点 origin（scheme://host[:port]），或配置覆盖值。 */
  baseUrl: string;
  presetId?: string;
  variant?: 'personal' | 'team';
  organizationId?: string;
  projectId?: string;
  extraCredentials?: { accessKeyId: string; secretAccessKey: string };
  /** 当前时间，便于签名与重置时间做确定性测试。 */
  now: number;
}

export interface UsageHttpRequest {
  url: string;
  method: 'GET' | 'POST';
  headers: Record<string, string>;
  body?: string;
}

export interface UsageHttpResponse {
  status: number;
  text: string;
}

export type UsageHttp = (request: UsageHttpRequest) => Promise<UsageHttpResponse>;

export interface UsageAdapter {
  id: UsageAdapterId;
  label: string;
  /** 是否使用配置/供应商 Base URL；固定官方域名适配器忽略覆盖值。 */
  usesBaseUrl: boolean;
  query(ctx: UsageQueryContext, http: UsageHttp): Promise<UsageReport>;
}

export interface UsageDetectInput {
  presetId?: string;
  /** 已按 openai_chat → anthropic_messages → 首个端点选好的 baseUrl。 */
  baseUrl: string;
}

export interface DetectedUsageAdapter {
  adapterId: UsageAdapterId;
  variant?: 'personal' | 'team';
}

export class UsageFailure extends Error {
  constructor(readonly reason: UsageReason, message?: string) {
    super(message ?? reason);
    this.name = 'UsageFailure';
  }
}

export class UsageTransportError extends Error {
  constructor(
    readonly reason: 'timeout' | 'unreachable',
    message?: string,
  ) {
    super(message ?? reason);
    this.name = 'UsageTransportError';
  }
}

export function availableReport(report: {
  planName?: string;
  amounts: UsageAmount[];
  windows: UsageWindow[];
}): UsageReport {
  return { state: 'available', ...report };
}
