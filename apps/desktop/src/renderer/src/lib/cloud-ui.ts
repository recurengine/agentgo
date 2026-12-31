import type { DaemonClient, DaemonCloudClient } from '@agentgo/client/daemon';
import type { MessageInitShape } from '@bufbuild/protobuf';
import {
  type GetUserRequestSchema,
  type LoginReply,
  type LoginRequest,
  type LoginRequestSchema,
  type LoginStatus,
  type PollLoginRequest,
  type PollLoginRequestSchema,
} from '@agentgo/proto/server';

/**
 * 桌面端使用的服务端能力入口。
 * 生产环境由本机 Daemon 的 CloudService 适配；测试通过 createServer 注入 fake。
 * 该接口只包含服务端客户端的方法形状，桌面端不直接连接服务端。
 */
export interface CloudUi {
  auth: {
    login(request: MessageInitShape<typeof LoginRequestSchema>): Promise<LoginReply>;
    pollLogin(request: MessageInitShape<typeof PollLoginRequestSchema>): Promise<{
      status: LoginStatus;
      intervalSeconds: number;
    }>;
    logout(): Promise<unknown>;
    getUser(request: MessageInitShape<typeof GetUserRequestSchema>): Promise<{
      user?: { id: string; email: string; name: string } | undefined;
    }>;
  };
  mobile: DaemonCloudClient['mobile'];
  llm: DaemonCloudClient['llm'];
}

export function adaptDaemonCloud(client: DaemonClient): CloudUi {
  return {
    auth: {
      login: (request) => client.cloud.startLogin(request as LoginRequest),
      pollLogin: (request) => client.cloud.pollLogin(request as PollLoginRequest),
      logout: () => client.cloud.logout(),
      async getUser(_request) {
        const session = await client.cloud.getCloudSession();
        return {
          ...(session.user === undefined ? {} : { user: session.user }),
        };
      },
    },
    mobile: client.cloud.mobile,
    llm: client.cloud.llm,
  };
}
