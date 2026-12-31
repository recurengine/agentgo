/** Coalesce concurrent asynchronous work per key (single-flight). */

export interface InflightOptions {
  /**
   * Start a new task even when one is already pending, replacing the entry.
   * Callers that force-refresh use this; the superseded task's completion does
   * not delete the newer one.
   */
  replace?: boolean;
}

export class InflightCache<K, V> {
  private readonly tasks = new Map<K, Promise<V>>();

  get(key: K): Promise<V> | undefined {
    return this.tasks.get(key);
  }

  run(key: K, task: () => Promise<V>, options: InflightOptions = {}): Promise<V> {
    const existing = this.tasks.get(key);
    if (existing !== undefined && options.replace !== true) return existing;
    const promise = Promise.resolve()
      .then(task)
      .finally(() => {
        if (this.tasks.get(key) === promise) this.tasks.delete(key);
      });
    this.tasks.set(key, promise);
    return promise;
  }

  delete(key: K): void {
    this.tasks.delete(key);
  }

  clear(): void {
    this.tasks.clear();
  }
}

export function createInflightCache<K, V>(): InflightCache<K, V> {
  return new InflightCache<K, V>();
}
