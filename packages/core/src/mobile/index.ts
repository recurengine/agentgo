import type { EffortLevel, ModelRef, NativeAuthStatus } from '@agentgo/llm/model';
import type { AgentCommand, AgentCommandState } from '../agent-command/index.js';
import type { WorkspaceGitStatus } from '../projects/index.js';
import type { ProjectSessionPreferences, SessionLaunchSettings, SessionPreferenceValues } from '../session-preferences/index.js';

export type { AgentCommand, AgentCommandState } from '../agent-command/index.js';

/** Command catalog reply relayed from the Daemon to the mobile client. */
export interface MobileCommandList {
  commands: AgentCommand[];
  state: AgentCommandState;
  code?: string;
  detail?: string;
}

export type MobileSessionStatus = 'completed' | 'running' | 'pending' | 'ended';

/** 会话快照缺失运行时 Git 信息时保留上一次已知值。 */
export function mergeSessionGitInfo(
  previous: MobileSession | undefined,
  next: MobileSession,
): MobileSession {
  const gitStatus = next.gitStatus ?? previous?.gitStatus;
  const gitBranch = next.gitBranch ?? previous?.gitBranch;
  if (gitStatus === next.gitStatus && gitBranch === next.gitBranch) return next;
  return {
    ...next,
    ...(gitStatus === undefined ? {} : { gitStatus }),
    ...(gitBranch === undefined ? {} : { gitBranch }),
  };
}

export interface MobileSession {
  id: string;
  agentId: string;
  status: MobileSessionStatus;
  title: string;
  createdAt: number;
  updatedAt: number;
  lastUserMessageAt: number;
  desiredModel?: ModelRef;
  desiredEffort?: EffortLevel;
  desiredMode?: string;
  projectId?: string;
  projectPath?: string;
  lastSeq: number;
  nativeContext?: {
    agentId: string;
    route: string;
    state: string;
    coveredThroughSeq: number;
  };
  /** 工作区 Git 状态；无可展示状态时省略。 */
  gitStatus?: WorkspaceGitStatus;
  /** 工作区当前分支；detached HEAD、非 Git 或探测失败时省略。 */
  gitBranch?: string;
}

export interface MobileChange {
  path: string;
  status: string;
  additions: number;
  deletions: number;
  binary: boolean;
  truncated: boolean;
}

export interface MobileChangeDiff {
  path: string;
  diff: string;
  binary: boolean;
  truncated: boolean;
  revision: string;
  size?: number;
  sha256?: string;
  transfer?: boolean;
  /** 服务端配置的单文件传输上限；不可用时省略。 */
  transferMaxBytes?: number;
  error?: string;
}

export interface MobileWorkspaceFileContent {
  path: string;
  content: string;
  size: number;
  binary: boolean;
  truncated: boolean;
  sha256?: string;
  transfer?: boolean;
  /** 服务端配置的单文件传输上限；不可用时省略。 */
  transferMaxBytes?: number;
  error?: string;
}

export type MobileWorkspaceContentKind = 'file' | 'diff';

export interface MobileStagedWorkspaceContent {
  sha256: string;
  size: number;
  binary: boolean;
  /** 本次 stage 是否实际向文件存储发送了内容；Stat 命中时为 false。 */
  uploaded?: boolean;
  error?: string;
}

/** 预览缓存默认上限：2 GiB。 */
export const PREVIEW_CACHE_DEFAULT_MAX_BYTES = 2 * 1024 ** 3;

/** 移动端可选的预览缓存上限。 */
export const PREVIEW_CACHE_LIMIT_OPTIONS = [
  512 * 1024 ** 2,
  1 * 1024 ** 3,
  2 * 1024 ** 3,
  5 * 1024 ** 3,
] as const;

/** Daemon 加密上传的单块明文字节数。 */
export const WORKSPACE_TRANSFER_CHUNK_BYTES = 512 * 1024;

/** 手机下载密文的单块字节数。 */
export const WORKSPACE_DOWNLOAD_CHUNK_BYTES = 4 * 1024 ** 2;

/** 预签名下载 URL 过期后的最大重签次数。 */
export const WORKSPACE_PRESIGN_REFRESH_LIMIT = 2;

/** 上传阶段瞬时进度 live 事件类型；不写入 durable 事件流。 */
export const WORKSPACE_TRANSFER_PROGRESS_EVENT = 'workspace.transfer_progress';

/** 上传阶段瞬时进度载荷；received 与 total 均为密文字节。 */
export interface MobileWorkspaceTransferProgress {
  transferId: string;
  received: number;
  total: number;
}

