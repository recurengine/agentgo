import {
  DEFAULT_MODEL_REF,
  agentProfile,
  authStyleFor,
  computeAvailability,
  effectiveAuthStyle,
  effectiveCapabilities,
  endpointForProtocol,
  findModel,
  mergeCatalog,
  nearestLowerEffort,
  normalizeCustomProvider,
  resolveTurnSnapshot,
  sameModelRef,
  validateCustomProvider,
  type AgentModelProfile,
  type AuthStyle,
  type CatalogProvider,
  type CustomProvider,
  type DesiredModel,
  type EffortLevel,
  type ModelAvailability,
  type ModelCapabilities,
  type ModelRef,
  type NativeAuthStatus,
  type Protocol,
  type ProtocolBinding,
  type ProviderModel,
  type ResolveSnapshotInput,
  type SnapshotResolution,
} from '@agentgo/llm/model';
import { BUNDLED_PRESET_CATALOG, findPreset, presetDefaults } from '@agentgo/llm/presets';
import type { CredentialVault } from '@agentgo/core/credentials';
import type {
  AgentModelCatalog,
  AgentModelEntry,
} from '@agentgo/provider';
import type { AgentModelProbe } from '../agents/models.js';
import {
  KNOWN_AGENTS,
  agentUsesOfficialCatalog,
  nativeModelIdsForAgent,
  officialProviderForAgent,
} from '../agents/catalog.js';
import { DaemonError } from '../errors.js';
import type { DaemonDatabase } from '../store/index.js';
import { ProviderRepository, SettingsRepository } from '../store/index.js';

export interface UpsertProviderEndpointInput {
  protocol: Protocol;
  baseUrl: string;
  authStyle?: AuthStyle;
  authHeader?: string;
  headers?: Record<string, string>;
  query?: Record<string, string>;
  extraBody?: Record<string, unknown>;
  allowLoopback?: boolean;
  apiKey?: string;
  keyRef?: string;
}

export interface UpsertProviderModelInput {
  modelId: string;
  upstreamModelId?: string;
  capabilities?: Partial<ModelCapabilities>;
  bindings?: ProtocolBinding[];
}

export interface UpsertProviderInput {
  providerId?: string;
  name: string;
  apiKey?: string;
  credentialRef?: string;
  endpoints: UpsertProviderEndpointInput[];
  models: UpsertProviderModelInput[];
  presetId?: string;
  regionId?: string;
  category?: string;
  defaultModelId?: string;
  defaultEffort?: EffortLevel;
}

export interface ListedModel {
  modelRef: ModelRef;
  providerName: string;
  providerOfficial: boolean;
  vision: boolean;
  availability: ModelAvailability;
}

/** 供应商预设声明的默认选择；只包含当前供应商实际提供的默认模型。 */
export interface ProviderModelDefaults {
  providerId: string;
  modelId: string;
  effort?: EffortLevel;
}

/**
 * Resolution of the implicit default model used when a client creates a
 * session without an explicit model. `availability` may be `unavailable`:
 * creation still succeeds and the send gate rejects turns instead.
 */
export interface ImplicitDefaultResolution {
  modelRef: ModelRef;
  effort: EffortLevel;
  availability: ModelAvailability;
}

/**
 * Per-Agent routing context used for availability.
 * `nativeAuth` is the CLI login state; `unknown` never blocks.
 */
export interface AgentRouteContext {
  gatewayRouting: boolean;
  nativeAuth: NativeAuthStatus;
}

const defaultCapabilities: ModelCapabilities = {
  toolCalling: true,
  vision: false,
  reasoning: false,
  contextWindow: 128_000,
  effortLevels: ['low', 'medium', 'high'],
};

const defaultEffort: EffortLevel = 'medium';

function protocolForAgent(agentId: string): Protocol {
  if (agentId === 'codex' || agentId.startsWith('codex')) return 'openai_responses';
  if (agentId === 'gemini') return 'gemini_generate_content';
  if (
    agentId === 'opencode' ||
    agentId === 'qwen' ||
    agentId === 'kimi' ||
    agentId === 'deepseek'
  ) {
    return 'openai_chat';
  }
  return 'anthropic_messages';
}

export class ProviderService {
  private readonly providers: ProviderRepository;
  private readonly settings: SettingsRepository;
  /** Last known official CLI catalogs keyed by builtin provider id. */
  private readonly officialCatalogs = new Map<string, AgentModelCatalog>();

