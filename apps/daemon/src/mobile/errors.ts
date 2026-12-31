import { Code, ConnectError } from '@connectrpc/connect';
import { DaemonErrorCode } from '@agentgo/proto/daemon';
import { DaemonError, daemonErrorCode } from '../errors.js';

/** 把中继失败转换为可读文本与 daemon 业务码；成功由调用方写入 0。 */
export function relayError(error: unknown): { message: string; code: DaemonErrorCode } {
  if (error instanceof DaemonError) {
    return { message: error.message, code: daemonErrorCode(error.code) };
  }
  if (error instanceof ConnectError) {
    return { message: error.message, code: connectErrorCode(error.code) };
  }
  return {
    message: error instanceof Error ? error.message : 'mobile request failed',
    code: DaemonErrorCode.INTERNAL,
  };
}

function connectErrorCode(code: Code): DaemonErrorCode {
  switch (code) {
    case Code.InvalidArgument:
      return DaemonErrorCode.INVALID_ARGUMENT;
    case Code.NotFound:
      return DaemonErrorCode.NOT_FOUND;
    case Code.FailedPrecondition:
      return DaemonErrorCode.FAILED_PRECONDITION;
    default:
      return DaemonErrorCode.INTERNAL;
  }
}
