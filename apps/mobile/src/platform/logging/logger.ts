import { formatLogLine } from './format.js';
import {
  LOG_LEVEL_ORDER,
  type LogContext,
  type LogLevel,
  type LogSink,
  type Logger,
} from './types.js';

const DEFAULT_LEVEL: LogLevel = __DEV__ ? 'debug' : 'info';

export function createLogger(
  namespace: string,
  sink: LogSink,
  minimumLevel: LogLevel = DEFAULT_LEVEL,
): Logger {
  const emit = (level: LogLevel, message: string, context?: LogContext): void => {
    if (LOG_LEVEL_ORDER[level] < LOG_LEVEL_ORDER[minimumLevel]) return;
    try {
      sink.write({
        timestamp: Date.now(),
        level,
        namespace,
        message,
        ...(context === undefined ? {} : { context }),
      });
    } catch {
      // Logging must never break the caller.
    }
  };
  return {
    debug: (message, context) => emit('debug', message, context),
    info: (message, context) => emit('info', message, context),
    warn: (message, context) => emit('warn', message, context),
    error: (message, context) => emit('error', message, context),
  };
}

export class MultiSink implements LogSink {
  constructor(private readonly sinks: readonly LogSink[]) {}

  write(record: Parameters<LogSink['write']>[0]): void {
    for (const sink of this.sinks) {
      try {
        sink.write(record);
      } catch {
        // One broken sink must not drop the others.
      }
    }
  }
}

/** Development console output; production keeps only the file sink. */
export function createConsoleSink(): LogSink {
  return {
    write(record) {
      const line = formatLogLine(record);
      switch (record.level) {
        case 'debug':
          console.debug(line);
          break;
        case 'info':
          console.info(line);
          break;
        case 'warn':
          console.warn(line);
          break;
        case 'error':
          console.error(line);
          break;
      }
    },
  };
}