  constructor(
    db: DaemonDatabase,
    private readonly vault: CredentialVault,
    private readonly now: () => number = Date.now,
    private readonly modelProbe?: AgentModelProbe,
  ) {
    this.providers = new ProviderRepository(db);
    this.settings = new SettingsRepository(db);
  }

  customProviders(): CustomProvider[] {
    return this.providers.list();
  }

  catalog(): CatalogProvider[] {
    return mergeCatalog(this.customProviders()).map((provider) =>
      this.overlayOfficialModels(provider),
    );
  }

  listProviders(): CustomProvider[] {
    return this.customProviders();
  }

  /**
   * Catalog used for per-Agent availability. Synthetic mappings (opencode)
   * keep the static builtin list so another Agent's discovered catalog is not
   * attributed to them.
   */
  private catalogForAgent(agentId: string): CatalogProvider[] {
    const merged = mergeCatalog(this.customProviders());
    return agentUsesOfficialCatalog(agentId)
      ? merged.map((provider) => this.overlayOfficialModels(provider))
      : merged;
  }

  getProvider(providerId: string): CatalogProvider {
    const provider = this.catalog().find((item) => item.providerId === providerId);
    if (provider === undefined) {
      throw new DaemonError('not_found', `provider not found: ${providerId}`);
    }
    // The legacy `default` entry stays resolvable internally but is not part
    // of the provider detail surface.
    return provider.kind === 'builtin'
      ? { ...provider, models: provider.models.filter((model) => model.hidden !== true) }
      : provider;
  }

  private overlayOfficialModels(provider: CatalogProvider): CatalogProvider {
    if (provider.kind !== 'builtin') return provider;
    const catalog = this.officialCatalogs.get(provider.providerId);
    if (catalog === undefined || catalog.state !== 'ready' || catalog.models.length === 0) {
      return provider;
    }
    const sentinel = provider.models.find((model) => model.modelId === 'default');
    return {
      ...provider,
      models: [
        ...catalog.models.map((entry) => this.providerModelFromAgent(entry)),
        ...(sentinel === undefined ? [] : [{ ...sentinel, hidden: true }]),
      ],
    };
  }

  private providerModelFromAgent(entry: AgentModelEntry): ProviderModel {
    return {
      modelId: entry.modelId,
      upstreamModelId: entry.modelId,
      capabilities: {
        toolCalling: entry.toolCalling ?? true,
        vision: entry.vision ?? false,
        reasoning: entry.reasoning ?? true,
        contextWindow: entry.contextWindow ?? 200_000,
        effortLevels:
          entry.effortLevels !== undefined && entry.effortLevels.length > 0
            ? entry.effortLevels
            : ['low', 'medium', 'high'],
      },
      bindings: [],
    };
  }

  private async ensureOfficialCatalog(agentId: string): Promise<void> {
    const providerId = officialProviderForAgent(agentId);
    if (
      providerId === undefined ||
      providerId === 'fake' ||
      !agentUsesOfficialCatalog(agentId) ||
      this.modelProbe === undefined
    ) {
      return;
    }
    // Prefer the cached local catalog; the probe falls back to its own snapshot.
    const catalog = await this.modelProbe.modelsFor(agentId);
    // Keep the last known good catalog when a refresh fails transiently so
    // the selector does not flip between discovered and static lists.
    if (catalog.state === 'ready' && catalog.models.length > 0) {
      this.officialCatalogs.set(providerId, catalog);
    } else if (catalog.code === 'agent_not_installed') {
      this.officialCatalogs.delete(providerId);
    }
  }

  /** Drop an overlay after an Agent is installed, upgraded or removed. */
  invalidateOfficialCatalog(agentId?: string): void {
    if (agentId === undefined) {
      this.officialCatalogs.clear();
      return;
    }
    const providerId = officialProviderForAgent(agentId);
    if (providerId !== undefined) this.officialCatalogs.delete(providerId);
  }

  private async ensureOfficialCatalogForProvider(providerId: string): Promise<void> {
    const agent = KNOWN_AGENTS.find(
      (candidate) =>
        candidate.officialProviderId === providerId && candidate.id !== 'opencode',
    );
    if (agent !== undefined) await this.ensureOfficialCatalog(agent.id);
  }

