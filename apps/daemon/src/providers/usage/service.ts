import { createInflightCache } from '@agentgo/core/async';
import type { CredentialVault } from '@agentgo/core/credentials';
import {
  CUSTOM_USAGE_ADAPTER_ID,
  createCustomRecipeAdapter,
  createRecipeAdapter,
  detectUsageAdapter,
  detectUsageRecipe,
  recipeAdapterOptions,
  usageAdapterById,
  usageAdapterOptions,
  usageTemplateById,
  usageTemplateOptions,
  UsageFailure,
  UsageTransportError,
  validateCustomUsageRecipe,
  type CustomUsageRecipe,
  type UsageAdapter,
  type UsageReason,
  type UsageRecipe,
  type UsageReport,
} from '@agentgo/llm/usage';
import { BUNDLED_PRESET_CATALOG } from '@agentgo/llm/presets';
import { DaemonError } from '../../errors.js';
import type { SettingsRepository } from '../../store/index.js';
import type { UsageRef, UsageSnapshot } from '../../usage/snapshot.js';
import type { ProviderService } from '../service.js';
import type { CatalogProvider, ProviderEndpoint } from '@agentgo/llm/model';
import { ProviderUsageConfigStore } from './config-store.js';
import type { ProviderUsageConfigRecord } from './config-store.js';
import { createUsageHttp } from './http.js';

const PROTOCOL_ORDER = [
  'openai_chat',
  'anthropic_messages',
  'openai_responses',
  'gemini_generate_content',
] as const;

const DEFAULT_TTL_MS = 60_000;
const DEFAULT_STALE_MS = 10 * 60_000;

export type ProviderUsageRef = UsageRef;
export type ProviderUsageSnapshot = UsageSnapshot;

export interface ProviderUsageConfigView {
  enabled: boolean;
  adapter: string;
  baseUrl: string;
  variant: string;
  organizationId: string;
  projectId: string;
  hasExtraCredentials: boolean;
  detectedAdapter: string;
  adapters: Array<{ id: string; label: string }>;
  template: string;
  customRecipeJson: string;
  templates: Array<{ id: string; label: string; recipeJson: string }>;
}

export interface SetProviderUsageConfigInput {
  providerId: string;
  enabled: boolean;
  adapter: string;
  baseUrl: string;
  variant: string;
  organizationId: string;
  projectId: string;
  accessKeyId: string;
  secretAccessKey: string;
  clearExtraCredentials: boolean;
  template?: string;
  customRecipeJson?: string;
}

export interface UsageRecipeCatalogLike {
  get(): Promise<{ recipes: readonly UsageRecipe[]; version?: string }>;
}

export interface ProviderUsageServiceOptions {
  providers: ProviderService;
  settings: SettingsRepository;
  vault: CredentialVault;
  /** Resolves a provider key reference to a usable credential (OAuth tokens are refreshed). */
  resolveCredential?: (keyRef: string) => Promise<string | null>;
  fetch?: typeof globalThis.fetch;
  now?: () => number;
  allowLoopback?: boolean;
  ttl?: number;
  stale?: number;
  http?: ReturnType<typeof createUsageHttp>;
  recipeCatalog?: UsageRecipeCatalogLike;
}

const bundledRecipeCatalog: UsageRecipeCatalogLike = {
  get: async () => ({ recipes: BUNDLED_PRESET_CATALOG.usageRecipes ?? [] }),
};

interface CacheEntry {
  fingerprint: string;
  snapshot: ProviderUsageSnapshot;
  queriedAt: number;
  lastSuccess?: { usage: UsageReport; fetchedAt: number };
  lastSuccessAt?: number;
}

function preferredEndpoint(provider: CatalogProvider): ProviderEndpoint | undefined {
  for (const protocol of PROTOCOL_ORDER) {
    const endpoint = provider.endpoints.find((item) => item.protocol === protocol);
    if (endpoint !== undefined) return endpoint;
  }
  return provider.endpoints[0];
}

