import type {
  MobileBranch,
  MobileModelAvailability,
  MobileOfficialSubscription,
  MobileProject,
  MobileProvider,
  MobileSession,
  MobileWorktree,
} from '@agentgo/core/mobile';

/**
 * 小型页面快照缓存。`SessionCache` 复用同一 SQLite 连接与 profile 隔离，
 * 项目/模型页面只依赖这个窄接口，便于测试注入。
 */
export interface DocumentCache {
  loadDocument<T>(profileKey: string, key: string): Promise<T | null>;
  saveDocument(profileKey: string, key: string, value: unknown): Promise<void>;
  deleteDocument(profileKey: string, key: string): Promise<void>;
}

export interface CachedProjects {
  projects: MobileProject[];
}

export interface CachedProjectSummary {
  project: MobileProject;
}

export interface CachedProjectRefs {
  branches: MobileBranch[];
  worktrees: MobileWorktree[];
}

export interface CachedProjectSessions {
  sessions: MobileSession[];
}

export interface CachedProviders {
  providers: MobileProvider[];
  officialSubscriptions: MobileOfficialSubscription[];
}

export interface CachedProviderSummary {
  provider: MobileProvider;
}

export interface CachedProviderModels {
  models: MobileModelAvailability[];
}

/** Key 带版本号，结构变化时可直接换版本而不迁移旧数据。 */
export const catalogCacheKeys = {
  projects: 'catalog.projects.v1',
  projectSummary: (projectId: string): string =>
    `catalog.project.${projectId}.summary.v1`,
  projectRefs: (projectId: string): string => `catalog.project.${projectId}.refs.v1`,
  projectSessions: (projectId: string): string =>
    `catalog.project.${projectId}.sessions.v1`,
  providers: 'catalog.providers.v1',
  providerSummary: (providerId: string): string =>
    `catalog.provider.${providerId}.summary.v1`,
  providerModels: (providerId: string): string =>
    `catalog.provider.${providerId}.models.v1`,
} as const;

/**
 * 从已缓存的项目摘要或项目列表快照中解析项目名；两处都没有时返回 undefined。
 * 读取失败按未命中处理，项目名只是会话头部的可选展示信息。
 */
export async function loadCachedProjectName(
  cache: DocumentCache,
  profileKey: string,
  projectId: string,
): Promise<string | undefined> {
  try {
    const summary = await cache.loadDocument<CachedProjectSummary>(
      profileKey,
      catalogCacheKeys.projectSummary(projectId),
    );
    const name = summary?.project?.name;
    if (typeof name === 'string' && name.length > 0) return name;
  } catch {
    // 缓存读取失败按未命中处理。
  }
  try {
    const cached = await cache.loadDocument<CachedProjects>(
      profileKey,
      catalogCacheKeys.projects,
    );
    const match = cached?.projects?.find((project) => project.id === projectId);
    if (typeof match?.name === 'string' && match.name.length > 0) return match.name;
  } catch {
    // 缓存读取失败按未命中处理。
  }
  return undefined;
}