  agentProfileFor(agentId: string, route: AgentRouteContext): AgentModelProfile {
    const officialProviderId = officialProviderForAgent(agentId);
    const officialCatalog =
      officialProviderId === undefined || !agentUsesOfficialCatalog(agentId)
        ? undefined
        : this.officialCatalogs.get(officialProviderId);
    const nativeModelIds = nativeModelIdsForAgent(agentId, officialCatalog);
    return agentProfile(agentId, protocolForAgent(agentId), {
      requiresToolCalling: true,
      minContextWindow: 8_000,
      supportsModelSwitch: true,
      switchMode: 'perTurn',
      gatewayRouting: route.gatewayRouting,
      ...(officialProviderId === undefined ? {} : { officialProviderId }),
      nativeAuth: route.nativeAuth,
      ...(nativeModelIds === undefined ? {} : { nativeModelIds }),
    });
  }

  configuredDefaultModel(): DesiredModel | null {
    return this.settings.get<DesiredModel>('default_model');
  }

  private configuredDefaultFor(agentId?: string): DesiredModel | null {
    const configured = this.configuredDefaultModel();
    if (configured === null) return null;
    const found = findModel(this.catalog(), configured.modelRef);
    // A builtin default belonging to another Agent must not be reused: it
    // would point the target Agent at a vendor it has no login for.
    const belongsToAgent =
      found !== null &&
      (found.provider.kind === 'custom' ||
        found.provider.providerId === officialProviderForAgent(agentId));
    return belongsToAgent ? configured : null;
  }

  private officialDefaultFor(agentId?: string): DesiredModel {
    const officialProviderId = officialProviderForAgent(agentId);
    if (officialProviderId === undefined || officialProviderId === 'fake') {
      return {
        modelRef: DEFAULT_MODEL_REF,
        effort: defaultEffort,
        source: 'default',
        updatedAt: this.now(),
      };
    }
    const catalog = agentUsesOfficialCatalog(agentId)
      ? this.officialCatalogs.get(officialProviderId)
      : undefined;
    if (catalog !== undefined && catalog.state === 'ready' && catalog.models.length > 0) {
      const defaultId =
        catalog.defaultModelId !== undefined &&
        catalog.models.some((model) => model.modelId === catalog.defaultModelId)
          ? catalog.defaultModelId
          : catalog.models[0]?.modelId;
      if (defaultId !== undefined) {
        return {
          modelRef: { providerId: officialProviderId, modelId: defaultId },
          effort: defaultEffort,
          source: 'default',
          updatedAt: this.now(),
        };
      }
    }
    // No discovery yet: Codex/Claude can select a concrete static model;
    // ACP CLIs keep the sentinel until they advertise a catalog.
    if (nativeModelIdsForAgent(agentId, undefined) === undefined) {
      const provider = this.catalog().find(
        (candidate) => candidate.providerId === officialProviderId,
      );
      const firstVisible = provider?.models.find((model) => model.hidden !== true);
      if (firstVisible !== undefined) {
        return {
          modelRef: { providerId: officialProviderId, modelId: firstVisible.modelId },
          effort: defaultEffort,
          source: 'default',
          updatedAt: this.now(),
        };
      }
    }
    return {
      modelRef: { providerId: officialProviderId, modelId: 'default' },
      effort: defaultEffort,
      source: 'default',
      updatedAt: this.now(),
    };
  }

  defaultDesiredModel(agentId?: string): DesiredModel {
    return this.configuredDefaultFor(agentId) ?? this.officialDefaultFor(agentId);
  }

