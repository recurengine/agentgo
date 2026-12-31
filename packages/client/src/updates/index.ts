import { create } from '@bufbuild/protobuf';
import { createClient } from '@connectrpc/connect';
import { createGrpcWebTransport } from '@connectrpc/connect-web';
import {
  AppPlatform,
  AppUpdateService,
  CheckForcedUpdateRequestSchema,
  CheckUpdateRequestSchema,
  type AppUpdateTarget,
  type CheckForcedUpdateReply,
  type CheckForcedUpdateRequest,
  type CheckUpdateReply,
  type CheckUpdateRequest,
} from '@agentgo/proto/server';

export type UpdatePlatform = 'macos' | 'windows' | 'linux' | 'android' | 'ios';

export interface UpdateTarget {
  version: string;
  tag: string;
  arch: string;
  format: string;
  fileName: string;
  sizeBytes: number;
  sha256: string;
  downloadUrl: string;
  installUrl: string;
}

export interface ForcedUpdateCheck {
  required: boolean;
  latest: UpdateTarget | null;
}

export interface UpdateCheck {
  updateAvailable: boolean;
  latest: UpdateTarget | null;
}

/** 随启动升级检查发送的匿名客户端信息，用于服务端统计。 */
export interface UpdateClientProfile {
  installId: string;
  os: string;
  osVersion: string;
  /** 移动端已配对电脑 ID；桌面端不提供，空数组表示当前没有配对。 */
  computerIds?: readonly string[];
}

/** 构造升级检查请求所需的客户端信息，不包含服务端地址。 */
export interface UpdateRequestOptions {
  platform: UpdatePlatform;
  arch: string;
  format: string;
  currentVersion: string;
}

export interface CheckUpdateOptions extends UpdateRequestOptions {
  baseUrl: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
  /** 仅在强制升级检查时随请求头发送。 */
  profile?: UpdateClientProfile;
}

