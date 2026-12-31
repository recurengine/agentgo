import { Code } from '@connectrpc/connect';

/** Stable lowercase name for a Connect status code, used across wire boundaries. */
export function connectCodeName(code: Code): string {
  switch (code) {
    case Code.Canceled:
      return 'canceled';
    case Code.Unknown:
      return 'unknown';
    case Code.InvalidArgument:
      return 'invalid_argument';
    case Code.DeadlineExceeded:
      return 'deadline_exceeded';
    case Code.NotFound:
      return 'not_found';
    case Code.AlreadyExists:
      return 'already_exists';
    case Code.PermissionDenied:
      return 'permission_denied';
    case Code.ResourceExhausted:
      return 'resource_exhausted';
    case Code.FailedPrecondition:
      return 'failed_precondition';
    case Code.Aborted:
      return 'aborted';
    case Code.OutOfRange:
      return 'out_of_range';
    case Code.Unimplemented:
      return 'unimplemented';
    case Code.Internal:
      return 'internal';
    case Code.Unavailable:
      return 'unavailable';
    case Code.DataLoss:
      return 'data_loss';
    case Code.Unauthenticated:
      return 'unauthenticated';
    default:
      return 'unknown';
  }
}
