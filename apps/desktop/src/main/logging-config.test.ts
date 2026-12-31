import { describe, expect, it, vi } from 'vitest';
import {
  applyDesktopLoggingConfig,
  dailyLogFileName,
  type DesktopLogLike,
} from './logging-config.js';

function fakeLogger(): {
  logger: DesktopLogLike;
  initialize: ReturnType<typeof vi.fn>;
  startCatching: ReturnType<typeof vi.fn>;
} {
  const initialize = vi.fn();
  const startCatching = vi.fn();
  const logger: DesktopLogLike = {
    initialize,
    transports: {
      file: { level: false, maxSize: 0 },
      console: { level: false },
    },
    errorHandler: { startCatching },
  };
  return { logger, initialize, startCatching };
}

describe('[desktop-diagnostics/local-log-files] 桌面日志配置', () => {
  it('按日期命名文件并禁用大小轮转', () => {
    const { logger, initialize, startCatching } = fakeLogger();
    const date = new Date(2026, 11, 14, 10, 30);

    applyDesktopLoggingConfig(logger, {
      isPackaged: true,
      logFile: (value) => `/tmp/agentgo-logs/${dailyLogFileName(value)}`,
    });
    const resolve = (logger.transports.file.resolvePathFn as unknown) as (
      variables: unknown,
      message: { date: Date },
    ) => string;

    expect(initialize).toHaveBeenCalledTimes(1);
    expect(startCatching).toHaveBeenCalledTimes(1);
    expect(logger.transports.file.level).toBe('info');
    expect(logger.transports.file.maxSize).toBe(0);
    expect(resolve({}, { date })).toBe('/tmp/agentgo-logs/agentgo-2026-12-14.log');
    expect(logger.transports.console.level).toBe(false);
  });

  it('开发环境保留 console 输出', () => {
    const { logger } = fakeLogger();
    applyDesktopLoggingConfig(logger, {
      isPackaged: false,
      logFile: (value) => dailyLogFileName(value),
    });
    expect(logger.transports.console.level).toBe('debug');
  });
});