export interface UpdateCallOptions {
  baseUrl: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

/** 启动升级检查的匿名信息请求头；与官网服务端约定。 */
export const UPDATE_CLIENT_HEADERS = {
  deviceId: 'x-device-id',
  os: 'x-os',
  osVersion: 'x-os-version',
  computerIds: 'x-computer-ids',
} as const;

export type UpdateStatus =
  | 'idle'
  | 'checking'
  | 'up-to-date'
  | 'available'
  | 'downloading'
  | 'verifying'
  | 'installing'
  | 'error';

export interface UpdateState {
  currentVersion: string;
  status: UpdateStatus;
  required: boolean;
  latest: UpdateTarget | null;
  progress: number | null;
  error: string | null;
}

const platformValues: Record<UpdatePlatform, AppPlatform> = {
  macos: AppPlatform.MACOS,
  windows: AppPlatform.WINDOWS,
  linux: AppPlatform.LINUX,
  android: AppPlatform.ANDROID,
  ios: AppPlatform.IOS,
};

export function initialUpdateState(currentVersion: string): UpdateState {
  return {
    currentVersion,
    status: 'idle',
    required: false,
    latest: null,
    progress: null,
    error: null,
  };
}

function createUpdateClient(options: UpdateCallOptions) {
  const baseUrl = options.baseUrl.trim().replace(/\/+$/, '');
  if (baseUrl === '') throw new Error('update service URL is required');
  const transport = createGrpcWebTransport({
    baseUrl,
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
  });
  return createClient(AppUpdateService, transport);
}

function requestFields(options: UpdateRequestOptions) {
  if (options.currentVersion.trim() === '') throw new Error('current version is required');
  return {
    platform: platformValues[options.platform],
    arch: options.arch,
    format: options.format,
    currentVersion: options.currentVersion,
  };
}

export function buildForcedUpdateRequest(
  options: UpdateRequestOptions,
): CheckForcedUpdateRequest {
  return create(CheckForcedUpdateRequestSchema, requestFields(options));
}

export function buildUpdateRequest(options: UpdateRequestOptions): CheckUpdateRequest {
  return create(CheckUpdateRequestSchema, requestFields(options));
}

/** 把匿名客户端信息转为启动升级检查请求头；必需字段缺失时返回 undefined。 */
export function buildForcedUpdateHeaders(
  profile: UpdateClientProfile | undefined,
): Record<string, string> | undefined {
  if (profile === undefined) return undefined;
  const installId = profile.installId.trim();
  const os = profile.os.trim();
  const osVersion = profile.osVersion.trim();
  if (installId === '' || os === '' || osVersion === '') return undefined;
  return {
    [UPDATE_CLIENT_HEADERS.deviceId]: installId,
    [UPDATE_CLIENT_HEADERS.os]: os,
    [UPDATE_CLIENT_HEADERS.osVersion]: osVersion,
    ...(profile.computerIds === undefined
      ? {}
      : { [UPDATE_CLIENT_HEADERS.computerIds]: profile.computerIds.join(',') }),
  };
}

/** 调用服务端的强制升级检查，返回原始 reply。 */
export function callForcedUpdate(
  request: CheckForcedUpdateRequest,
  options: UpdateCallOptions & { profile?: UpdateClientProfile },
): Promise<CheckForcedUpdateReply> {
  const client = createUpdateClient(options);
  const headers = buildForcedUpdateHeaders(options.profile);
  return client.checkForcedUpdate(request, {
    timeoutMs: options.timeoutMs ?? 10_000,
    ...(headers === undefined ? {} : { headers }),
  });
}

/** 调用服务端的检查更新，返回原始 reply。 */
export function callUpdate(
  request: CheckUpdateRequest,
  options: UpdateCallOptions,
): Promise<CheckUpdateReply> {
  const client = createUpdateClient(options);
  return client.checkUpdate(request, { timeoutMs: options.timeoutMs ?? 10_000 });
}

/** 应用启动时检查是否必须升级。 */
export function checkForcedUpdate(options: CheckUpdateOptions): Promise<ForcedUpdateCheck> {
  return callForcedUpdate(buildForcedUpdateRequest(options), options).then(
    mapForcedCheckResponse,
  );
}

/** 用户打开设置升级页面或点击检查更新时调用。 */
export function checkUpdate(options: CheckUpdateOptions): Promise<UpdateCheck> {
  return callUpdate(buildUpdateRequest(options), options).then(mapUpdateCheckResponse);
}

function mapTarget(target: AppUpdateTarget): UpdateTarget {
  return {
    version: target.version,
    tag: target.tag,
    arch: target.arch,
    format: target.format,
    fileName: target.fileName,
    sizeBytes: Number(target.sizeBytes),
    sha256: target.sha256,
    downloadUrl: target.downloadUrl,
    installUrl: target.installUrl,
  };
}

export function mapForcedCheckResponse(response: CheckForcedUpdateReply): ForcedUpdateCheck {
  return {
    required: response.required,
    latest: response.latest === undefined ? null : mapTarget(response.latest),
  };
}

export function mapUpdateCheckResponse(response: CheckUpdateReply): UpdateCheck {
  return {
    updateAvailable: response.updateAvailable,
    latest: response.latest === undefined ? null : mapTarget(response.latest),
  };
}

export function beginCheck(state: UpdateState): UpdateState {
  return { ...state, status: 'checking', error: null };
}

export function applyForcedCheckResult(state: UpdateState, result: ForcedUpdateCheck): UpdateState {
  if (result.required && result.latest !== null) {
    return {
      ...state,
      status: 'available',
      required: true,
      latest: result.latest,
      progress: null,
      error: null,
    };
  }
  const keepManual =
    !state.required &&
    state.latest !== null &&
    (state.status === 'available' || state.status === 'up-to-date');
  return {
    ...state,
    status: keepManual ? state.status : 'up-to-date',
    required: false,
    latest: keepManual ? state.latest : null,
    progress: null,
    error: null,
  };
}

export function applyUpdateCheckResult(state: UpdateState, result: UpdateCheck): UpdateState {
  return {
    ...state,
    status: result.updateAvailable ? 'available' : 'up-to-date',
    latest: result.latest,
    progress: null,
    error: null,
  };
}

export function applyCheckFailure(state: UpdateState, message: string): UpdateState {
  return { ...state, status: 'error', error: message, progress: null };
}

export function startDownload(state: UpdateState): UpdateState {
  return { ...state, status: 'downloading', progress: 0, error: null };
}

export function updateDownloadProgress(state: UpdateState, progress: number): UpdateState {
  const clamped = Math.max(0, Math.min(1, progress));
  return { ...state, status: 'downloading', progress: clamped };
}

export function startVerifying(state: UpdateState): UpdateState {
  return { ...state, status: 'verifying', progress: null };
}

export function startInstalling(state: UpdateState): UpdateState {
  return { ...state, status: 'installing', progress: null };
}

export function failUpdate(state: UpdateState, message: string): UpdateState {
  return { ...state, status: 'error', error: message, progress: null };
}

/** 强制升级门禁只看服务端结果；升级中的失败不能解除门禁。 */
export function isUpdateRequired(state: UpdateState): boolean {
  return state.required && state.latest !== null;
}

export function isHttpsUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.host !== '' && url.username === '' && url.password === '';
  } catch {
    return false;
  }
}

/** 下载前校验服务端给出的目标，避免把安装包指向非 HTTPS 地址或缺少完整性的文件。 */
export function isValidDownloadTarget(target: UpdateTarget, platform: UpdatePlatform): boolean {
  if (platform === 'ios') return isHttpsUrl(target.installUrl);
  return (
    isHttpsUrl(target.downloadUrl) &&
    target.sizeBytes > 0 &&
    /^[0-9a-f]{64}$/.test(target.sha256)
  );
}