function unsupported(id: string, reason: UsageReason = 'unsupported_provider'): ProviderUsageSnapshot {
  return {
    ref: { kind: 'added_provider', id },
    usage: { state: 'unsupported', reason, amounts: [], windows: [] },
    fetchedAt: 0,
    stale: false,
  };
}

function fingerprintFor(
  provider: CatalogProvider,
  config: ProviderUsageConfigRecord | null,
): string {
  return JSON.stringify({
    keyRef: provider.keyRef ?? '',
    endpoints: provider.endpoints,
    config,
  });
}

export class ProviderUsageService {
  private readonly configStore: ProviderUsageConfigStore;
  private readonly http: ReturnType<typeof createUsageHttp>;
  private readonly cache = new Map<string, CacheEntry>();
  private readonly inflight = createInflightCache<string, ProviderUsageSnapshot>();
  private readonly now: () => number;
  private readonly ttl: number;
  private readonly stale: number;
  private readonly recipeCatalog: UsageRecipeCatalogLike;
  private readonly resolveCredential: (keyRef: string) => Promise<string | null>;

  constructor(private readonly options: ProviderUsageServiceOptions) {
    this.configStore = new ProviderUsageConfigStore(options.settings);
    this.recipeCatalog = options.recipeCatalog ?? bundledRecipeCatalog;
    this.http =
      options.http ??
      createUsageHttp({
        ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
        ...(options.allowLoopback === undefined ? {} : { allowLoopback: options.allowLoopback }),
      });
    this.now = options.now ?? Date.now;
    this.ttl = options.ttl ?? DEFAULT_TTL_MS;
    this.stale = options.stale ?? DEFAULT_STALE_MS;
    this.resolveCredential =
      options.resolveCredential ?? ((keyRef) => options.vault.get(keyRef));
  }

  async list(refresh = false): Promise<ProviderUsageSnapshot[]> {
    const providers = this.options.providers.listProviders();
    const results: ProviderUsageSnapshot[] = new Array(providers.length);
    let cursor = 0;
    const workers = Array.from(
      { length: Math.min(4, Math.max(1, providers.length)) },
      async () => {
        for (;;) {
          const index = cursor;
          cursor += 1;
          const provider = providers[index];
          if (provider === undefined) return;
          try {
            results[index] = await this.get(provider.providerId, refresh);
          } catch {
            results[index] = unsupported(provider.providerId);
          }
        }
      },
    );
    await Promise.all(workers);
    return results;
  }

  async get(providerId: string, refresh = false): Promise<ProviderUsageSnapshot> {
    return this.inflight.run(providerId, () => this.query(providerId, refresh), {
      replace: refresh,
    });
  }