  /**
   * Resolves the default for a session created without an explicit model.
   * Prefers the configured default, then the Agent's official default, then
   * the first available model in ListModels order. When nothing is available
   * it still returns the static default (unavailable), because session
   * creation must not be gated by model availability; the send gate rejects
   * turns instead.
   */
  async resolveImplicitDefault(
    agentId: string,
    route: AgentRouteContext,
    preferredEffort?: EffortLevel,
  ): Promise<ImplicitDefaultResolution> {
    await this.ensureOfficialCatalog(agentId);
    const configured = this.configuredDefaultFor(agentId);
    const official = this.officialDefaultFor(agentId);
    const baseEffort = preferredEffort ?? configured?.effort ?? official.effort;
    const candidates: DesiredModel[] = [];
    for (const candidate of [configured, official]) {
      if (candidate === null) continue;
      if (candidates.some((item) => sameModelRef(item.modelRef, candidate.modelRef))) {
        continue;
      }
      candidates.push(candidate);
    }
    let staticAvailability: ModelAvailability | undefined;
    for (const candidate of candidates) {
      const { availability } = await this.availabilityFor(
        agentId,
        candidate.modelRef,
        route,
      );
      staticAvailability ??= availability;
      if (availability.state !== 'unavailable') {
        return {
          modelRef: candidate.modelRef,
          effort: nearestLowerEffort(baseEffort, availability.effectiveEffortLevels),
          availability,
        };
      }
    }
    for (const listed of await this.listModels(agentId, route)) {
      if (listed.availability.state === 'unavailable') continue;
      if (candidates.some((item) => sameModelRef(item.modelRef, listed.modelRef))) {
        continue;
      }
      return {
        modelRef: listed.modelRef,
        effort: nearestLowerEffort(
          baseEffort,
          listed.availability.effectiveEffortLevels,
        ),
        availability: listed.availability,
      };
    }
    const fallback = candidates[0];
    if (fallback === undefined) {
      throw new DaemonError(
        'internal',
        `unable to resolve a default model for agent ${agentId}`,
      );
    }
    const availability =
      staticAvailability ??
      (await this.availabilityFor(agentId, fallback.modelRef, route)).availability;
    return {
      modelRef: fallback.modelRef,
      effort: nearestLowerEffort(baseEffort, availability.effectiveEffortLevels),
      availability,
    };
  }

  async setDefaultModel(modelRef: ModelRef, effort: EffortLevel): Promise<void> {
    await this.ensureOfficialCatalogForProvider(modelRef.providerId);
    const found = findModel(this.catalog(), modelRef);
    if (found === null) {
      throw new DaemonError(
        'invalid_argument',
        `unknown model: ${modelRef.providerId}/${modelRef.modelId}`,
      );
    }
    this.settings.set('default_model', {
      modelRef,
      effort,
      source: 'default',
      updatedAt: this.now(),
    } satisfies DesiredModel);
  }

  clearDefaultModel(): void {
    this.settings.delete('default_model');
  }

  async upsert(input: UpsertProviderInput): Promise<CustomProvider> {
    const existing =
      input.providerId === undefined ? null : this.providers.get(input.providerId);
    const providerId =
      input.providerId ?? existing?.providerId ?? globalThis.crypto.randomUUID();
    let keyRef = existing?.keyRef;
    if (input.apiKey !== undefined && input.apiKey.length > 0) {
      keyRef = await this.vault.put(input.apiKey);
    } else if (input.credentialRef !== undefined && input.credentialRef.length > 0) {
      if ((await this.vault.get(input.credentialRef)) === null) {
        throw new DaemonError('invalid_argument', 'credential reference not found');
      }
      keyRef = input.credentialRef;
    }
    const endpoints = [];
    for (const endpoint of input.endpoints) {
      let endpointKeyRef = endpoint.keyRef;
      if (endpoint.apiKey !== undefined && endpoint.apiKey.length > 0) {
        endpointKeyRef = await this.vault.put(endpoint.apiKey);
      } else if (endpointKeyRef === undefined) {
        const previous = existing?.endpoints.find(
          (candidate) => candidate.protocol === endpoint.protocol,
        );
        endpointKeyRef = previous?.keyRef;
      }
      endpoints.push({
        protocol: endpoint.protocol,
        baseUrl: endpoint.baseUrl,
        authStyle: endpoint.authStyle ?? authStyleFor(endpoint.protocol),
        ...(endpoint.authHeader === undefined || endpoint.authHeader.length === 0
          ? {}
          : { authHeader: endpoint.authHeader }),
        ...(endpoint.headers === undefined || Object.keys(endpoint.headers).length === 0
          ? {}
          : { headers: endpoint.headers }),
        ...(endpoint.query === undefined || Object.keys(endpoint.query).length === 0
          ? {}
          : { query: endpoint.query }),
        ...(endpoint.extraBody === undefined ? {} : { extraBody: endpoint.extraBody }),
        ...(endpoint.allowLoopback === true ? { allowLoopback: true } : {}),
        ...(endpointKeyRef === undefined ? {} : { keyRef: endpointKeyRef }),
      });
    }
    const models = input.models.map((model) => ({
      modelId: model.modelId,
      upstreamModelId: model.upstreamModelId ?? model.modelId,
      capabilities: {
        ...defaultCapabilities,
        ...model.capabilities,
        effortLevels: model.capabilities?.effortLevels ?? defaultCapabilities.effortLevels,
      },
      bindings: model.bindings ?? [],
    }));
    const presetId = input.presetId ?? existing?.presetId;
    const regionId = input.regionId ?? existing?.regionId;
    const category = input.category ?? existing?.category;
    const requestedDefaultModelId = input.defaultModelId ?? existing?.defaultModelId;
    const requestedDefaultEffort = input.defaultEffort ?? existing?.defaultEffort;
    const defaultModel = models.find((model) => model.modelId === requestedDefaultModelId);
    const defaultModelId = defaultModel?.modelId;
    const defaultEffort =
      defaultModel !== undefined &&
      requestedDefaultEffort !== undefined &&
      defaultModel.capabilities.effortLevels.includes(requestedDefaultEffort)
        ? requestedDefaultEffort
        : undefined;
    const candidate = normalizeCustomProvider({
      providerId,
      name: input.name,
      ...(keyRef === undefined ? {} : { keyRef }),
      endpoints,
      models,
      ...(presetId === undefined ? {} : { presetId }),
      ...(regionId === undefined ? {} : { regionId }),
      ...(category === undefined ? {} : { category }),
      ...(defaultModelId === undefined ? {} : { defaultModelId }),
      ...(defaultEffort === undefined ? {} : { defaultEffort }),
    });
    const errors = validateCustomProvider(candidate);
    if (errors.length > 0) {
      throw new DaemonError('invalid_argument', errors.join('; '));
    }
    this.providers.upsert(candidate, this.now());
    return candidate;
  }

