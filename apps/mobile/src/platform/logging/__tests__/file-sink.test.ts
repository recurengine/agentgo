import { FileLogSink } from '../file-sink.js';
import type { LogFileEntry, LogFileStore } from '../file-store.js';
import type { LogRecord } from '../types.js';

class FakeStore implements LogFileStore {
  readonly files = new Map<string, string>();
  readonly temp = new Map<string, string>();

  ensureReady(): void {
    // no-op
  }

  list(): LogFileEntry[] {
    return [...this.files.entries()].map(([name, content]) => ({
      name,
      size: content.length,
    }));
  }

  async append(name: string, content: string): Promise<void> {
    this.files.set(name, `${this.files.get(name) ?? ''}${content}`);
  }

  async read(name: string): Promise<string> {
    return this.files.get(name) ?? '';
  }

  async writeTemp(name: string, content: string): Promise<string> {
    this.temp.set(name, content);
    return `file:///tmp/${name}`;
  }

  delete(name: string): void {
    this.files.delete(name);
  }
}

function record(message = 'entry'): LogRecord {
  return {
    timestamp: Date.UTC(2026, 11, 14, 10, 0, 0),
    level: 'info',
    namespace: 'app',
    message,
  };
}

function sink(store: FakeStore, options: Partial<ConstructorParameters<typeof FileLogSink>[0]> = {}) {
  return new FileLogSink({
    store,
    now: () => new Date(2026, 11, 14, 10, 0, 0).getTime(),
    ...options,
  });
}

describe('[mobile-diagnostics/local-log-files] 日志文件写入', () => {
  it('写入当日文件并在超过上限后分片', async () => {
    const store = new FakeStore();
    const log = sink(store, { maxFileBytes: 10 });
    log.write(record('first'));
    await log.flush();
    log.write(record('second'));
    await log.flush();

    expect(store.files.get('agentgo-2026-12-14.log')).toBeDefined();
    expect(store.files.get('agentgo-2026-12-14.1.log')).toBeDefined();
  });
});

describe('[mobile-diagnostics/log-retention] 日志保留清理', () => {
  it('保留文件数不超过上限', async () => {
    const store = new FakeStore();
    store.files.set('agentgo-2026-12-14.log', '');
    for (let day = 1; day <= 12; day += 1) {
      const name = `agentgo-2026-11-${String(day).padStart(2, '0')}.log`;
      store.files.set(name, 'old');
    }
    const log = sink(store, { maxFiles: 3, maxAge: 365 * 24 * 60 * 60 * 1000 });
    log.write(record());
    await log.flush();

    expect(store.list().length).toBe(3);
    expect(store.list().some((entry) => entry.name === 'agentgo-2026-11-01.log')).toBe(false);
  });

  it('删除超过保留天数的文件', async () => {
    const store = new FakeStore();
    store.files.set('agentgo-2026-12-01.log', 'old');
    const log = sink(store, { maxAge: 7 * 24 * 60 * 60 * 1000 });
    log.write(record());
    await log.flush();

    expect(store.files.has('agentgo-2026-12-01.log')).toBe(false);
  });
});

describe('[mobile-diagnostics/help-feedback-email] 反馈日志导出', () => {
  it('合并最近日志为单个附件', async () => {
    const store = new FakeStore();
    store.files.set('agentgo-2026-12-13.log', 'older line\n');
    store.files.set('agentgo-2026-12-14.log', 'newer line\n');
    const log = sink(store);
    const bundle = await log.exportBundle();

    expect(bundle.uri).toContain('file:///tmp/agentgo-feedback-');
    const content = store.temp.get(bundle.name) ?? '';
    expect(content).toContain('== agentgo-2026-12-14.log ==');
    expect(content).toContain('newer line');
    expect(content).toContain('older line');
  });

  it('没有日志时仍生成可读附件', async () => {
    const store = new FakeStore();
    const log = sink(store);
    const bundle = await log.exportBundle();
    expect(store.temp.get(bundle.name)).toContain('(no entries)');
  });
});
