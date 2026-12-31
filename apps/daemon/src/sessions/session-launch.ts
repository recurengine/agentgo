import {
  samePreferenceModel,
  type SessionLaunchSettings,
  type SessionPreferenceValues,
} from '@agentgo/core/session-preferences';
import { defaultAgentMode } from '@agentgo/core/agent-mode';
import { nearestLowerEffort, type EffortLevel, type ModelRef } from '@agentgo/llm/model';

export interface LaunchModelOption {
  modelRef: ModelRef;
  available: boolean;
  effortLevels: readonly EffortLevel[];
}

export interface LaunchCatalog {
  availableAgents: readonly string[];
  defaultAgentId: string;
  selectedAgentId?: string;
  supportsWorktree?: boolean;
  modesFor(agentId: string): readonly string[];
  modelsFor(agentId: string): Promise<readonly LaunchModelOption[]>;
  systemDefault(agentId: string): Promise<{ modelRef?: ModelRef; effort: EffortLevel }>;
}

/**
 * 按项目默认、上次选择、系统默认的顺序解析新会话配置。每个字段独立，
 * 候选必须适用于已确定的 Agent、供应商和模型。
 */
export async function resolveSessionLaunch(
  preferences: { defaults: SessionPreferenceValues; lastUsed: SessionPreferenceValues },
  catalog: LaunchCatalog,
): Promise<SessionLaunchSettings> {
  const { defaults, lastUsed } = preferences;
  const worktree =
    catalog.supportsWorktree === true
      ? {
          syncWorktree:
            defaults.syncWorktree ?? lastUsed.syncWorktree ?? true,
        }
      : {};
  const availableAgents = catalog.availableAgents;
  const pickAgent = (
    candidate: string | undefined,
    allowUnavailable: boolean,
  ): string | undefined => {
    if (candidate === undefined || candidate.length === 0) return undefined;
    if (allowUnavailable || availableAgents.includes(candidate)) return candidate;
    return undefined;
  };

  let agentId: string | undefined;
  if (catalog.selectedAgentId !== undefined) {
    agentId = catalog.selectedAgentId;
  } else {
    agentId =
      pickAgent(defaults.agentId, false) ??
      pickAgent(lastUsed.agentId, false) ??
      pickAgent(catalog.defaultAgentId, true) ??
      availableAgents[0];
  }
  if (agentId === undefined) return worktree;

  const modes = catalog.modesFor(agentId);
  const agentDefaultMode = defaultAgentMode(modes.map((id) => ({ id })));
  let mode: string | undefined;
  if (defaults.mode !== undefined && modes.includes(defaults.mode)) {
    mode = defaults.mode;
  } else if (defaults.mode !== undefined) {
    // 失效的默认模式不能落回更宽松的上次选择。
    mode = agentDefaultMode;
  } else if (lastUsed.mode !== undefined && modes.includes(lastUsed.mode)) {
    mode = lastUsed.mode;
  } else {
    mode = agentDefaultMode;
  }

  const system = await catalog.systemDefault(agentId);
  const options = (await catalog.modelsFor(agentId)).filter((option) => option.available);
  let model: ModelRef | undefined;
  let modelOption: LaunchModelOption | undefined;
  if (options.length > 0) {
    const providers = [...new Set(options.map((option) => option.modelRef.providerId))];
    const providerHasModels = (providerId: string | undefined): providerId is string =>
      providerId !== undefined && providers.includes(providerId);
    const providerId =
      (providerHasModels(defaults.providerId) ? defaults.providerId : undefined) ??
      (providerHasModels(defaults.model?.providerId)
        ? defaults.model?.providerId
        : undefined) ??
      (providerHasModels(lastUsed.providerId) ? lastUsed.providerId : undefined) ??
      (providerHasModels(lastUsed.model?.providerId)
        ? lastUsed.model?.providerId
        : undefined) ??
      (providerHasModels(system.modelRef?.providerId)
        ? system.modelRef?.providerId
        : undefined) ??
      providers[0];
    if (providerId !== undefined) {
      const inProvider = options.filter(
        (option) => option.modelRef.providerId === providerId,
      );
      modelOption =
        inProvider.find((option) =>
          samePreferenceModel(option.modelRef, defaults.model),
        ) ??
        inProvider.find((option) => samePreferenceModel(option.modelRef, lastUsed.model)) ??
        inProvider.find((option) => samePreferenceModel(option.modelRef, system.modelRef)) ??
        inProvider[0];
      model = modelOption?.modelRef;
    }
  }

  let effort: EffortLevel | undefined;
  if (modelOption !== undefined) {
    const levels = modelOption.effortLevels;
    effort =
      (defaults.effort !== undefined && levels.includes(defaults.effort)
        ? defaults.effort
        : undefined) ??
      (lastUsed.effort !== undefined && levels.includes(lastUsed.effort)
        ? lastUsed.effort
        : undefined) ??
      nearestLowerEffort(system.effort, levels);
  }

  return {
    ...worktree,
    agentId,
    ...(mode !== undefined && mode.length > 0 ? { mode } : {}),
    ...(model === undefined ? {} : { model }),
    ...(effort === undefined ? {} : { effort }),
  };
}
