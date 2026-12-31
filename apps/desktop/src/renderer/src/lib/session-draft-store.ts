import { sanitizeSessionQueue, type SessionQueuedPrompt } from '@agentgo/core/session-draft';

export interface DesktopDraftImageRecord {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  sha256: string;
  data: Blob;
}

/** Device-local text and pending image records for session drafts. */
export interface DesktopSessionDraftStore {
  loadText(key: string): Promise<string>;
  saveText(key: string, text: string): Promise<void>;
  loadImages(key: string): Promise<DesktopDraftImageRecord[]>;
  saveImages(key: string, images: DesktopDraftImageRecord[]): Promise<void>;
  loadQueue(key: string): Promise<SessionQueuedPrompt[]>;
  saveQueue(key: string, queue: readonly SessionQueuedPrompt[]): Promise<void>;
}

const DB_NAME = 'agentgo-session-drafts';
const DB_VERSION = 2;
const TEXT_STORE = 'text';
const IMAGE_STORE = 'images';
const QUEUE_STORE = 'queues';

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(TEXT_STORE)) {
        db.createObjectStore(TEXT_STORE, { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains(IMAGE_STORE)) {
        db.createObjectStore(IMAGE_STORE, { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains(QUEUE_STORE)) {
        db.createObjectStore(QUEUE_STORE, { keyPath: 'key' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('draft database failed'));
  });
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('draft request failed'));
  });
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error('draft write failed'));
    transaction.onabort = () => reject(transaction.error ?? new Error('draft write failed'));
  });
}

function createIndexedDbDraftStore(): DesktopSessionDraftStore {
  let dbPromise: Promise<IDBDatabase> | null = null;
  let queue: Promise<unknown> = Promise.resolve();
  const db = (): Promise<IDBDatabase> => {
    if (dbPromise === null) dbPromise = openDatabase();
    return dbPromise;
  };
  const serial = <T>(task: () => Promise<T>): Promise<T> => {
    const run = queue.then(task, task);
    queue = run.catch(() => undefined);
    return run;
  };

  return {
    loadText(key) {
      return serial(async () => {
        const database = await db();
        const transaction = database.transaction(TEXT_STORE, 'readonly');
        const row = await requestResult<{ key: string; text: string } | undefined>(
          transaction.objectStore(TEXT_STORE).get(key),
        );
        return row?.text ?? '';
      });
    },
    saveText(key, text) {
      return serial(async () => {
        const database = await db();
        const transaction = database.transaction(TEXT_STORE, 'readwrite');
        if (text.length === 0) {
          transaction.objectStore(TEXT_STORE).delete(key);
        } else {
          transaction.objectStore(TEXT_STORE).put({ key, text });
        }
        await transactionDone(transaction);
      });
    },
    loadImages(key) {
      return serial(async () => {
        const database = await db();
        const transaction = database.transaction(IMAGE_STORE, 'readonly');
        const row = await requestResult<{ key: string; images: DesktopDraftImageRecord[] } | undefined>(
          transaction.objectStore(IMAGE_STORE).get(key),
        );
        return row?.images ?? [];
      });
    },
    saveImages(key, images) {
      return serial(async () => {
        const database = await db();
        const transaction = database.transaction(IMAGE_STORE, 'readwrite');
        if (images.length === 0) {
          transaction.objectStore(IMAGE_STORE).delete(key);
        } else {
          transaction.objectStore(IMAGE_STORE).put({ key, images });
        }
        await transactionDone(transaction);
      });
    },
    loadQueue(key) {
      return serial(async () => {
        const database = await db();
        const transaction = database.transaction(QUEUE_STORE, 'readonly');
        const row = await requestResult<{ key: string; queue: unknown } | undefined>(
          transaction.objectStore(QUEUE_STORE).get(key),
        );
        return sanitizeSessionQueue(row?.queue);
      });
    },
    saveQueue(key, queue) {
      return serial(async () => {
        const database = await db();
        const transaction = database.transaction(QUEUE_STORE, 'readwrite');
        if (queue.length === 0) {
          transaction.objectStore(QUEUE_STORE).delete(key);
        } else {
          transaction.objectStore(QUEUE_STORE).put({
            key,
            queue: sanitizeSessionQueue(queue),
          });
        }
        await transactionDone(transaction);
      });
    },
  };
}

export function createMemoryDesktopDraftStore(): DesktopSessionDraftStore {
  const texts = new Map<string, string>();
  const images = new Map<string, DesktopDraftImageRecord[]>();
  const queues = new Map<string, SessionQueuedPrompt[]>();
  return {
    async loadText(key) {
      return texts.get(key) ?? '';
    },
    async saveText(key, text) {
      if (text.length === 0) texts.delete(key);
      else texts.set(key, text);
    },
    async loadImages(key) {
      return (images.get(key) ?? []).map((image) => ({ ...image }));
    },
    async saveImages(key, records) {
      if (records.length === 0) images.delete(key);
      else images.set(key, records.map((image) => ({ ...image })));
    },
    async loadQueue(key) {
      return sanitizeSessionQueue(queues.get(key) ?? []);
    },
    async saveQueue(key, queue) {
      if (queue.length === 0) queues.delete(key);
      else queues.set(key, sanitizeSessionQueue(queue));
    },
  };
}

export function createDesktopSessionDraftStore(): DesktopSessionDraftStore {
  if (typeof indexedDB === 'undefined') return createMemoryDesktopDraftStore();
  return createIndexedDbDraftStore();
}
