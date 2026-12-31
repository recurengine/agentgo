import * as FileSystem from 'expo-file-system/legacy';
import { openDatabaseAsync, type SQLiteDatabase } from 'expo-sqlite';
import {
  emptySessionDraft,
  hasSessionDraftContent,
  sanitizeSessionDraft,
  sessionDraftKey,
  sanitizeSessionQueue,
  type SessionDraft,
  type SessionQueuedPrompt,
} from '@agentgo/core/session-draft';

/** Device-local storage for unsent session text and image bytes. */
export interface SessionDraftStore {
  load(scope: string, sessionId: string): Promise<SessionDraft>;
  save(scope: string, sessionId: string, draft: SessionDraft): Promise<void>;
  loadQueue(scope: string, sessionId: string): Promise<SessionQueuedPrompt[]>;
  saveQueue(
    scope: string,
    sessionId: string,
    queue: readonly SessionQueuedPrompt[],
  ): Promise<void>;
  /** Copy a selected file into app-owned storage and return their durable URI. */
  saveImage(
    scope: string,
    sessionId: string,
    imageId: string,
    sourceUri: string,
  ): Promise<string>;
  imageExists(blobRef: string): Promise<boolean>;
  deleteImages(blobRefs: readonly string[]): Promise<void>;
  /** Delete image copies that no stored draft references. */
  cleanup(): Promise<void>;
}

const DRAFT_ROOT = 'agentgo-session-drafts';

function rootUri(): string | null {
  const documents = FileSystem.documentDirectory;
  if (documents === null) return null;
  return `${documents.endsWith('/') ? documents : `${documents}/`}${DRAFT_ROOT}/`;
}

function imageUri(scope: string, sessionId: string, imageId: string): string | null {
  const root = rootUri();
  if (root === null) return null;
  return `${root}${encodeURIComponent(scope)}/${encodeURIComponent(sessionId)}/${encodeURIComponent(imageId)}.img`;
}

function parseDraft(raw: string): SessionDraft {
  try {
    return sanitizeSessionDraft(JSON.parse(raw));
  } catch {
    return emptySessionDraft();
  }
}

function parseQueue(raw: string): SessionQueuedPrompt[] {
  try {
    return sanitizeSessionQueue(JSON.parse(raw));
  } catch {
    return [];
  }
}

export function createMobileSessionDraftStore(): SessionDraftStore {
  const startedAt = Date.now();
  let dbPromise: Promise<SQLiteDatabase> | null = null;
  let queue: Promise<unknown> = Promise.resolve();

  const database = (): Promise<SQLiteDatabase> => {
    if (dbPromise === null) {
      dbPromise = (async () => {
        const db = await openDatabaseAsync('agentgo-session-drafts.db');
        await db.execAsync(
          `CREATE TABLE IF NOT EXISTS session_draft (
            draft_key TEXT PRIMARY KEY NOT NULL,
            data_json TEXT NOT NULL,
            updated_at INTEGER NOT NULL
          );
          CREATE TABLE IF NOT EXISTS session_queue (
            queue_key TEXT PRIMARY KEY NOT NULL,
            data_json TEXT NOT NULL,
            updated_at INTEGER NOT NULL
          );`,
        );
        return db;
      })();
    }
    return dbPromise;
  };

  const serial = <T>(task: () => Promise<T>): Promise<T> => {
    const run = queue.then(task, task);
    queue = run.catch(() => undefined);
    return run;
  };

  return {
    load(scope, sessionId) {
      return serial(async () => {
        const db = await database();
        const row = await db.getFirstAsync<{ data_json: string }>(
          'SELECT data_json FROM session_draft WHERE draft_key = ?',
          sessionDraftKey(scope, sessionId),
        );
        return row === null ? emptySessionDraft() : parseDraft(row.data_json);
      });
    },

    save(scope, sessionId, draft) {
      return serial(async () => {
        const db = await database();
        const key = sessionDraftKey(scope, sessionId);
        if (!hasSessionDraftContent(draft)) {
          await db.runAsync('DELETE FROM session_draft WHERE draft_key = ?', key);
          return;
        }
        await db.runAsync(
          `INSERT INTO session_draft(draft_key, data_json, updated_at)
           VALUES (?, ?, ?)
           ON CONFLICT(draft_key) DO UPDATE SET
             data_json = excluded.data_json,
             updated_at = excluded.updated_at`,
          key,
          JSON.stringify(sanitizeSessionDraft(draft)),
          Date.now(),
        );
      });
    },

    loadQueue(scope, sessionId) {
      return serial(async () => {
        const db = await database();
        const row = await db.getFirstAsync<{ data_json: string }>(
          'SELECT data_json FROM session_queue WHERE queue_key = ?',
          sessionDraftKey(scope, sessionId),
        );
        return row === null ? [] : parseQueue(row.data_json);
      });
    },

    saveQueue(scope, sessionId, queue) {
      return serial(async () => {
        const db = await database();
        const key = sessionDraftKey(scope, sessionId);
        if (queue.length === 0) {
          await db.runAsync('DELETE FROM session_queue WHERE queue_key = ?', key);
          return;
        }
        await db.runAsync(
          `INSERT INTO session_queue(queue_key, data_json, updated_at)
           VALUES (?, ?, ?)
           ON CONFLICT(queue_key) DO UPDATE SET
             data_json = excluded.data_json,
             updated_at = excluded.updated_at`,
          key,
          JSON.stringify(sanitizeSessionQueue(queue)),
          Date.now(),
        );
      });
    },

    async saveImage(scope, sessionId, imageId, sourceUri) {
      const uri = imageUri(scope, sessionId, imageId);
      if (uri === null) throw new Error('document directory unavailable');
      const directory = uri.slice(0, uri.lastIndexOf('/'));
      await FileSystem.makeDirectoryAsync(directory, { intermediates: true });
      await FileSystem.copyAsync({ from: sourceUri, to: uri });
      return uri;
    },

    async imageExists(blobRef) {
      try {
        const info = await FileSystem.getInfoAsync(blobRef);
        return info.exists;
      } catch {
        return false;
      }
    },

    async deleteImages(blobRefs) {
      await Promise.all(
        blobRefs.map((ref) =>
          FileSystem.deleteAsync(ref, { idempotent: true }).catch(() => undefined),
        ),
      );
    },

    cleanup() {
      return serial(async () => {
        const db = await database();
        const root = rootUri();
        if (root === null) return;
        const rows = await db.getAllAsync<{ data_json: string }>(
          'SELECT data_json FROM session_draft',
        );
        const referenced = new Set<string>();
        for (const row of rows) {
          for (const image of parseDraft(row.data_json).images) {
            referenced.add(image.blobRef);
          }
        }
        const rootInfo = await FileSystem.getInfoAsync(root);
        if (!rootInfo.exists) return;
        const walk = async (directory: string): Promise<void> => {
          const entries = await FileSystem.readDirectoryAsync(directory);
          for (const entry of entries) {
            const uri = `${directory}${entry}`;
            const info = await FileSystem.getInfoAsync(uri);
            if (info.isDirectory) {
              await walk(`${uri}/`);
            } else if (!referenced.has(uri)) {
              const modifiedAt = (info as { modificationTime?: number }).modificationTime;
              if (modifiedAt !== undefined && modifiedAt * 1000 >= startedAt - 1000) {
                continue;
              }
              await FileSystem.deleteAsync(uri, { idempotent: true }).catch(
                () => undefined,
              );
            }
          }
        };
        await walk(root).catch(() => undefined);
      });
    },
  };
}

