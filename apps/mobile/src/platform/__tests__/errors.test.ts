import { Code, ConnectError } from '@connectrpc/connect';
import { create } from '@bufbuild/protobuf';
import { workspaceUnavailableMessage } from '@agentgo/core/projects';
import { RelayRequestError } from '@agentgo/client/relay';
import { ServerErrorCode, ServerErrorDetailSchema } from '@agentgo/proto/server';
import { en, messages as zh } from '@agentgo/i18n';
import { describeError, errorLabels, isConnectionError, isErrorInfo } from '../errors';

const zhLabels = errorLabels(zh, 'zh-CN');
const describeZh = (caught: unknown, context: { serverUrl?: string } = {}) =>
  describeError(caught, context, zhLabels);
const isConnectionZh = (caught: unknown) => isConnectionError(caught, zhLabels);

const RAW_CONNECT_FAILURE =
  'fetch failed: java.net.ConnectException: Failed to connect to /192.168.10.20:54823';

describe('describeError', () => {
  it('maps a ConnectError Unavailable to a readable connection error', () => {
    const info = describeZh(
      new ConnectError(RAW_CONNECT_FAILURE, Code.Unavailable),
    );
    expect(info.kind).toBe('connection');
    expect(info.title).toBe('无法连接到服务器');
    expect(info.retryable).toBe(true);
    expect(info.code).toBe('unavailable');
    expect(info.detail).toContain('java.net.ConnectException');
    expect(info.detail).not.toContain('[unknown]');
    expect(info.detail).not.toContain('fetch failed:');
    expect(info.hint).toContain('无需与电脑处于同一局域网');
  });

  it('keeps the readable summary for a default-unknown ConnectError', () => {
    const info = describeZh(new ConnectError(RAW_CONNECT_FAILURE));
    expect(info.kind).toBe('connection');
    expect(info.title).toBe('无法连接到服务器');
    expect(info.code).toBe('unknown');
    expect(info.detail).not.toContain('[unknown]');
    expect(info.detail).toContain('java.net.ConnectException');
  });

  it('parses and strips a [code] prefix stored as a string', () => {
    const info = describeZh(`[unknown] ${RAW_CONNECT_FAILURE}`, {
      serverUrl: 'http://192.168.10.20:54823',
    });
    expect(info.kind).toBe('connection');
    expect(info.title).toBe('无法连接到服务器');
    expect(info.code).toBe('unknown');
    expect(info.detail).toContain('服务器：192.168.10.20:54823');
    expect(info.detail).not.toContain('[unknown]');
    expect(info.detail).not.toContain('fetch failed:');
  });

  it('recognizes native and relay network failures', () => {
    for (const message of [
      'Network request failed',
      'Failed to fetch',
      'relay not connected',
      'relay disconnected before open',
      'java.net.ConnectException: Failed to connect to /10.0.2.2:10000',
    ]) {
      expect(describeZh(new Error(message)).kind).toBe('connection');
    }
  });

  it('classifies timeouts before connection failures', () => {
    expect(describeZh(new Error('relay connect timed out')).kind).toBe(
      'timeout',
    );
    expect(
      describeZh(new Error('mobile request timeout: list_sessions')).kind,
    ).toBe('timeout');
    expect(
      describeZh(new ConnectError('deadline', Code.DeadlineExceeded)).kind,
    ).toBe('timeout');
  });

  it('[mobile-remote-access/desktop-offline-banner] distinguishes desktop offline from server failures', () => {
    for (const message of ['desktop offline', 'computer offline']) {
      const info = describeZh(new Error(message));
      expect(info.kind).toBe('desktop');
      expect(info.title).toBe('电脑端未连接');
      expect(info.hint).toContain('电脑端 AgentGo');
      expect(info.title).not.toContain('服务器');
    }
  });

  it('classifies auth, pairing, permission and not-found errors', () => {
    expect(
      describeZh(new ConnectError('expired', Code.Unauthenticated)).kind,
    ).toBe('auth');
    expect(describeZh(new Error('pairing revoked')).kind).toBe('pairing');
    expect(
      describeZh(new Error('该电脑的配对已失效，请重新扫码。')).kind,
    ).toBe('pairing');
    expect(
      describeZh(new ConnectError('denied', Code.PermissionDenied)).kind,
    ).toBe('permission');
    expect(
      describeZh(new ConnectError('missing', Code.NotFound)).kind,
    ).toBe('notFound');
  });

  it('uses Chinese business messages verbatim', () => {
    for (const message of [
      '结束日期必须不早于开始日期',
      '工作区已变化，请重试',
      '连接电脑失败',
      '登录凭证无效或已过期，请在电脑端重新生成',
    ]) {
      const info = describeZh(new Error(message));
      expect(info.kind).toBe('validation');
      expect(info.title).toBe(message);
      expect(info.retryable).toBe(false);
      expect(info.detail).toBeUndefined();
    }
  });

  it('maps validation codes without a business message', () => {
    const invalid = describeZh(
      new ConnectError('invalid input', Code.InvalidArgument),
    );
    expect(invalid.kind).toBe('validation');
    expect(invalid.title).toBe('请求无效，请检查输入后重试');
    expect(invalid.detail).toContain('错误码：invalid_argument');

    const precondition = describeZh(
      new ConnectError('not ready', Code.FailedPrecondition),
    );
    expect(precondition.title).toBe('当前状态无法完成该操作');

    const canceled = describeZh(new ConnectError('cancel', Code.Canceled));
    expect(canceled.title).toBe('操作已取消');
  });

  it('maps internal errors to server errors', () => {
    const info = describeZh(new ConnectError('internal error', Code.Internal));
    expect(info.kind).toBe('server');
    expect(info.title).toBe('服务器处理失败');
    expect(info.retryable).toBe(true);
  });

  it('falls back to an unknown error for raw English failures', () => {
    const info = describeZh(new Error('relay denied'));
    expect(info.kind).toBe('unknown');
    expect(info.title).toBe('操作失败，请重试');
    expect(info.detail).toBe('relay denied');
    expect(info.retryable).toBe(true);
  });

  it('combines a bare fetch failure with its cause', () => {
    const cause = new Error('java.net.ConnectException: Failed to connect');
    const info = describeZh(new Error('fetch failed', { cause }));
    expect(info.kind).toBe('connection');
    expect(info.detail).toContain('java.net.ConnectException');
  });

  it('handles non-error values without throwing', () => {
    expect(describeZh(undefined).kind).toBe('unknown');
    expect(describeZh(null).kind).toBe('unknown');
    expect(describeZh(42).kind).toBe('unknown');
  });

  it('passes an existing ErrorInfo through unchanged', () => {
    const existing = {
      kind: 'timeout' as const,
      title: '连接超时',
      retryable: true,
    };
    expect(isErrorInfo(existing)).toBe(true);
    expect(describeZh(existing)).toBe(existing);
  });

  it('reports connection errors through isConnectionError', () => {
    expect(isConnectionZh(new Error('relay not connected'))).toBe(true);
    expect(isConnectionZh(new Error('结束日期必须不早于开始日期'))).toBe(false);
  });
});

