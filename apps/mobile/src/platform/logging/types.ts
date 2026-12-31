export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export const LOG_LEVEL_ORDER: Record<LogLevel, number> = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3,
};

export type LogContext = Record<string, unknown>;

export interface LogRecord {
  timestamp: number;
  level: LogLevel;
  namespace: string;
  message: string;
  context?: LogContext;
}

/** Destination for formatted log records; implementations must never throw. */
export interface LogSink {
  write(record: LogRecord): void;
}

export interface Logger {
  debug(message: string, context?: LogContext): void;
  info(message: string, context?: LogContext): void;
  warn(message: string, context?: LogContext): void;
  error(message: string, context?: LogContext): void;
}