/** 应用内文本预览最多渲染的字节数。 */
export const WORKSPACE_INLINE_PREVIEW_BYTES = 256 * 1024;

export interface MobileChangesResult {
  changes: MobileChange[];
  revision: string;
  unchanged: boolean;
  truncated: boolean;
  error?: string;
}

export interface MobileDirEntry {
  path: string;
  name: string;
  directory: boolean;
  size: number;
  updatedAt: number;
}

export interface MobileDirResult {
  entries: MobileDirEntry[];
  revision: string;
  unchanged: boolean;
  hasMore: boolean;
  nextAfter: string;
  error?: string;
}

export interface MobileFile {
  path: string;
  size: number;
  updatedAt: number;
}

export interface MobileEvent {
  seq: number;
  sessionId: string;
  turnId?: string;
  type: string;
  payloadJson: string;
  createdAt: number;
  rowKind?: 'line' | 'daemon';
  uuid?: string;
  parentUuid?: string;
  subpath?: string;
  isSidechain?: boolean;
  timestamp?: string;
  provider?: string;
}

/** Parameters for list_session_events; beforeSeq wins when both cursors are set. */
export interface MobileSessionEventsParams {
  afterSeq?: number;
  beforeSeq?: number;
  limit?: number;
}

/** One durable event page plus the session's last/first cursors at read time. */
export interface MobileSessionEventsPage {
  events: MobileEvent[];
  lastSeq: number;
  firstSeq: number;
}

/** Transient live-stream event; no cursor. */
export interface MobileLiveEvent {
  sessionId: string;
  turnId?: string;
  type: string;
  payloadJson: string;
  createdAt: number;
}

/** Relay frame direction. */
export type MobileFrameKind = 'request' | 'response' | 'push';

/** Relay push broadcast target role. */
export type MobileTargetRole = 'computer' | 'mobile';

/** Cleartext relay frame routing header. */
export interface MobileFrameRoute {
  kind: MobileFrameKind;
  sourceConnId?: string;
  targetRole?: MobileTargetRole;
  targetConnId?: string;
}

/** Durable event change notice; contains no event body. */
export interface MobileSessionEventsChanged {
  sessionId: string;
  lastSeq: number;
}

/** One session catalog change: a snapshot or a deletion tombstone. */
export type MobileSessionChange =
  | { kind: 'session'; changedAt: number; session: MobileSession }
  | { kind: 'deletion'; changedAt: number; sessionId: string; deletedAt: number };

/** Paginated session catalog changes. */
export interface MobileSessionChangesPage {
  changes: MobileSessionChange[];
  hasMore: boolean;
  nextUpdatedAt?: number;
  nextSessionId?: string;
  storeEpoch: string;
}

/** Mobile sends sync_subscriptions at this interval while it has intents. */
export const SUBSCRIPTION_RENEW_INTERVAL_MS = 20_000;
/** Daemon drops a connection's session subscriptions after this idle time. */
export const SUBSCRIPTION_TTL_MS = 60_000;
/** Daemon lease sweep interval. */
export const SUBSCRIPTION_SWEEP_INTERVAL_MS = 20_000;
/** Mobile on-disk session/event cache soft budget. */
export const SESSION_CACHE_MAX_BYTES = 1024 ** 3;

export interface MobileAgent {
  id: string;
  name: string;
  version: string;
  inboundProtocol: string;
  switchMode: string;
  toolCalling: boolean;
  vision: boolean;
  reasoning: boolean;
  modelSwitch: boolean;
  /** Whether the agent can accept messages during a running turn. */
  steering?: boolean;
  installed: boolean;
  latestVersion: string;
  executablePath: string;
  loginStatus: NativeAuthStatus;
  updateAvailable: boolean;
  isDefault: boolean;
  sessionCount: number;
  modes?: string[];
  nativeContext?: {
    supported: boolean;
    resume: boolean;
    export: string;
    seed: string;
    persistentHome: boolean;
  };
}

export interface MobileImportAgent {
  id: string;
  name: string;
  version: string;
  importable: boolean;
  unavailableReason?: string;
}

export interface MobileImportProject {
  key: string;
  name: string;
  path: string;
  sessionCount: number;
  updatedAt: number;
  registeredProjectId?: string;
  available: boolean;
}

export interface MobileImportSession {
  id: string;
  title: string;
  preview: string;
  createdAt: number;
  updatedAt: number;
  lastUserMessageAt: number;
  imported: boolean;
  importedSessionId?: string;
}

export interface MobileImportPage<T> {
  items: T[];
  hasMore: boolean;
  nextCursor?: string;
}

