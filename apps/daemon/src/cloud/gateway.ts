import { Code, ConnectError } from '@connectrpc/connect';
import type {
  CheckForcedUpdateRequest,
  CheckServerHealthRequest,
  CheckUpdateRequest,
  CreateLoginCredentialRequest,
  GetCloudSessionRequest,
  GetProviderPresetsRequest,
  ListPairedDevicesRequest,
  LogoutRequest,
  PollLoginRequest,
  RevokeLoginCredentialRequest,
  RevokePairingRequest,
  SetServerConfigRequest,
  StartLoginRequest,
} from '@agentgo/proto/daemon';
import type {
  CheckForcedUpdateReply as ServerCheckForcedUpdateReply,
  CheckForcedUpdateRequest as ServerCheckForcedUpdateRequest,
  CheckUpdateReply as ServerCheckUpdateReply,
  CheckUpdateRequest as ServerCheckUpdateRequest,
} from '@agentgo/proto/server';
import type { CloudSessionStore } from './session.js';
import { forward } from './forward.js';

/**
 * 本地 CloudService 的薄代理。
 * 服务端消息作为 wrapper 的 request/reply 字段；本类只负责解包、调用云会话并重新包装。
 */
export interface CloudGatewayHooks {
  /** 登出清除云会话前执行；用于撤销本机手机配对。 */
  beforeLogout?(): Promise<void>;
  /** 调用升级服务检查是否必须升级；Daemon 在请求头补充设备信息。 */
  checkForcedUpdate?(
    request: ServerCheckForcedUpdateRequest,
  ): Promise<ServerCheckForcedUpdateReply>;
  /** 调用升级服务检查可升级版本。 */
  checkUpdate?(request: ServerCheckUpdateRequest): Promise<ServerCheckUpdateReply>;
}

export class CloudGateway {
  constructor(
    private readonly session: CloudSessionStore,
    private readonly hooks: CloudGatewayHooks = {},
  ) {}

  getCloudSession(_request: GetCloudSessionRequest) {
    return this.session.view();
  }

  async startLogin(request: StartLoginRequest) {
    if (request.request === undefined) {
      throw new ConnectError('login request is required', Code.InvalidArgument);
    }
    return { reply: await this.session.startLogin(request.request) };
  }

  async pollLogin(request: PollLoginRequest) {
    if (request.request === undefined) {
      throw new ConnectError('poll login request is required', Code.InvalidArgument);
    }
    return this.session.pollLogin(request.request.loginSessionId);
  }

  async logout(_request: LogoutRequest) {
    await this.hooks.beforeLogout?.();
    await this.session.logout();
    return { reply: {} };
  }

  async setServerConfig(request: SetServerConfigRequest) {
    const result = await this.session.setServerUrl(request.serverUrl, {
      savePreference: request.savePreference,
    });
    return { ...result, latency: BigInt(result.latency) };
  }

  async checkServerHealth(_request: CheckServerHealthRequest) {
    const result = await this.session.checkHealth();
    return { ...result, latency: BigInt(result.latency) };
  }

  async createLoginCredential(request: CreateLoginCredentialRequest) {
    return forward(
      this.session,
      (clients) => clients.mobile.createLoginCredential,
      request.request,
    );
  }

  async listPairedDevices(request: ListPairedDevicesRequest) {
    return forward(
      this.session,
      (clients) => clients.mobile.listPairedDevices,
      request.request,
    );
  }

  async revokePairing(request: RevokePairingRequest) {
    return forward(this.session, (clients) => clients.mobile.revokePairing, request.request);
  }

  async revokeLoginCredential(request: RevokeLoginCredentialRequest) {
    return forward(
      this.session,
      (clients) => clients.mobile.revokeLoginCredential,
      request.request,
    );
  }

  async checkForcedUpdate(request: CheckForcedUpdateRequest) {
    if (request.request === undefined) {
      throw new ConnectError('forced update request is required', Code.InvalidArgument);
    }
    if (this.hooks.checkForcedUpdate === undefined) {
      throw new ConnectError('app update check is unavailable', Code.FailedPrecondition);
    }
    return { reply: await this.hooks.checkForcedUpdate(request.request) };
  }

  async checkUpdate(request: CheckUpdateRequest) {
    if (request.request === undefined) {
      throw new ConnectError('update request is required', Code.InvalidArgument);
    }
    if (this.hooks.checkUpdate === undefined) {
      throw new ConnectError('app update check is unavailable', Code.FailedPrecondition);
    }
    return { reply: await this.hooks.checkUpdate(request.request) };
  }

  async getProviderPresets(request: GetProviderPresetsRequest) {
    return {
      reply: await this.session.clients().llm.getProviderPresets(request.request ?? {}),
    };
  }
}