  private async query(providerId: string, refresh: boolean): Promise<ProviderUsageSnapshot> {
    let provider: CatalogProvider;
    try {
      provider = this.options.providers.getProvider(providerId);
    } catch (error) {
      if (error instanceof DaemonError && error.code === 'not_found') {
        throw error;
      }
      throw error;
    }
    if (provider.kind !== 'custom') return unsupported(providerId);

    const config = this.configStore.get(providerId);
    if (config?.enabled === false) {
      return {
        ref: { kind: 'added_provider', id: providerId },
        usage: { state: 'unsupported', reason: 'disabled', amounts: [], windows: [] },
        fetchedAt: this.now(),
        stale: false,
      };
    }

    const endpoint = preferredEndpoint(provider);
    const fingerprint = fingerprintFor(provider, config);
    const now = this.now();
    const cached = this.cache.get(providerId);
    if (
      !refresh &&
      cached !== undefined &&
      cached.fingerprint === fingerprint &&
      now - cached.queriedAt < this.ttl
    ) {
      return cached.snapshot;
    }

    const { recipes } = await this.recipeCatalog.get();
    const adapter = this.resolveAdapter(provider, config, recipes);
    if (adapter === null) {
      const snapshot = unsupported(providerId);
      this.cache.set(providerId, {
        fingerprint,
        snapshot,
        queriedAt: now,
      });
      return snapshot;
    }

    const keyRef = endpoint?.keyRef ?? provider.keyRef;
    const apiKey =
      keyRef === undefined ? '' : ((await this.resolveCredential(keyRef)) ?? '');

    let extraCredentials: { accessKeyId: string; secretAccessKey: string } | undefined;
    if (config?.credentialRef !== undefined) {
      const raw = await this.options.vault.get(config.credentialRef);
      if (raw !== null) {
        try {
          const parsed = JSON.parse(raw) as Record<string, unknown>;
          const accessKeyId = typeof parsed.accessKeyId === 'string' ? parsed.accessKeyId : '';
          const secretAccessKey =
            typeof parsed.secretAccessKey === 'string' ? parsed.secretAccessKey : '';
          if (accessKeyId.length > 0 && secretAccessKey.length > 0) {
            extraCredentials = { accessKeyId, secretAccessKey };
          }
        } catch {
          // 额外凭据格式损坏时按未配置处理，由适配器返回稳定原因。
        }
      }
    }

    const baseUrl = (config?.baseUrl ?? endpoint?.baseUrl ?? '').replace(/\/+$/, '');
    try {
      const usage = await adapter.query(
        {
          apiKey,
          baseUrl,
          ...(provider.presetId === undefined ? {} : { presetId: provider.presetId }),
          ...(config?.variant === undefined ? {} : { variant: config.variant }),
          ...(config?.organizationId === undefined
            ? {}
            : { organizationId: config.organizationId }),
          ...(config?.projectId === undefined ? {} : { projectId: config.projectId }),
          ...(extraCredentials === undefined ? {} : { extraCredentials }),
          now: now,
        },
        this.http,
      );
      const snapshot: ProviderUsageSnapshot = {
        ref: { kind: 'added_provider', id: providerId },
        usage,
        fetchedAt: now,
        stale: false,
      };
      this.cache.set(providerId, {
        fingerprint,
        snapshot,
        queriedAt: now,
        lastSuccess: { usage, fetchedAt: now },
        lastSuccessAt: now,
      });
      return snapshot;
    } catch (error) {
      return this.failed(
        providerId,
        fingerprint,
        cached,
        this.reasonFor(error),
      );
    }
  }

  private resolveAdapter(
    provider: CatalogProvider,
    config: ProviderUsageConfigRecord | null,
    recipes: readonly UsageRecipe[],
  ): UsageAdapter | null {
    const manualAdapter =
      config?.adapter !== undefined && config.adapter.length > 0 && config.adapter !== 'auto'
        ? config.adapter
        : null;
    if (manualAdapter !== null && manualAdapter !== CUSTOM_USAGE_ADAPTER_ID) {
      const recipe = recipes.find((item) => item.recipeId === manualAdapter);
      if (recipe !== undefined) return createRecipeAdapter(recipe);
      return usageAdapterById(manualAdapter);
    }
    if (config?.customRecipe !== undefined) {
      return createCustomRecipeAdapter(config.customRecipe, provider.providerId);
    }
    if (manualAdapter === CUSTOM_USAGE_ADAPTER_ID) return null;
    const endpoint = preferredEndpoint(provider);
    if (endpoint === undefined) return null;
    const baseUrl = config?.baseUrl ?? endpoint.baseUrl;
    const recipe = detectUsageRecipe(recipes, {
      ...(provider.presetId === undefined ? {} : { presetId: provider.presetId }),
      baseUrl,
    });
    if (recipe !== null) return createRecipeAdapter(recipe);
    const detected = detectUsageAdapter({
      ...(provider.presetId === undefined ? {} : { presetId: provider.presetId }),
      baseUrl,
    });
    return detected === null ? null : usageAdapterById(detected.adapterId);
  }

  private reasonFor(error: unknown): UsageReason {
    if (error instanceof UsageFailure) return error.reason;
    if (error instanceof UsageTransportError) return error.reason;
    return 'upstream_error';
  }

