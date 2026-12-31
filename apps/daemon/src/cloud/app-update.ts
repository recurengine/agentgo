import { release } from 'node:os';
import { callForcedUpdate, callUpdate } from '@agentgo/client/updates';
import type {
  CheckForcedUpdateReply,
  CheckForcedUpdateRequest,
  CheckUpdateReply,
  CheckUpdateRequest,
} from '@agentgo/proto/server';

export interface DaemonAppUpdateOptions {
  deviceId: () => string;
  /** 当前 Daemon 使用的应用服务地址；升级检查经同一地址转发。 */
  serverUrl: () => string;
  platform?: string;
  osVersion?: string;
  fetch?: typeof fetch;
}

export interface DaemonAppUpdateHooks {
  checkForcedUpdate(request: CheckForcedUpdateRequest): Promise<CheckForcedUpdateReply>;
  checkUpdate(request: CheckUpdateRequest): Promise<CheckUpdateReply>;
}

/** 代桌面端调用升级服务；强制升级检查附带本机安装标识与系统信息。 */
export function createDaemonAppUpdate(options: DaemonAppUpdateOptions): DaemonAppUpdateHooks {
  const platform = options.platform ?? process.platform;
  const osVersion = options.osVersion ?? release();
  const fetchOptions = options.fetch === undefined ? {} : { fetch: options.fetch };
  return {
    checkForcedUpdate(request) {
      return callForcedUpdate(request, {
        baseUrl: options.serverUrl(),
        ...fetchOptions,
        profile: { installId: options.deviceId(), os: platform, osVersion },
      });
    },
    checkUpdate(request) {
      return callUpdate(request, { baseUrl: options.serverUrl(), ...fetchOptions });
    },
  };
}
