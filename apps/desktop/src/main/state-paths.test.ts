import { describe, expect, it } from 'vitest';
import {
  isolatedDesktopPaths,
  resolveDesktopHome,
  type DesktopPathOptions,
} from './state-paths.js';

const homeDir = '/Users/tester';
const packaged: DesktopPathOptions = { isPackaged: true, homeDir };
const dev: DesktopPathOptions = { isPackaged: false, homeDir };

describe('desktop local state isolation', () => {
  it('正式包默认使用 ~/.agentgo，且不隔离桌面状态', () => {
    expect(resolveDesktopHome({}, packaged)).toBe('/Users/tester/.agentgo');
    expect(isolatedDesktopPaths({}, packaged)).toBeNull();
  });

  it('开发版默认使用 ~/.agentgo-dev，并隔离 userData 与日志', () => {
    expect(resolveDesktopHome({}, dev)).toBe('/Users/tester/.agentgo-dev');
    expect(isolatedDesktopPaths({}, dev)).toEqual({
      userData: '/Users/tester/.agentgo-dev/desktop-user-data',
      logs: '/Users/tester/.agentgo-dev/desktop-logs',
    });
  });

  it('显式 AGENTGO_HOME 在打包版与开发版都优先', () => {
    const env = { AGENTGO_HOME: '/tmp/agentgo-test-home' };
    expect(resolveDesktopHome(env, packaged)).toBe('/tmp/agentgo-test-home');
    expect(resolveDesktopHome(env, dev)).toBe('/tmp/agentgo-test-home');
    expect(isolatedDesktopPaths(env, dev)).toEqual({
      userData: '/tmp/agentgo-test-home/desktop-user-data',
      logs: '/tmp/agentgo-test-home/desktop-logs',
    });
  });

  it('空 AGENTGO_HOME 视为未设置', () => {
    expect(resolveDesktopHome({ AGENTGO_HOME: '' }, dev)).toBe('/Users/tester/.agentgo-dev');
    expect(resolveDesktopHome({ AGENTGO_HOME: '' }, packaged)).toBe('/Users/tester/.agentgo');
  });

  it('打包版仅在 E2E 且显式 AGENTGO_HOME 时隔离', () => {
    expect(isolatedDesktopPaths({ AGENTGO_E2E: '1' }, packaged)).toBeNull();
    expect(
      isolatedDesktopPaths({ AGENTGO_E2E: '1', AGENTGO_HOME: '/tmp/agentgo-e2e' }, packaged),
    ).toEqual({
      userData: '/tmp/agentgo-e2e/desktop-user-data',
      logs: '/tmp/agentgo-e2e/desktop-logs',
    });
  });
});