export type MobileAvailability =
  | 'available'
  | 'degraded'
  | 'unavailable';

export interface MobileModelAvailability {
  model: ModelRef;
  state: MobileAvailability;
  reasons: string[];
  route: string;
  effectiveEffortLevels: EffortLevel[];
  providerName?: string;
  providerOfficial?: boolean;
  vision?: boolean;
}

/** 供应商预设声明的默认模型与思考强度。 */
export interface MobileProviderModelDefaults {
  providerId: string;
  modelId: string;
  effort?: EffortLevel;
}

export interface MobileBranch {
  name: string;
  current: boolean;
}

export interface MobileWorktree {
  path: string;
  branch: string;
  current: boolean;
}

export type MobileSessionPreferenceValues = SessionPreferenceValues;
export type MobileSessionLaunchSettings = SessionLaunchSettings;
export type MobileProjectSessionPreferences = ProjectSessionPreferences;

export interface MobileProject {
  id: string;
  name: string;
  path: string;
  currentBranch: string;
  isGit: boolean;
  sessionCount: number;
  branchCount: number;
  worktreeCount: number;
  /** 用户最近在新建会话中选择该项目的时间；从未选择时缺失。 */
  lastSelectedAt?: number;
}

/** 添加项目时浏览到的一个子目录。 */
export interface MobileBrowseDir {
  name: string;
  path: string;
}

/** 添加项目面板的一级目录结果。 */
export interface MobileBrowseDirsResult {
  /** 实际浏览的绝对路径。 */
  path: string;
  /** 父目录绝对路径；根目录为空字符串。 */
  parent: string;
  /** 直接子目录，已按名称排序并过滤隐藏目录。 */
  dirs: MobileBrowseDir[];
  /** 读取失败原因；成功时不存在。 */
  error?: string;
}

export interface MobileProviderEndpoint {
  protocol: string;
  baseUrl: string;
}

export interface MobileProvider {
  providerId: string;
  name: string;
  /** 来源预设 ID；自定义供应商为空。 */
  presetId: string;
  endpoints: MobileProviderEndpoint[];
  models: string[];
}

/** Agent 官方订阅元数据；只用于模型页展示，不生成供应商或模型。 */
export interface MobileOfficialSubscription {
  agentId: string;
  agentName: string;
  providerName: string;
  installed: boolean;
  authenticated: boolean;
  subscriptionLogin: boolean;
  loginStatus: NativeAuthStatus;
  planName: string;
}

export interface MobileProvidersResult {
  providers: MobileProvider[];
  officialSubscriptions: MobileOfficialSubscription[];
}

/** 余量目标类型。 */
export type MobileProviderUsageRefKind = 'added_provider' | 'official_subscription';

export type MobileProviderUsageState = 'available' | 'unavailable' | 'unsupported';

export type MobileProviderUsageWindowStatus = 'ok' | 'rate_limited';

/** 余量查询目标。 */
export interface MobileProviderUsageRef {
  kind: MobileProviderUsageRefKind;
  id: string;
}

/** 余额或金额类余量；金额字段保留上游字符串精度，空字符串表示未提供。 */
export interface MobileProviderUsageAmount {
  id: string;
  label: string;
  unit: string;
  total: string;
  granted: string;
  toppedUp: string;
  used: string;
}

/** 额度窗口。 */
export interface MobileProviderUsageWindow {
  id: string;
  label: string;
  /** 已用百分比 0-100；展示层计算剩余。 */
  usedPercent: number;
  /** 重置时间；0 表示未知。 */
  resetsAt: number;
  status: MobileProviderUsageWindowStatus;
}

/** 归一化余量结果；状态字符串与 Daemon UsageReport 一致。 */
export interface MobileProviderUsage {
  ref: MobileProviderUsageRef;
  state: MobileProviderUsageState;
  reason: string;
  planName: string;
  amounts: MobileProviderUsageAmount[];
  windows: MobileProviderUsageWindow[];
  fetchedAt: number;
  stale: boolean;
  staleReason: string;
}

/** 已添加供应商与官方订阅余量列表。 */
export interface MobileUsagesResult {
  entries: MobileProviderUsage[];
}

/** 单个供应商余量结果。 */
export interface MobileProviderUsageResult {
  usage: MobileProviderUsage;
}

export interface MobileStorageSettings {
  /** 用量统计最大保存时间（月）；0 表示永久保留。 */
  usageRetentionMonths: number;
  /** 会话最大保存时间（月）；0 表示永久保留。 */
  sessionRetentionMonths: number;
}

