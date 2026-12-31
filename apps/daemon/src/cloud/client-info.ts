import { release } from 'node:os';
import type { ServerClientInfo } from '@agentgo/client/server';
import { DAEMON_VERSION } from '../version.js';

/** Daemon 调用服务端时上报的客户端元数据；仅用于请求日志观测。 */
export function daemonClientInfo(
  platform: string = process.platform,
  osVersion: string = release(),
): ServerClientInfo {
  return {
    name: 'daemon',
    version: DAEMON_VERSION,
    os: platform,
    osVersion,
  };
}
