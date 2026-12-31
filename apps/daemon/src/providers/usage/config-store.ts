import type { SettingsRepository } from '../../store/index.js';
import type { CustomUsageRecipe } from '@agentgo/llm/usage';

const SETTINGS_KEY = 'provider_usage.configs';

export interface ProviderUsageConfigRecord {
  enabled?: boolean;
  adapter?: string;
  baseUrl?: string;
  variant?: 'personal' | 'team';
  organizationId?: string;
  projectId?: string;
  credentialRef?: string;
  template?: string;
  customRecipe?: CustomUsageRecipe;
}

type ConfigMap = Record<string, ProviderUsageConfigRecord>;

/** 用量查询配置独立于 provider 配置，按 providerId 存在 settings。 */
export class ProviderUsageConfigStore {
  constructor(private readonly settings: SettingsRepository) {}

  private readAll(): ConfigMap {
    return this.settings.get<ConfigMap>(SETTINGS_KEY) ?? {};
  }

  private writeAll(configs: ConfigMap): void {
    this.settings.set(SETTINGS_KEY, configs);
  }

  get(providerId: string): ProviderUsageConfigRecord | null {
    return this.readAll()[providerId] ?? null;
  }

  set(providerId: string, record: ProviderUsageConfigRecord): void {
    const configs = this.readAll();
    configs[providerId] = record;
    this.writeAll(configs);
  }

  delete(providerId: string): ProviderUsageConfigRecord | null {
    const configs = this.readAll();
    const existing = configs[providerId];
    if (existing === undefined) return null;
    delete configs[providerId];
    this.writeAll(configs);
    return existing;
  }
}