  deleteProvider(providerId: string): void {
    if (!this.providers.delete(providerId)) {
      throw new DaemonError('not_found', `provider not found: ${providerId}`);
    }
  }

  async credentialRefs(provider: CatalogProvider): Promise<Set<string>> {
    const refs = new Set<string>();
    if (provider.keyRef !== undefined) refs.add(provider.keyRef);
    for (const endpoint of provider.endpoints) {
      if (endpoint.keyRef !== undefined) refs.add(endpoint.keyRef);
    }
    const present = new Set<string>();
    const results = await Promise.all(
      [...refs].map(async (ref) => ({ ref, has: (await this.vault.get(ref)) !== null })),
    );
    for (const result of results) {
      if (result.has) present.add(result.ref);
    }
    return present;
  }

  async listModels(
    agentId: string,
    route: AgentRouteContext,
  ): Promise<ListedModel[]> {
    await this.ensureOfficialCatalog(agentId);
    const agent = this.agentProfileFor(agentId, route);
    const officialProviderId = officialProviderForAgent(agentId);
    const catalog = this
      .catalogForAgent(agentId)
      .filter(
        (provider) => provider.kind === 'custom' || provider.providerId === officialProviderId,
      );
    const result: ListedModel[] = [];
    for (const provider of catalog) {
      const credentials = await this.credentialRefs(provider);
      // Agents without their own catalog (opencode's synthetic OpenAI mapping)
      // still need the legacy default row; discovery-based Agents do not.
      const showLegacyDefault =
        provider.kind === 'builtin' && !agentUsesOfficialCatalog(agentId);
      for (const model of provider.models) {
        if (
          model.hidden === true &&
          !(showLegacyDefault && model.modelId === 'default')
        ) {
          continue;
        }
        const availability = computeAvailability({
          agent,
          provider,
          model,
          hasCredential: (ref) => credentials.has(ref),
        });
        result.push({
          modelRef: { providerId: provider.providerId, modelId: model.modelId },
          providerName: provider.name,
          providerOfficial: provider.kind === 'builtin',
          vision: effectiveCapabilities(
            model,
            availability.endpointProtocol ?? agent.inboundProtocol,
          ).vision,
          availability,
        });
      }
    }
    return result;
  }

