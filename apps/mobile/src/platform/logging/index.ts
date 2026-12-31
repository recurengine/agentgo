import { File } from 'expo-file-system';
import { FileLogSink, type ExportedLogBundle } from './file-sink.js';
import { installGlobalErrorHandler } from './global.js';
import { createConsoleSink, createLogger, MultiSink } from './logger.js';

export type { ExportedLogBundle } from './file-sink.js';
export type { LogContext, LogLevel, LogRecord, LogSink, Logger } from './types.js';

const fileSink = new FileLogSink();
const consoleSinkEnabled = __DEV__ && process.env.NODE_ENV !== 'test';
const sink = new MultiSink(
  consoleSinkEnabled ? [createConsoleSink(), fileSink] : [fileSink],
);

export const appLog = createLogger('app', sink);
export const relayLog = createLogger('relay', sink);
export const apiLog = createLogger('api', sink);
export const cacheLog = createLogger('cache', sink);

export const logs = {
  app: appLog,
  relay: relayLog,
  api: apiLog,
  cache: cacheLog,
};

export function installLoggingGlobalHandler(): void {
  installGlobalErrorHandler(appLog);
}

/** Bundle the most recent log files into one temporary attachment. */
export async function exportFeedbackLog(): Promise<ExportedLogBundle> {
  return fileSink.exportBundle();
}

/** Remove the temporary attachment after the mail composer closes. */
export function deleteFeedbackLog(uri: string): void {
  try {
    const file = new File(uri);
    if (file.exists) file.delete();
  } catch {
    // Temp-file cleanup is best effort.
  }
}
