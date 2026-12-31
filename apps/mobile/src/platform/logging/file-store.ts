import { Directory, File, Paths } from 'expo-file-system';

export interface LogFileEntry {
  name: string;
  size: number;
}

/**
 * Minimal file-store port so the rotation/retention logic can be unit tested
 * without mounting native Expo modules.
 */
export interface LogFileStore {
  ensureReady(): void;
  list(): LogFileEntry[];
  append(name: string, content: string): Promise<void>;
  read(name: string): Promise<string>;
  writeTemp(name: string, content: string): Promise<string>;
  delete(name: string): void;
}

export const LOG_DIRECTORY = 'logs';
export const LOG_PREFIX = 'agentgo-';

export class ExpoLogFileStore implements LogFileStore {
  private readonly root = new Directory(Paths.document, LOG_DIRECTORY);

  ensureReady(): void {
    this.root.create({ intermediates: true, idempotent: true });
  }

  list(): LogFileEntry[] {
    if (!this.root.exists) return [];
    return this.root
      .list()
      .filter((entry): entry is File => entry instanceof File)
      .map((entry) => ({ name: entry.name, size: entry.size ?? 0 }));
  }

  async append(name: string, content: string): Promise<void> {
    const file = new File(this.root, name);
    if (!file.exists) file.create({ intermediates: true });
    await file.write(content, { append: true });
  }

  async read(name: string): Promise<string> {
    const file = new File(this.root, name);
    return file.exists ? file.text() : '';
  }

  async writeTemp(name: string, content: string): Promise<string> {
    const file = new File(Paths.cache, name);
    if (file.exists) file.delete();
    file.create({ intermediates: true });
    await file.write(content);
    return file.uri;
  }

  delete(name: string): void {
    const file = new File(this.root, name);
    if (file.exists) file.delete();
  }
}
