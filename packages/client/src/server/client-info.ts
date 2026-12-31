import type { Interceptor } from '@connectrpc/connect';

/**
 * 服务端请求携带的客户端元数据。仅用于请求日志观测，服务端不得用于鉴权或业务判断。
 */
export interface ServerClientInfo {
  /** 客户端标识，如 mobile / daemon。 */
  name: string;
  /** 客户端版本。 */
  version: string;
  /** 操作系统标识，如 ios / android / darwin / win32 / linux。 */
  os: string;
  /** 操作系统版本。 */
  osVersion: string;
}

/** 客户端元数据请求头；服务端据此记录客户端、版本与操作系统。 */
export const SERVER_CLIENT_HEADERS = {
  name: 'x-client',
  version: 'x-version',
  os: 'x-os',
  osVersion: 'x-os-version',
} as const;

/** 给每个服务端 RPC 注入客户端元数据请求头。 */
export function clientInfoInterceptor(info: ServerClientInfo): Interceptor {
  return (next) => async (request) => {
    request.header.set(SERVER_CLIENT_HEADERS.name, info.name);
    request.header.set(SERVER_CLIENT_HEADERS.version, info.version);
    request.header.set(SERVER_CLIENT_HEADERS.os, info.os);
    request.header.set(SERVER_CLIENT_HEADERS.osVersion, info.osVersion);
    return next(request);
  };
}
