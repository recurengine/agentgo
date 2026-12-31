import { describe, expect, it } from 'vitest';
import { Code, ConnectError } from '@connectrpc/connect';
import { DaemonErrorCode } from '@agentgo/proto/daemon';
import { DaemonError } from '../errors.js';
import { relayError } from './errors.js';

describe('relayError', () => {
  it('maps DaemonError kinds to daemon business codes', () => {
    expect(relayError(new DaemonError('not_found', 'project not found'))).toEqual({
      message: 'project not found',
      code: DaemonErrorCode.NOT_FOUND,
    });
    expect(relayError(new DaemonError('invalid_argument', 'bad input')).code).toBe(
      DaemonErrorCode.INVALID_ARGUMENT,
    );
    expect(relayError(new DaemonError('failed_precondition', 'not ready')).code).toBe(
      DaemonErrorCode.FAILED_PRECONDITION,
    );
    expect(relayError(new DaemonError('internal', 'boom')).code).toBe(
      DaemonErrorCode.INTERNAL,
    );
  });

  it('maps connect semantic codes to daemon business codes', () => {
    expect(relayError(new ConnectError('bad', Code.InvalidArgument)).code).toBe(
      DaemonErrorCode.INVALID_ARGUMENT,
    );
    expect(relayError(new ConnectError('missing', Code.NotFound)).code).toBe(
      DaemonErrorCode.NOT_FOUND,
    );
    expect(relayError(new ConnectError('state', Code.FailedPrecondition)).code).toBe(
      DaemonErrorCode.FAILED_PRECONDITION,
    );
    expect(relayError(new ConnectError('down', Code.Unavailable)).code).toBe(
      DaemonErrorCode.INTERNAL,
    );
  });

  it('falls back to internal for unknown errors', () => {
    expect(relayError(new Error('boom'))).toEqual({
      message: 'boom',
      code: DaemonErrorCode.INTERNAL,
    });
    expect(relayError('oops')).toEqual({
      message: 'mobile request failed',
      code: DaemonErrorCode.INTERNAL,
    });
  });
});
