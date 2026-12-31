import { describe, expect, it } from 'vitest';
import {
  isLocalServiceUrl,
  isLoopbackServiceUrl,
  mergeSessionGitInfo,
  type MobileSession,
} from './index.js';

const base: MobileSession = {
  id: 's1',
  agentId: 'fake-agent',
  status: 'completed',
  title: 'hello',
  createdAt: 1,
  updatedAt: 1,
  lastUserMessageAt: 1,
  lastSeq: 0,
};

describe('[mobile-workspace/session-list-branch-retained] 运行时 Git 信息保留', () => {
  it('动作响应缺字段时保留 gitStatus 与 gitBranch', () => {
    const previous: MobileSession = {
      ...base,
      gitStatus: {
        state: 'uncommitted',
        branch: 'feature/x',
        changeCount: 1,
        commitCount: 0,
      },
      gitBranch: 'feature/x',
    };
    const merged = mergeSessionGitInfo(previous, { ...base, title: 'renamed' });
    expect(merged.title).toBe('renamed');
    expect(merged.gitBranch).toBe('feature/x');
    expect(merged.gitStatus?.state).toBe('uncommitted');
  });

  it('响应带新值时替换；无旧值时不产生字段', () => {
    const previous: MobileSession = { ...base, gitBranch: 'feature/x' };
    const changed: MobileSession = { ...base, gitBranch: 'feature/y' };
    expect(mergeSessionGitInfo(previous, changed).gitBranch).toBe('feature/y');

    const same = { ...base };
    expect(mergeSessionGitInfo(undefined, same)).toBe(same);
  });
});

describe('[mobile-workspace/local-service-url] 本地服务地址识别', () => {
  it('识别回环地址', () => {
    for (const url of [
      'http://localhost:5173/',
      'http://127.0.0.1:5173',
      'https://[::1]:8443/app',
      'http://0.0.0.0:3000',
      'http://app.localhost',
    ]) {
      expect(isLoopbackServiceUrl(url)).toBe(true);
      expect(isLocalServiceUrl(url)).toBe(true);
    }
  });

  it('识别私有网段但不识别回环', () => {
    for (const url of [
      'http://10.0.0.5:8080',
      'http://192.168.1.20:3000',
      'http://172.16.3.4:3000',
      'http://172.31.0.1:3000',
      'http://169.254.1.1:3000',
      'http://[fe80::1]:3000',
      'http://[fd00::1]:3000',
    ]) {
      expect(isLoopbackServiceUrl(url)).toBe(false);
      expect(isLocalServiceUrl(url)).toBe(true);
    }
  });

  it('拒绝外部地址与非 HTTP 协议', () => {
    for (const url of [
      'https://example.com',
      'http://8.8.8.8',
      'http://172.32.0.1',
      'file:///tmp/index.html',
      'ftp://127.0.0.1/a',
      'not a url',
      '',
    ]) {
      expect(isLoopbackServiceUrl(url)).toBe(false);
      expect(isLocalServiceUrl(url)).toBe(false);
    }
  });
});