  async providerDefaults(agentId: string): Promise<ProviderModelDefaults[]> {
    await this.ensureOfficialCatalog(agentId);
    const officialProviderId = officialProviderForAgent(agentId);
    const catalog = this
      .catalogForAgent(agentId)
      .filter(
        (provider) => provider.kind === 'custom' || provider.providerId === officialProviderId,
      );
    const defaults: ProviderModelDefaults[] = [];
    for (const provider of catalog) {
      if (provider.kind === 'custom') {
        const defaultModelId = provider.defaultModelId;
        if (defaultModelId === undefined || defaultModelId.length === 0) continue;
        const model = provider.models.find(
          (candidate) => candidate.modelId === defaultModelId && candidate.hidden !== true,
        );
        if (model === undefined) continue;
        const effort =
          provider.defaultEffort !== undefined &&
          model.capabilities.effortLevels.includes(provider.defaultEffort)
            ? provider.defaultEffort
            : undefined;
        defaults.push({
          providerId: provider.providerId,
          modelId: model.modelId,
          ...(effort === undefined ? {} : { effort }),
        });
        continue;
      }
      const presetId = provider.providerId;
      if (presetId.length === 0) continue;
      const preset = findPreset(BUNDLED_PRESET_CATALOG.presets, presetId);
      if (preset === null) continue;
      const resolved = presetDefaults(preset);
      if (resolved.modelId === undefined) continue;
      const model = provider.models.find(
        (candidate) => candidate.modelId === resolved.modelId && candidate.hidden !== true,
      );
      if (model === undefined) continue;
      const effort =
        resolved.effort !== undefined && model.capabilities.effortLevels.includes(resolved.effort)
          ? resolved.effort
          : undefined;
      defaults.push({
        providerId: provider.providerId,
        modelId: model.modelId,
        ...(effort === undefined ? {} : { effort }),
      });
    }
    return defaults;
  }

  async availabilityFor(
    agentId: string,
    modelRef: ModelRef,
    route: AgentRouteContext,
  ): Promise<{ provider: CatalogProvider; availability: ModelAvailability }> {
    await this.ensureOfficialCatalog(agentId);
    const catalog = this.catalogForAgent(agentId);
    const found = findModel(catalog, modelRef);
    if (found === null) {
      throw new DaemonError('invalid_argument', `unknown model: ${modelRef.providerId}/${modelRef.modelId}`);
    }
    const credentials = await this.credentialRefs(found.provider);
    const availability = computeAvailability({
      agent: this.agentProfileFor(agentId, route),
      provider: found.provider,
      model: found.model,
      hasCredential: (ref) => credentials.has(ref),
    });
    return { provider: found.provider, availability };
  }

  async resolveForTurn(input: {
    agentId: string;
    turnId: string;
    desired: DesiredModel;
    route: AgentRouteContext;
    override?: ResolveSnapshotInput['override'];
  }): Promise<SnapshotResolution> {
    await this.ensureOfficialCatalog(input.agentId);
    const catalog = this.catalogForAgent(input.agentId);
    const modelRef = input.override?.modelRef ?? input.desired.modelRef;
    const found = findModel(catalog, modelRef);
    if (found === null) {
      throw new DaemonError('invalid_argument', `unknown model: ${modelRef.providerId}/${modelRef.modelId}`);
    }
    const credentials = await this.credentialRefs(found.provider);
    try {
      return resolveTurnSnapshot({
        turnId: input.turnId,
        desired: input.desired,
        ...(input.override === undefined ? {} : { override: input.override }),
        catalog,
        agent: this.agentProfileFor(input.agentId, input.route),
        hasCredential: (ref) => credentials.has(ref),
      });
    } catch (error) {
      if (error instanceof Error && 'availability' in error) {
        const availability = (error as { availability: ModelAvailability }).availability;
        throw new DaemonError(
          'failed_precondition',
          `model unavailable: ${availability.reasons.join(',')}`,
        );
      }
      throw error;
    }
  }

  async assertModelForAgent(
    agentId: string,
    modelRef: ModelRef,
    route: AgentRouteContext,
  ): Promise<void> {
    const { availability } = await this.availabilityFor(agentId, modelRef, route);
    if (availability.state === 'unavailable') {
      throw new DaemonError(
        'failed_precondition',
        `model unavailable for agent ${agentId}: ${availability.reasons.join(',')}`,
      );
    }
  }

  credentialRefFor(modelRef: ModelRef, availability: ModelAvailability): string | null {
    const found = findModel(this.catalog(), modelRef);
    if (found === null) return null;
    if (availability.endpointProtocol !== undefined) {
      const endpoint = endpointForProtocol(
        found.provider.endpoints,
        availability.endpointProtocol,
      );
      if (endpoint !== null) {
        if (effectiveAuthStyle(endpoint) === 'none') return null;
        if (endpoint.keyRef !== undefined) return endpoint.keyRef;
      }
    }
    return found.provider.keyRef ?? null;
  }

  effectiveCapabilitiesFor(modelRef: ModelRef, protocol: Protocol): ModelCapabilities | null {
    const found = findModel(this.catalog(), modelRef);
    return found === null ? null : effectiveCapabilities(found.model, protocol);
  }
}
