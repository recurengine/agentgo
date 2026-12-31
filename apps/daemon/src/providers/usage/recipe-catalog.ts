import { BUNDLED_PRESET_CATALOG } from '@agentgo/llm/presets';
import { parseUsageRecipeCatalog, type UsageRecipe } from '@agentgo/llm/usage';
import type { SettingsRepository } from '../../store/index.js';

const SETTINGS_KEY = 'provider_usage.recipeCatalog';
const DEFAULT_TTL_MS = 60_000;

export interface UsageRecipeCatalogSource {
  version: string;
  entries: readonly unknown[];
}

export interface UsageRecipeCatalogSnapshot {
  recipes: readonly UsageRecipe[];
  version: string;
}

export interface ProviderUsageRecipeCatalogOptions {
  settings: SettingsRepository;
  load?: () => Promise<UsageRecipeCatalogSource>;
  /** 当前云服务器地址；切换服务器后不复用上一服务器缓存的规则。 */
  serverUrl?: () => string;
  now?: () => number;
  ttl?: number;
  bundled?: readonly UsageRecipe[];
}

interface StoredCatalog {
  version: string;
  entries: unknown[];
  fetchedAt: number;
  serverUrl: string;
}

interface MemoryCatalog {
  recipes: UsageRecipe[];
  version: string;
  fetchedAt: number;
  serverUrl: string;
}

function isStoredCatalog(value: unknown): value is StoredCatalog {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.version === 'string' &&
    Array.isArray(record.entries) &&
    typeof record.fetchedAt === 'number' &&
    Number.isFinite(record.fetchedAt) &&
    typeof record.serverUrl === 'string'
  );
}

/**
 * Daemon 侧的用量规则目录：通过既有 cloud gateway 拉取服务端目录并缓存，
 * 服务端不可达/返回空或无效规则时回退上次成功缓存，再回退内置规则。
 */
export class ProviderUsageRecipeCatalog {
  private readonly now: () => number;
  private readonly ttl: number;
  private readonly bundled: readonly UsageRecipe[];
  private memory: MemoryCatalog | null = null;

  constructor(private readonly options: ProviderUsageRecipeCatalogOptions) {
    this.now = options.now ?? Date.now;
    this.ttl = options.ttl ?? DEFAULT_TTL_MS;
    this.bundled = options.bundled ?? BUNDLED_PRESET_CATALOG.usageRecipes ?? [];
  }

  async get(): Promise<UsageRecipeCatalogSnapshot> {
    const now = this.now();
    const serverUrl = this.currentServerUrl();
    if (
      this.memory !== null &&
      this.memory.serverUrl === serverUrl &&
      now - this.memory.fetchedAt < this.ttl
    ) {
      return this.snapshot(this.memory);
    }
    if (this.memory !== null && this.memory.serverUrl !== serverUrl) {
      this.memory = null;
    }
    if (this.options.load !== undefined) {
      try {
        const source = await this.options.load();
        const parsed = parseUsageRecipeCatalog(source.entries);
        if (parsed.recipes.length > 0) {
          this.memory = {
            recipes: parsed.recipes,
            version: source.version,
            fetchedAt: now,
            serverUrl,
          };
          this.writeCache({
            version: source.version,
            entries: [...source.entries],
            fetchedAt: now,
            serverUrl,
          });
          return this.snapshot(this.memory);
        }
      } catch {
        // 服务端不可达或畸形时继续回退缓存/内置规则。
      }
    }
    const cached = this.memory ?? this.readCache(serverUrl);
    if (cached !== null) {
      this.memory = { ...cached, fetchedAt: now };
      return this.snapshot(this.memory);
    }
    this.memory = { recipes: [...this.bundled], version: '', fetchedAt: now, serverUrl };
    return this.snapshot(this.memory);
  }

  private snapshot(catalog: MemoryCatalog): UsageRecipeCatalogSnapshot {
    return { recipes: catalog.recipes, version: catalog.version };
  }

  private currentServerUrl(): string {
    return this.options.serverUrl?.() ?? '';
  }

  private readCache(serverUrl: string): MemoryCatalog | null {
    const raw = this.options.settings.get<unknown>(SETTINGS_KEY);
    if (!isStoredCatalog(raw) || raw.serverUrl !== serverUrl) return null;
    const parsed = parseUsageRecipeCatalog(raw.entries);
    if (parsed.recipes.length === 0) return null;
    return {
      recipes: parsed.recipes,
      version: raw.version,
      fetchedAt: raw.fetchedAt,
      serverUrl: raw.serverUrl,
    };
  }

  private writeCache(catalog: StoredCatalog): void {
    this.options.settings.set(SETTINGS_KEY, catalog);
  }
}
