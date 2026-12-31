import { formatLogLine } from '../format.js';
import { createLogger } from '../logger.js';
import { redactString } from '../redact.js';
import type { LogRecord, LogSink } from '../types.js';

function record(overrides: Partial<LogRecord> = {}): LogRecord {
  return {
    timestamp: Date.UTC(2026, 11, 14, 10, 0, 0),
    level: 'info',
    namespace: 'relay',
    message: 'connected',
    ...overrides,
  };
}

describe('[mobile-diagnostics/local-log-files] 日志格式化', () => {
  it('包含时间、级别、命名空间与上下文', () => {
    const line = formatLogLine(
      record({ context: { method: 'list_providers', duration: 12 } }),
    );
    expect(line).toContain('2026-12-14T10:00:00.000Z');
    expect(line).toContain('INFO ');
    expect(line).toContain('relay connected');
    expect(line).toContain('{"method":"list_providers","duration":12}');
  });

  it('级别过滤与写入', () => {
    const records: LogRecord[] = [];
    const sink: LogSink = { write: (item) => records.push(item) };
    const log = createLogger('relay', sink, 'warn');
    log.debug('hidden');
    log.info('hidden');
    log.warn('visible');
    log.error('visible');
    expect(records.map((item) => item.level)).toEqual(['warn', 'error']);
    expect(records[0]?.namespace).toBe('relay');
  });

  it('sink 抛错不影响调用方', () => {
    const log = createLogger(
      'app',
      {
        write: () => {
          throw new Error('disk full');
        },
      },
      'debug',
    );
    expect(() => log.error('boom')).not.toThrow();
  });
});

describe('[mobile-diagnostics/log-redaction] 日志脱敏', () => {
  it('敏感键替换为 redacted', () => {
    const line = formatLogLine(
      record({
        context: {
          token: 'secret-token',
          authorization: 'Bearer abc.def',
          pairingKey: 'deadbeefdeadbeefdeadbeefdeadbeef',
          content: 'hello user',
          prompt: 'write code',
          nested: { apiKey: 'sk-12345678', method: 'ping' },
        },
      }),
    );
    expect(line).not.toContain('secret-token');
    expect(line).not.toContain('hello user');
    expect(line).not.toContain('write code');
    expect(line).not.toContain('sk-12345678');
    expect(line).not.toContain('deadbeefdeadbeefdeadbeefdeadbeef');
    expect(line).toContain('"token":"[redacted]"');
    expect(line).toContain('"method":"ping"');
  });

  it('字符串内的 Bearer、sk- 与长十六进制被清洗', () => {
    expect(redactString('Authorization: Bearer abc.def')).toBe(
      'Authorization: Bearer [redacted]',
    );
    expect(redactString('key sk-abcdefgh1234')).toBe('key [redacted]');
    expect(redactString('id 0123456789abcdef0123456789abcdef')).toBe('id [redacted]');
  });

  it('长消息与长上下文被截断', () => {
    const line = formatLogLine(
      record({
        message: 'x'.repeat(2_000),
        context: { detail: 'y'.repeat(2_000) },
      }),
    );
    expect(line).toContain('…');
    expect(line.length).toBeLessThan(2_500);
  });
});