export type MobileUsageGranularity = 'month' | 'day' | 'hour';

export interface MobileUsageFacet {
  id: string;
  name: string;
}

export interface MobileUsageBucket {
  start: number;
  inputCachedTokens: number;
  inputUncachedTokens: number;
  outputTokens: number;
  turnCount: number;
  modelRequestCount: number;
}

export interface MobileUsageTotals {
  inputCachedTokens: number;
  inputUncachedTokens: number;
  outputTokens: number;
  turnCount: number;
  modelRequestCount: number;
  turnsWithUsage: number;
}

export interface MobileUsageStatsResult {
  buckets: MobileUsageBucket[];
  totals: MobileUsageTotals;
  agents: MobileUsageFacet[];
  providers: MobileUsageFacet[];
  models: MobileUsageFacet[];
}

function parseHttpUrl(value: string): URL | null {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  return url.protocol === 'http:' || url.protocol === 'https:' ? url : null;
}

function normalizedHost(url: URL): string {
  return url.hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
}

function isLoopbackHost(host: string): boolean {
  return (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host === '::1' ||
    host === '0.0.0.0' ||
    /^127\./.test(host)
  );
}

/** URL 是否指向本机回环地址；这类地址在远端手机上不可达。 */
export function isLoopbackServiceUrl(value: string): boolean {
  const url = parseHttpUrl(value);
  return url !== null && isLoopbackHost(normalizedHost(url));
}

/** HTTP(S) URL 是否指向本机或私有网段服务。 */
export function isLocalServiceUrl(value: string): boolean {
  const url = parseHttpUrl(value);
  if (url === null) return false;
  const host = normalizedHost(url);
  if (isLoopbackHost(host)) return true;
  return (
    /^(10\.|192\.168\.)/.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    /^169\.254\./.test(host) ||
    host.startsWith('fe80:') ||
    /^f[cd][0-9a-f]{2}:/.test(host)
  );
}

/** Temporary, per-session AI recipient. Only the origin of a custom endpoint may cross the relay. */
export interface MobileAiRecipient {
  id: string;
  provider: string;
  model: string;
  origin: string;
  idle: boolean;
}

export type MobileAiAction =
  | 'start_turn'
  | 'steer_turn'
  | 'respond_permission'
  | 'respond_plan_approval'
  | 'set_session_model'
  | 'set_session_mode';

export type MobileMethod =
  | 'ping'
  | 'list_sessions'
  | 'get_session'
  | 'list_agents'
  | 'detect_agents'
  | 'list_models'
  | 'get_ai_recipient'
  | 'start_turn'
  | 'steer_turn'
  | 'stage_attachment_begin'
  | 'stage_attachment_chunk'
  | 'stage_attachment_commit'
  | 'stage_attachment_abort'
  | 'read_attachment'
  | 'interrupt_turn'
  | 'respond_permission'
  | 'respond_plan_approval'
  | 'set_session_model'
  | 'set_session_mode'
  | 'set_session_title'
  | 'set_session_agent'
  | 'delete_session'
  | 'list_projects'
  | 'record_project_selection'
  | 'get_project'
  | 'add_project'
  | 'browse_dirs'
  | 'list_project_sessions'
  | 'create_file_session'
  | 'create_project_session'
  | 'get_project_session_preferences'
  | 'set_project_session_default'
  | 'list_branches'
  | 'list_worktrees'
  | 'list_providers'
  | 'list_usages'
  | 'get_provider_usage'
  | 'get_changes'
  | 'list_dir'
  | 'get_change_diff'
  | 'read_workspace_file'
  | 'stage_workspace_content'
  | 'list_commands'
  | 'sync_subscriptions'
  | 'list_session_events'
  | 'list_session_changes'
  | 'get_storage_settings'
  | 'update_storage_settings'
  | 'get_usage_stats'
  | 'list_import_agents'
  | 'list_import_projects'
  | 'list_import_sessions'
  | 'import_session'
  | 'open_url_on_computer';

export interface MobileRequest {
  kind: 'request';
  id: string;
  method: MobileMethod;
  params: Record<string, unknown>;
}

export interface MobileResponse {
  kind: 'response';
  id: string;
  ok: boolean;
  result?: unknown;
  error?: string;
  /** 失败时的 daemon 业务码；ok=false 时存在，0 表示成功。 */
  errorCode?: number;
}

export type MobilePush =
  | { kind: 'live_event'; event: MobileLiveEvent }
  | { kind: 'session_events_changed'; sessionId: string; lastSeq: number }
  | { kind: 'sessions_changed' }
  | { kind: 'resubscribe_required' };
