import { app } from 'electron';
import { readdir, stat, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import log from 'electron-log/main';
import { applyDesktopLoggingConfig, dailyLogFileName } from './logging-config.js';

const LOG_FILE_PATTERN = /^agentgo-(\d{4})-(\d{2})-(\d{2})\.log$/;
const MAX_LOG_AGE_DAYS = 7;

function dailyLogFile(date: Date): string {
  return join(app.getPath('logs'), dailyLogFileName(date));
}

applyDesktopLoggingConfig(log, {
  isPackaged: app.isPackaged,
  logFile: dailyLogFile,
});

export const mainLog = log.scope('main');

export function desktopLogFile(): string {
  return log.transports.file.getFile().path;
}

export function desktopLogDirectory(): string {
  return dirname(desktopLogFile());
}

/** Remove dated log files older than the retention window. */
export async function cleanupDesktopLogs(now = new Date()): Promise<void> {
  const directory = app.getPath('logs');
  let names: string[];
  try {
    names = await readdir(directory);
  } catch {
    return;
  }
  const cutoff = now.getTime() - MAX_LOG_AGE_DAYS * 24 * 60 * 60 * 1000;
  await Promise.all(
    names.map(async (name) => {
      const match = LOG_FILE_PATTERN.exec(name);
      if (match === null) return;
      const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
      if (date.getTime() >= cutoff) return;
      const path = join(directory, name);
      try {
        const info = await stat(path);
        if (info.isFile()) await unlink(path);
      } catch {
        // Cleanup is best effort.
      }
    }),
  );
}
