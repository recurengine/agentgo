import { Code, ConnectError, type Client } from '@connectrpc/connect';
import type {
  CheckServerHealthReply,
  CloudPollLoginReply,
  CloudService,
  CloudSession,
  SetServerConfigReply,
} from '@agentgo/proto/daemon';
import type {
  CreateLoginCredentialReply,
  CreateLoginCredentialRequest,
  GetProviderPresetsReply,
  GetProviderPresetsRequest,
  ListPairedDevicesReply,
  ListPairedDevicesRequest,
  LoginReply,
  LoginRequest,
  LogoutReply,
  PollLoginRequest,
  RevokeLoginCredentialReply,
  RevokeLoginCredentialRequest,
  RevokePairingReply,
  RevokePairingRequest,
} from '@agentgo/proto/server';

export interface DaemonCloudSession {
  loggedIn: boolean;
  user?: { id: string; email: string; name: string };
  serverUrl: string;
  offline: boolean;
  hasServerUrlPreference: boolean;
  /** 用户显式保存的地址；未保存时为空字符串。 */
  preferenceServerUrl: string;
}

export interface DaemonServerConfig {
  serverUrl: string;
  online: boolean;
  latency: number;
}

export interface DaemonCloudClient {
  getCloudSession(): Promise<DaemonCloudSession>;
  startLogin(request: Partial<LoginRequest>): Promise<LoginReply>;
  pollLogin(request: Partial<PollLoginRequest>): Promise<CloudPollLoginReply>;
  logout(): Promise<LogoutReply>;
  setServerConfig(
    serverUrl: string,
    options?: { savePreference?: boolean },
  ): Promise<DaemonServerConfig>;
  checkServerHealth(): Promise<{ online: boolean; latency: number }>;
  mobile: {
    createLoginCredential(
      request: Partial<CreateLoginCredentialRequest>,
    ): Promise<CreateLoginCredentialReply>;
    listPairedDevices(request: Partial<ListPairedDevicesRequest>): Promise<ListPairedDevicesReply>;
    revokePairing(request: Partial<RevokePairingRequest>): Promise<RevokePairingReply>;
    revokeLoginCredential(
      request: Partial<RevokeLoginCredentialRequest>,
    ): Promise<RevokeLoginCredentialReply>;
  };
  llm: {
    getProviderPresets(request: Partial<GetProviderPresetsRequest>): Promise<GetProviderPresetsReply>;
  };
}

/**
 * 把本地 CloudService 的 wrapper 消息解包成与服务端一致的调用形状。
 * 桌面端只依赖本接口，不接触服务端客户端或令牌。
 */
export function createCloudClient(client: Client<typeof CloudService>): DaemonCloudClient {
  return {
    async getCloudSession() {
      const reply: CloudSession = await client.getCloudSession({});
      return {
        loggedIn: reply.loggedIn,
        ...(reply.user === undefined
          ? {}
          : {
              user: {
                id: String(reply.user.id),
                email: reply.user.email,
                name: reply.user.name,
              },
            }),
        serverUrl: reply.serverUrl,
        offline: reply.offline,
        hasServerUrlPreference: reply.hasServerUrlPreference,
        preferenceServerUrl: reply.preferenceServerUrl,
      };
    },
    async startLogin(request) {
      const reply = await client.startLogin({ request: request as LoginRequest });
      return unwrap(reply.reply, 'start login');
    },
    pollLogin(request) {
      return client.pollLogin({ request: request as PollLoginRequest });
    },
    async logout() {
      const reply = await client.logout({});
      return reply.reply ?? ({} as LogoutReply);
    },
    async setServerConfig(serverUrl, options) {
      const reply: SetServerConfigReply = await client.setServerConfig({
        serverUrl,
        savePreference: options?.savePreference === true,
      });
      return {
        serverUrl: reply.serverUrl,
        online: reply.online,
        latency: Number(reply.latency),
      };
    },
    async checkServerHealth() {
      const reply: CheckServerHealthReply = await client.checkServerHealth({});
      return { online: reply.online, latency: Number(reply.latency) };
    },
    mobile: {
      createLoginCredential(request) {
        return invoke('create login credential', () =>
          client.createLoginCredential({ request: request as CreateLoginCredentialRequest }),
        );
      },
      listPairedDevices(request) {
        return invoke('list paired devices', () =>
          client.listPairedDevices({ request: request as ListPairedDevicesRequest }),
        );
      },
      revokePairing(request) {
        return invoke('revoke pairing', () =>
          client.revokePairing({ request: request as RevokePairingRequest }),
        );
      },
      revokeLoginCredential(request) {
        return invoke('revoke login credential', () =>
          client.revokeLoginCredential({ request: request as RevokeLoginCredentialRequest }),
        );
      },
    },
    llm: {
      getProviderPresets(request) {
        return invoke('provider presets', () =>
          client.getProviderPresets({ request: request as GetProviderPresetsRequest }),
        );
      },
    },
  };
}

async function invoke<T>(
  operation: string,
  call: () => Promise<{ reply?: unknown }>,
): Promise<T> {
  return unwrap((await call()).reply as T | undefined, operation);
}

function unwrap<T>(value: T | undefined, operation: string): T {
  if (value === undefined) {
    throw new ConnectError(`${operation} returned no data`, Code.Internal);
  }
  return value;
}
