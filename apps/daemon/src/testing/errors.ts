import { ConnectError } from '@connectrpc/connect';
import { DaemonErrorDetailSchema } from '@agentgo/proto/daemon';
import type { DaemonErrorCode } from '@agentgo/proto/daemon';
import { expect } from 'vitest';

/** daemonBusinessCode 返回 Connect 错误详情中的 daemon 五位业务码。 */
export function daemonBusinessCode(error: unknown): DaemonErrorCode | undefined {
  if (!(error instanceof ConnectError)) return undefined;
  return error.findDetails(DaemonErrorDetailSchema)[0]?.code;
}

/** expectDaemonBusinessCode 断言 promise 以指定 daemon 业务码失败。 */
export async function expectDaemonBusinessCode(
  promise: Promise<unknown>,
  code: DaemonErrorCode,
): Promise<ConnectError> {
  let error: unknown;
  try {
    await promise;
  } catch (caught) {
    error = caught;
    expect(error).toBeInstanceOf(ConnectError);
    expect(daemonBusinessCode(error)).toBe(code);
    return error as ConnectError;
  }
  throw new Error(`expected connect error with business code ${code}, but call resolved`);
}