  private failed(
    providerId: string,
    fingerprint: string,
    cached: CacheEntry | undefined,
    reason: UsageReason,
  ): ProviderUsageSnapshot {
    const now = this.now();
    const lastSuccess = cached?.lastSuccess;
    if (
      lastSuccess !== undefined &&
      cached?.lastSuccessAt !== undefined &&
      now - cached.lastSuccessAt <= this.stale
    ) {
      const snapshot: ProviderUsageSnapshot = {
        ref: { kind: 'added_provider', id: providerId },
        usage: lastSuccess.usage,
        fetchedAt: lastSuccess.fetchedAt,
        stale: true,
        staleReason: reason,
      };
      this.cache.set(providerId, {
        fingerprint,
        snapshot,
        queriedAt: now,
        lastSuccess,
        lastSuccessAt: cached.lastSuccessAt,
      });
      return snapshot;
    }
    const usage: UsageReport = {
      state: 'unavailable',
      reason,
      amounts: [],
      windows: [],
    };
    const snapshot: ProviderUsageSnapshot = {
      ref: { kind: 'added_provider', id: providerId },
      usage,
      fetchedAt: now,
      stale: false,
    };
    this.cache.set(providerId, { fingerprint, snapshot, queriedAt: now });
    return snapshot;
  }

  async getConfig(providerId: string): Promise<ProviderUsageConfigView> {
    const provider = this.options.providers.getProvider(providerId);
    if (provider.kind !== 'custom') {
      throw new DaemonError('not_found', `provider not found: ${providerId}`);
    }
    const record = this.configStore.get(providerId);
    const endpoint = preferredEndpoint(provider);
    const { recipes } = await this.recipeCatalog.get();
    const customRecipe = record?.customRecipe;
    let detectedAdapter = '';
    if (customRecipe !== undefined) {
      detectedAdapter = CUSTOM_USAGE_ADAPTER_ID;
    } else if (endpoint !== undefined) {
      const recipe = detectUsageRecipe(recipes, {
        ...(provider.presetId === undefined ? {} : { presetId: provider.presetId }),
        baseUrl: endpoint.baseUrl,
      });
      const detected =
        recipe === null
          ? detectUsageAdapter({
              ...(provider.presetId === undefined ? {} : { presetId: provider.presetId }),
              baseUrl: endpoint.baseUrl,
            })
          : null;
      detectedAdapter = recipe?.recipeId ?? detected?.adapterId ?? '';
    }
    const hasExtraCredentials =
      record?.credentialRef !== undefined &&
      (await this.options.vault.get(record.credentialRef)) !== null;
    const recipeOptions = recipeAdapterOptions(recipes);
    const customOptions =
      customRecipe === undefined
        ? []
        : [{ id: CUSTOM_USAGE_ADAPTER_ID, label: customRecipe.label }];
    const customIds = new Set(customOptions.map((item) => item.id));
    const reservedIds = new Set([
      ...customIds,
      ...recipeOptions.map((item) => item.id),
    ]);
    const adapters = [
      ...customOptions,
      ...recipeOptions.filter((item) => !customIds.has(item.id)),
      ...usageAdapterOptions()
        .filter((item) => !reservedIds.has(item.id))
        .map((item) => ({ id: item.id, label: item.label })),
    ];
    return {
      enabled: record?.enabled !== false,
      adapter: record?.adapter ?? '',
      baseUrl: record?.baseUrl ?? '',
      variant: record?.variant ?? '',
      organizationId: record?.organizationId ?? '',
      projectId: record?.projectId ?? '',
      hasExtraCredentials,
      detectedAdapter,
      adapters,
      template: record?.template ?? '',
      customRecipeJson:
        customRecipe === undefined ? '' : JSON.stringify(customRecipe),
      templates: usageTemplateOptions(),
    };
  }

