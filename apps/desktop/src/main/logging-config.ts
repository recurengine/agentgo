export interface DesktopLogLike {
  initialize(): void;
  transports: {
    file: {
      level: string | false;
      maxSize: number;
      resolvePathFn?: (...args: never[]) => string;
    };
    console: { level: string | false };
  };
  errorHandler: { startCatching(): void };
}

export interface DesktopLoggingOptions {
  isPackaged: boolean;
  logFile: (date: Date) => string;
}

/** `agentgo-YYYY-MM-DD.log` in the current locale's calendar. */
export function dailyLogFileName(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `agentgo-${year}-${month}-${day}.log`;
}

/** Pure configuration applied to electron-log at main-process startup. */
export function applyDesktopLoggingConfig(
  logger: DesktopLogLike,
  options: DesktopLoggingOptions,
): void {
  logger.initialize();
  logger.transports.file.level = 'info';
  // Daily files are the rotation unit; size-based .old files are disabled.
  logger.transports.file.maxSize = 0;
  logger.transports.file.resolvePathFn = (...args) => {
    const message = args[1] as { date?: Date } | undefined;
    return options.logFile(message?.date ?? new Date());
  };
  logger.transports.console.level = options.isPackaged ? false : 'debug';
  logger.errorHandler.startCatching();
}
