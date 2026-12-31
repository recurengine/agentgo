import {
  DEFAULT_SESSION_RETENTION_MONTHS,
  DEFAULT_USAGE_RETENTION_MONTHS,
  isRetentionMonths,
  retentionCutoff,
  type RetentionMonths,
} from '@agentgo/core/usage-stats';
import { DaemonError } from '../errors.js';
import {
  SettingsRepository,
  TurnRepository,
  UsageRepository,
  type DaemonDatabase,
} from '../store/index.js';

const USAGE_RETENTION_KEY = 'storage.usageRetentionMonths';
const SESSION_RETENTION_KEY = 'storage.sessionRetentionMonths';
const DEFAULT_CLEANUP_INTERVAL_MS = 60 * 60 * 1000;

export interface StorageSettings {
  usageRetentionMonths: RetentionMonths;
  sessionRetentionMonths: RetentionMonths;
}

export interface StorageSettingsUpdate {
  usageRetentionMonths?: number;
  sessionRetentionMonths?: number;
}

export interface StorageCleanupResult {
  usageCutoff: number | null;
  sessionCutoff: number | null;
  deletedUsage: number;
  deletedTurns: number;
  deletedSessions: number;
}

export interface StorageSettingsServiceOptions {
  db: DaemonDatabase;
  now?: () => number;
  /** Best-effort purge of completed/ended sessions older than the cutoff. */
  purgeSessions?: (cutoff: number) => Promise<number>;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const EMPTY_CLEANUP: StorageCleanupResult = {
  usageCutoff: null,
  sessionCutoff: null,
  deletedUsage: 0,
  deletedTurns: 0,
  deletedSessions: 0,
};

/**
 * Owns Daemon storage settings and the retention cleanup. Retention values
 * live in the shared `setting` table and default to permanent. Expired usage
 * rows, finished turns and idle-session database records are deleted on
 * startup, after a settings update and periodically. Session disk files are
 * never removed here.
 */
export class StorageSettingsService {
  private readonly db: DaemonDatabase;
  private readonly settings: SettingsRepository;
  private readonly usages: UsageRepository;
  private readonly turns: TurnRepository;
  private readonly now: () => number;
  private timer: ReturnType<typeof setInterval> | null = null;
  private cleaning = false;

  constructor(private readonly options: StorageSettingsServiceOptions) {
    this.db = options.db;
    this.settings = new SettingsRepository(options.db);
    this.usages = new UsageRepository(options.db);
    this.turns = new TurnRepository(options.db);
    this.now = options.now ?? Date.now;
  }

  getSettings(): StorageSettings {
    return {
      usageRetentionMonths: this.readRetentionMonths(
        USAGE_RETENTION_KEY,
        DEFAULT_USAGE_RETENTION_MONTHS,
      ),
      sessionRetentionMonths: this.readRetentionMonths(
        SESSION_RETENTION_KEY,
        DEFAULT_SESSION_RETENTION_MONTHS,
      ),
    };
  }

  async updateSettings(input: StorageSettingsUpdate): Promise<StorageSettings> {
    if (
      input.usageRetentionMonths === undefined &&
      input.sessionRetentionMonths === undefined
    ) {
      throw new DaemonError('invalid_argument', 'at least one retention setting is required');
    }
    if (
      input.usageRetentionMonths !== undefined &&
      !isRetentionMonths(input.usageRetentionMonths)
    ) {
      throw new DaemonError('invalid_argument', 'invalid usage retention months');
    }
    if (
      input.sessionRetentionMonths !== undefined &&
      !isRetentionMonths(input.sessionRetentionMonths)
    ) {
      throw new DaemonError('invalid_argument', 'invalid session retention months');
    }

    const previous = this.getSettings();
    const next: StorageSettings = {
      usageRetentionMonths:
        input.usageRetentionMonths ?? previous.usageRetentionMonths,
      sessionRetentionMonths:
        input.sessionRetentionMonths ?? previous.sessionRetentionMonths,
    };

    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (input.usageRetentionMonths !== undefined) {
        this.settings.set(USAGE_RETENTION_KEY, next.usageRetentionMonths);
      }
      if (input.sessionRetentionMonths !== undefined) {
        this.settings.set(SESSION_RETENTION_KEY, next.sessionRetentionMonths);
      }
      this.pruneUsage(next.usageRetentionMonths, this.now());
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }

    // Session cleanup closes workers and releases live resources, so it runs
    // outside the SQLite transaction and is best-effort.
    await this.pruneSessions(next.sessionRetentionMonths);
    return next;
  }

  async runCleanup(now = this.now()): Promise<StorageCleanupResult> {
    if (this.cleaning) return { ...EMPTY_CLEANUP };
    this.cleaning = true;
    try {
      const settings = this.getSettings();
      const usage = this.pruneUsage(settings.usageRetentionMonths, now);
      const session = await this.pruneSessions(settings.sessionRetentionMonths, now);
      return { ...usage, ...session };
    } finally {
      this.cleaning = false;
    }
  }

  /** Start the periodic cleanup; safe to call more than once. */
  startScheduler(interval = DEFAULT_CLEANUP_INTERVAL_MS): void {
    if (this.timer !== null) return;
    this.timer = setInterval(() => {
      void this.runCleanup().catch((error: unknown) => {
        process.stderr.write(`storage retention cleanup failed: ${messageOf(error)}\n`);
      });
    }, interval);
    this.timer.unref?.();
  }

  close(): void {
    if (this.timer === null) return;
    clearInterval(this.timer);
    this.timer = null;
  }

  private readRetentionMonths(
    key: string,
    fallback: RetentionMonths,
  ): RetentionMonths {
    try {
      const stored = this.settings.get<unknown>(key);
      return isRetentionMonths(stored) ? stored : fallback;
    } catch {
      return fallback;
    }
  }

  private pruneUsage(
    months: RetentionMonths,
    now: number,
  ): Pick<StorageCleanupResult, 'usageCutoff' | 'deletedUsage' | 'deletedTurns'> {
    const usageCutoff = retentionCutoff(now, months);
    if (usageCutoff === null) {
      return { usageCutoff, deletedUsage: 0, deletedTurns: 0 };
    }
    return {
      usageCutoff,
      deletedUsage: this.usages.deleteBefore(usageCutoff),
      deletedTurns: this.turns.deleteEndedBefore(usageCutoff),
    };
  }

  private async pruneSessions(
    months: RetentionMonths,
    now = this.now(),
  ): Promise<Pick<StorageCleanupResult, 'sessionCutoff' | 'deletedSessions'>> {
    const sessionCutoff = retentionCutoff(now, months);
    const purge = this.options.purgeSessions;
    if (sessionCutoff === null || purge === undefined) {
      return { sessionCutoff, deletedSessions: 0 };
    }
    try {
      return { sessionCutoff, deletedSessions: await purge(sessionCutoff) };
    } catch (error) {
      process.stderr.write(`session retention cleanup failed: ${messageOf(error)}\n`);
      return { sessionCutoff, deletedSessions: 0 };
    }
  }
}