  async setConfig(input: SetProviderUsageConfigInput): Promise<ProviderUsageConfigView> {
    const provider = this.options.providers.getProvider(input.providerId);
    if (provider.kind !== 'custom') {
      throw new DaemonError('not_found', `provider not found: ${input.providerId}`);
    }
    const templateInput = (input.template ?? '').trim();
    const customRecipeJson = (input.customRecipeJson ?? '').trim();
    let template = templateInput;
    let customRecipe: CustomUsageRecipe | undefined;
    if (template.length > 0 && usageTemplateById(template) === null) {
      throw new DaemonError('invalid_argument', `unknown usage template: ${template}`);
    }
    if (customRecipeJson.length > 0) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(customRecipeJson);
      } catch {
        throw new DaemonError('invalid_argument', 'custom usage recipe must be valid JSON');
      }
      const errors = validateCustomUsageRecipe(parsed);
      if (errors.length > 0) {
        throw new DaemonError(
          'invalid_argument',
          `invalid custom usage recipe: ${errors[0] ?? 'invalid'}`,
        );
      }
      customRecipe = parsed as CustomUsageRecipe;
      if (template.length === 0) template = 'custom';
    } else if (template.length > 0) {
      throw new DaemonError(
        'invalid_argument',
        'custom usage recipe is required when a template is selected',
      );
    }
    const adapter = input.adapter.trim();
    if (adapter.length > 0 && adapter !== 'auto') {
      if (adapter === CUSTOM_USAGE_ADAPTER_ID) {
        if (customRecipe === undefined) {
          throw new DaemonError('invalid_argument', `unknown usage adapter: ${adapter}`);
        }
      } else {
        const { recipes } = await this.recipeCatalog.get();
        const knownRecipe = recipes.some((recipe) => recipe.recipeId === adapter);
        if (!knownRecipe && usageAdapterById(adapter) === null) {
          throw new DaemonError('invalid_argument', `unknown usage adapter: ${adapter}`);
        }
      }
    }
    const baseUrl = input.baseUrl.trim();
    if (baseUrl.length > 0) {
      try {
        const url = new URL(baseUrl);
        if (url.protocol !== 'http:' && url.protocol !== 'https:') {
          throw new Error('invalid protocol');
        }
      } catch {
        throw new DaemonError('invalid_argument', 'usage base url must be http(s)');
      }
    }
    const variant = input.variant.trim();
    if (variant.length > 0 && variant !== 'personal' && variant !== 'team') {
      throw new DaemonError('invalid_argument', `unknown usage variant: ${variant}`);
    }
    const organizationId = input.organizationId.trim();
    const projectId = input.projectId.trim();
    if (variant === 'team' && (organizationId.length === 0 || projectId.length === 0)) {
      throw new DaemonError(
        'invalid_argument',
        'zhipu team usage requires organizationId and projectId',
      );
    }

    const existing = this.configStore.get(input.providerId);
    let credentialRef = existing?.credentialRef;
    const accessKeyId = input.accessKeyId.trim();
    const secretAccessKey = input.secretAccessKey.trim();
    if (input.clearExtraCredentials && credentialRef !== undefined) {
      await this.options.vault.delete(credentialRef);
      credentialRef = undefined;
    } else if (accessKeyId.length > 0 || secretAccessKey.length > 0) {
      if (accessKeyId.length === 0 || secretAccessKey.length === 0) {
        throw new DaemonError('invalid_argument', 'accessKeyId and secretAccessKey are both required');
      }
      const nextRef = await this.options.vault.put(
        JSON.stringify({ accessKeyId, secretAccessKey }),
      );
      if (credentialRef !== undefined) await this.options.vault.delete(credentialRef);
      credentialRef = nextRef;
    }

    const record: ProviderUsageConfigRecord = {
      enabled: input.enabled,
      ...(adapter.length === 0 ? {} : { adapter }),
      ...(baseUrl.length === 0 ? {} : { baseUrl }),
      ...(variant.length === 0 ? {} : { variant: variant as 'personal' | 'team' }),
      ...(organizationId.length === 0 ? {} : { organizationId }),
      ...(projectId.length === 0 ? {} : { projectId }),
      ...(credentialRef === undefined ? {} : { credentialRef }),
      ...(customRecipe === undefined ? {} : { template, customRecipe }),
    };
    this.configStore.set(input.providerId, record);
    this.invalidate(input.providerId);
    return this.getConfig(input.providerId);
  }

  invalidate(providerId: string): void {
    this.cache.delete(providerId);
  }

  async removeProvider(providerId: string): Promise<void> {
    const record = this.configStore.delete(providerId);
    if (record?.credentialRef !== undefined) {
      await this.options.vault.delete(record.credentialRef);
    }
    this.cache.delete(providerId);
    this.inflight.delete(providerId);
  }
}
