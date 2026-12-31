import {
  catalogCacheKeys,
  loadCachedProjectName,
  type DocumentCache,
} from '../catalog-cache';

function createDocumentCache(initial: Record<string, unknown> = {}): DocumentCache {
  const documents = new Map<string, unknown>(Object.entries(initial));
  return {
    async loadDocument<T>(_profileKey: string, key: string): Promise<T | null> {
      return (documents.get(key) as T | undefined) ?? null;
    },
    async saveDocument(_profileKey: string, key: string, value: unknown): Promise<void> {
      documents.set(key, value);
    },
    async deleteDocument(_profileKey: string, key: string): Promise<void> {
      documents.delete(key);
    },
  };
}

const profile = 'profile-1';

describe('[mobile-workspace/session-header-stable] 会话项目名缓存解析', () => {
  it('优先读取项目摘要缓存中的项目名', async () => {
    const cache = createDocumentCache({
      [catalogCacheKeys.projectSummary('p1')]: {
        project: { id: 'p1', name: 'Summary Project' },
      },
      [catalogCacheKeys.projects]: {
        projects: [{ id: 'p1', name: 'List Project' }],
      },
    });
    await expect(loadCachedProjectName(cache, profile, 'p1')).resolves.toBe(
      'Summary Project',
    );
  });

  it('摘要缺失时回退到项目列表缓存', async () => {
    const cache = createDocumentCache({
      [catalogCacheKeys.projects]: {
        projects: [
          { id: 'p0', name: 'Other' },
          { id: 'p1', name: 'List Project' },
        ],
      },
    });
    await expect(loadCachedProjectName(cache, profile, 'p1')).resolves.toBe(
      'List Project',
    );
  });

  it('缓存没有该项目时返回 undefined', async () => {
    const cache = createDocumentCache();
    await expect(loadCachedProjectName(cache, profile, 'p1')).resolves.toBeUndefined();
  });

  it('缓存读取抛错时按未命中处理', async () => {
    const cache: DocumentCache = {
      loadDocument: async () => {
        throw new Error('corrupt');
      },
      saveDocument: async () => undefined,
      deleteDocument: async () => undefined,
    };
    await expect(loadCachedProjectName(cache, profile, 'p1')).resolves.toBeUndefined();
  });
});
