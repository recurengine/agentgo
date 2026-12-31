import { Code, ConnectError } from '@connectrpc/connect';
import { describe, expect, it } from 'vitest';
import { workspaceUnavailableMessage } from '@agentgo/core/projects';
import { en, messages as zh } from '@agentgo/i18n';
import {
  describeDesktopError,
  displayError,
  localizedError,
  localizedErrorInfo,
} from './errors.js';

describe('describeDesktopError', () => {
  it('maps a technical internal error to a readable summary with diagnostics', () => {
    const info = describeDesktopError(new Error('[internal] internal error'), zh, 'zh-CN');
    expect(info.kind).toBe('server');
    expect(info.title).toBe('服务器处理失败');
    expect(info.title).not.toContain('[internal]');
    expect(info.detail).toContain('错误码：internal');
    expect(info.detail).toContain('internal error');
    expect(info.retryable).toBe(true);
  });

  it('maps Connect internal errors without a raw prefix', () => {
    const info = describeDesktopError(
      new ConnectError('internal error', Code.Internal),
      zh,
      'zh-CN',
    );
    expect(info.kind).toBe('server');
    expect(info.title).toBe('服务器处理失败');
    expect(info.detail).toContain('internal');
  });

  it('keeps localized copy verbatim in both languages', () => {
    expect(describeDesktopError(localizedError(zh.common.loginDenied), zh, 'zh-CN').title).toBe(
      zh.common.loginDenied,
    );
    expect(describeDesktopError(localizedError(en.common.loginDenied), en, 'en').title).toBe(
      en.common.loginDenied,
    );
    expect(localizedErrorInfo(zh.common.loginDenied).title).toBe(zh.common.loginDenied);
  });

  it('does not recognize raw copy by scanning the message table', () => {
    const fallback = describeDesktopError(zh.common.loginDenied, en, 'en');
    expect(fallback.title).toBe(en.errors.validation.rawUnavailable);
    expect(fallback.detail).toContain(zh.common.loginDenied);

    const english = describeDesktopError(en.common.loginDenied, en, 'en');
    expect(english.title).toBe(en.errors.titles.unknown);
  });

  it('displayError keeps localized errors and falls back to localized copy', () => {
    expect(displayError(localizedError(zh.common.loginDenied), 'fallback')).toMatchObject({
      kind: 'validation',
      title: zh.common.loginDenied,
      retryable: false,
    });
    expect(displayError(new Error('boom failed'), 'fallback')).toBe('boom failed');
    expect(displayError('not an error', 'fallback')).toMatchObject({
      kind: 'validation',
      title: 'fallback',
      retryable: false,
    });
  });

  it('does not show raw technical failure as the summary', () => {
    const info = describeDesktopError(new Error('npm failed'), zh, 'zh-CN');
    expect(info.title).toBe('操作失败，请重试');
    expect(info.detail).toBe('npm failed');
    expect(info.title).not.toContain('npm failed');
  });

  it('uses desktop-specific connection hints', () => {
    const info = describeDesktopError(new Error('Failed to fetch'), zh, 'zh-CN', {
      serverUrl: 'http://127.0.0.1:10000',
    });
    expect(info.kind).toBe('connection');
    expect(info.hint).toContain('网络连接与服务器地址');
    expect(info.detail).toContain('服务器：127.0.0.1:10000');
  });

  it('allows wrapping already localized messages', () => {
    const info = localizedErrorInfo('GitHub 授权被拒绝');
    expect(info.kind).toBe('validation');
    expect(info.title).toBe('GitHub 授权被拒绝');
    expect(info.retryable).toBe(false);
  });
});

describe('[desktop-chat/start-turn-workspace-unavailable-locale] 工作目录不可用错误文案', () => {
  const path = '/Users/me/projects/demo-app';
  const caught = () =>
    new ConnectError(workspaceUnavailableMessage('not_found', path), Code.FailedPrecondition);

  it('中文界面展示包含路径的主文案与恢复建议', () => {
    const info = describeDesktopError(caught(), zh, 'zh-CN');
    expect(info.kind).toBe('workspace');
    expect(info.title).toBe(`项目工作目录不可用：${path}`);
    expect(info.hint).toBe(zh.errors.hints.workspace);
    expect(info.detail).toContain('failed_precondition');
    expect(info.detail).toContain(path);
    expect(info.retryable).toBe(false);
  });

  it('English 界面展示英文主文案与恢复建议', () => {
    const info = describeDesktopError(caught(), en, 'en');
    expect(info.kind).toBe('workspace');
    expect(info.title).toBe(`Project working directory is unavailable: ${path}`);
    expect(info.hint).toBe(en.errors.hints.workspace);
    expect(`${info.title} ${info.hint}`).not.toMatch(/[\u3400-\u9fff]/);
  });
});
