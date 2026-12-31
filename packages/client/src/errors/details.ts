import { ConnectError } from '@connectrpc/connect';
import {
  DaemonErrorDetailSchema,
  type DaemonErrorDetail,
} from '@agentgo/proto/daemon';
import {
  ServerErrorDetailSchema,
  type ServerErrorDetail,
} from '@agentgo/proto/server';

/** serverError 返回服务端业务错误详情（五位码与可读消息）。 */
export function serverError(error: unknown): ServerErrorDetail | undefined {
  if (!(error instanceof ConnectError)) return undefined;
  try {
    return error.findDetails(ServerErrorDetailSchema)[0];
  } catch {
    return undefined;
  }
}

/** daemonError 返回 Daemon 业务错误详情（五位码与可读消息）。 */
export function daemonError(error: unknown): DaemonErrorDetail | undefined {
  if (!(error instanceof ConnectError)) return undefined;
  try {
    return error.findDetails(DaemonErrorDetailSchema)[0];
  } catch {
    return undefined;
  }
}
