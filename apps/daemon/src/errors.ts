import { DaemonErrorCode } from '@agentgo/proto/daemon';

export type DaemonErrorKind = 'not_found' | 'failed_precondition' | 'invalid_argument' | 'internal';

export class DaemonError extends Error {
  constructor(
    readonly code: DaemonErrorKind,
    message: string,
  ) {
    super(message);
    this.name = 'DaemonError';
  }
}

/** A live subscription was disconnected because its consumer fell behind. */
export class LiveSubscriptionLaggedError extends Error {
  constructor() {
    super('live subscription fell behind');
    this.name = 'LiveSubscriptionLaggedError';
  }
}

/** daemonErrorCode 把内部错误类别映射为五位业务码。 */
export function daemonErrorCode(kind: DaemonErrorKind): DaemonErrorCode {
  switch (kind) {
    case 'invalid_argument':
      return DaemonErrorCode.INVALID_ARGUMENT;
    case 'not_found':
      return DaemonErrorCode.NOT_FOUND;
    case 'failed_precondition':
      return DaemonErrorCode.FAILED_PRECONDITION;
    case 'internal':
      return DaemonErrorCode.INTERNAL;
  }
}