describe('[localization/error-copy-locale] 错误文案本地化', () => {
  const labels = errorLabels(en, 'en');

  it('网络错误使用英文标题与提示', () => {
    const info = describeError(new Error('fetch failed'), {}, labels);
    expect(info.kind).toBe('connection');
    expect(info.title).toBe('Cannot connect to the server');
    expect(info.hint).toContain('Check your phone network');
    expect(info.retryable).toBe(true);
  });

  it('中文业务错误在英文模式下使用本地化兜底并保留原始详情', () => {
    const info = describeError(new Error('该电脑的配对已失效，请重新扫码。'), {}, labels);
    expect(info.kind).toBe('pairing');
    expect(info.title).toBe('Computer pairing expired');
    expect(info.hint).toContain('Generate a new sign-in credential');
    expect(info.detail).toContain('该电脑的配对已失效');
  });

  it('详情标签使用英文模板', () => {
    const info = describeError(new Error('fetch failed'), { serverUrl: 'http://example.com:8080' }, labels);
    expect(info.detail).toContain('Server: example.com:8080');
  });
});

describe('business error codes', () => {
  function businessError(code: ServerErrorCode, message: string): ConnectError {
    return new ConnectError(message, Code.Unknown, undefined, [
      {
        desc: ServerErrorDetailSchema,
        value: create(ServerErrorDetailSchema, { code, message }),
      },
    ]);
  }

  it('classifies server business codes from error details', () => {
    const auth = describeZh(
      businessError(ServerErrorCode.UNAUTHENTICATED, 'unauthenticated'),
    );
    expect(auth.kind).toBe('auth');
    expect(auth.code).toBe('11001');

    const notFound = describeZh(
      businessError(ServerErrorCode.FILE_OBJECT_NOT_FOUND, 'file object not found'),
    );
    expect(notFound.kind).toBe('notFound');
    expect(notFound.code).toBe('12009');

    const validation = describeZh(
      businessError(ServerErrorCode.LOGIN_CREDENTIAL_INVALID, 'login credential is invalid'),
    );
    expect(validation.kind).toBe('validation');
    expect(validation.code).toBe('13005');
  });

  it('classifies relay request business codes', () => {
    const info = describeZh(new RelayRequestError('project not found', 21002));
    expect(info.kind).toBe('notFound');
    expect(info.code).toBe('21002');
  });
});

describe('[mobile-workspace/start-turn-workspace-unavailable] 工作目录不可用错误分类', () => {
  it('relay 与 Connect 错误均分类为 workspace 并保留路径', () => {
    const path = '/Users/me/projects/demo-app';
    const message = workspaceUnavailableMessage('not_found', path);
    for (const caught of [
      new RelayRequestError(message, 21003),
      new ConnectError(message, Code.FailedPrecondition),
    ]) {
      const info = describeError(caught, {}, errorLabels(zh, 'zh-CN'));
      expect(info.kind).toBe('workspace');
      expect(info.title).toBe(`项目工作目录不可用：${path}`);
      expect(info.hint).toBe(zh.errors.hints.workspace);
      expect(info.detail).toContain(path);
      expect(info.retryable).toBe(false);
    }
  });
});
