import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from 'react';
import type { DaemonClient } from '@agentgo/client/daemon';
import { fillTemplate } from '@agentgo/i18n';
import { useMessages } from '../lib/i18n.js';
import { localizedErrorInfo } from '../lib/errors.js';
import {
  AvailabilityState,
  EffortLevel,
  type GetDefaultModelReply,
  type ModelAvailability,
  type ProviderModelDefaults,
} from '@agentgo/proto/daemon';
import type { Session } from '@agentgo/client/daemon';
import {
  availabilityReasonLabel,
  countHiddenUnauthenticatedModels,
  groupVisibleModelsByProvider,
  modelKey,
  parseModel,
  pickFallbackModel,
  pickProviderSelection,
  sameModelRef,
  type ModelRefValue,
} from '../lib/model-picker.js';
import { DEFAULT_EFFORT_LEVELS, EFFORT_LEVELS, nextEffort } from '../lib/toolbar.js';
import { setNotice, type SessionViewState } from '../lib/session-store.js';

export interface UseModelCatalogOptions {
  client: DaemonClient | null;
  agentId: string;
  sessions: Session[];
  selected: string | null;
  setChat: Dispatch<SetStateAction<SessionViewState>>;
  reportError: (error: unknown) => void;
  providerRevision: number;
}

export interface ModelCatalogController {
  models: ModelAvailability[];
  modelsAgentId: string | null;
  model: ModelRefValue | null;
  modelProviderId: string;
  effort: EffortLevel;
  setModel: Dispatch<SetStateAction<ModelRefValue | null>>;
  setModelProviderId: Dispatch<SetStateAction<string>>;
  setEffort: Dispatch<SetStateAction<EffortLevel>>;
  modelGroups: ReturnType<typeof groupVisibleModelsByProvider>;
  hiddenUnauthenticatedModels: number;
  sendBlockedReason: string | null;
  configuredDefaultKey: string;
  selectModel: (value: string) => Promise<void>;
  selectModelProvider: (providerId: string) => void;
  applyEffortToSession: (value: EffortLevel) => Promise<void>;
  updateDefaultModel: (value: string) => void;
  clearDefaultModel: () => void;
}

/** Owns model availability, model/effort selection and the default model. */
export function useModelCatalog({
  client,
  agentId,
  sessions,
  selected,
  setChat,
  reportError,
  providerRevision,
}: UseModelCatalogOptions): ModelCatalogController {
  const m = useMessages();
  const copy = m.desktop.errors;
  const [models, setModels] = useState<ModelAvailability[]>([]);
  const [providerDefaults, setProviderDefaults] = useState<ProviderModelDefaults[]>([]);
  const [modelsAgentId, setModelsAgentId] = useState<string | null>(null);
  const [model, setModel] = useState<ModelRefValue | null>(null);
  const [modelProviderId, setModelProviderId] = useState('');
  const [effort, setEffort] = useState<EffortLevel>(EffortLevel.MEDIUM);
  const [configuredDefaultModel, setConfiguredDefaultModel] =
    useState<GetDefaultModelReply | null>(null);
  const [defaultModelRevision, setDefaultModelRevision] = useState(0);
  const userTouchedModelRef = useRef(false);
  const modelRequestSeq = useRef(0);
  const autoAppliedSelection = useRef('');
  /** 本次会话用户按供应商显式选过的模型与强度；切换会话时清空。 */
  const explicitSelections = useRef(
    new Map<string, { modelId: string; effort: EffortLevel }>(),
  );
  const explicitSessionId = useRef<string | null>(null);

  const explicitForSession = (): Map<string, { modelId: string; effort: EffortLevel }> => {
    if (explicitSessionId.current !== selected) {
      explicitSelections.current.clear();
      explicitSessionId.current = selected;
    }
    return explicitSelections.current;
  };

  const providerDefaultsById = useMemo(() => {
    const map = new Map<string, { modelId: string; effort?: EffortLevel }>();
    for (const item of providerDefaults) {
      if (item.providerId.length === 0 || item.modelId.length === 0) continue;
      map.set(item.providerId, {
        modelId: item.modelId,
        ...(item.defaultEffort === EffortLevel.UNSPECIFIED
          ? {}
          : { effort: item.defaultEffort }),
      });
    }
    return map;
  }, [providerDefaults]);

  const modelGroups = useMemo(() => groupVisibleModelsByProvider(models), [models]);
  const configuredDefaultKey =
    configuredDefaultModel?.configured === true &&
    configuredDefaultModel.model !== undefined
      ? modelKey(configuredDefaultModel.model)
      : '';
  const hiddenUnauthenticatedModels = useMemo(
    () => (modelsAgentId === agentId ? countHiddenUnauthenticatedModels(models) : 0),
    [agentId, models, modelsAgentId],
  );
  const currentModelHidden = useMemo(() => {
    if (model === null || modelsAgentId !== agentId) return false;
    return !modelGroups.some(
      (group) =>
        group.providerId === model.providerId &&
        group.models.some((item) => sameModelRef(item.model, model)),
    );
  }, [agentId, model, modelGroups, modelsAgentId]);
  const currentModelAvailability = useMemo(() => {
    if (modelsAgentId !== agentId || model === null) return undefined;
    return models.find((item) => sameModelRef(item.model, model));
  }, [agentId, model, models, modelsAgentId]);
  const sendBlockedReason = useMemo(() => {
    if (model === null) return copy.selectModelFirst;
    if (currentModelAvailability === undefined) return copy.modelAvailabilityUnknown;
    if (currentModelAvailability.state !== AvailabilityState.UNAVAILABLE) return null;
    const reason = currentModelAvailability.reasons[0];
    if (reason === 'agent_not_authenticated') {
      return copy.loginRequiredForModel;
    }
    return reason === undefined
      ? copy.currentModelUnavailable
      : fillTemplate(copy.currentModelUnavailableReason, {
          reason: availabilityReasonLabel(reason, m),
        });
  }, [currentModelAvailability, model]);

  useEffect(() => {
    if (client === null || agentId.length === 0) return;
    let cancelled = false;
    setModelsAgentId(null);
    void client
      .listModels({ agentId })
      .then((response) => {
        if (cancelled) return;
        setModels(response.models);
        setProviderDefaults(response.providerDefaults ?? []);
        setModelsAgentId(agentId);
      })
      .catch(() => {
        if (!cancelled) setModelsAgentId(null);
      });
    return () => {
      cancelled = true;
    };
  }, [client, agentId, providerRevision]);

  useEffect(() => {
    if (client === null) return;
    let cancelled = false;
    void client
      .getDefaultModel({})
      .then((reply) => {
        if (!cancelled) setConfiguredDefaultModel(reply);
      })
      .catch(() => {
        if (!cancelled) {
          setConfiguredDefaultModel(null);
          reportError(localizedErrorInfo(copy.loadDefaultModelFailed));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [client, defaultModelRevision]);

  // 只在没有活动会话、用户未手动选模型、且配置模型对当前 Agent 可用时，
  // 用 Daemon 默认模型初始化新会话选择；绝不改写活动会话。
  useEffect(() => {
    if (selected !== null || userTouchedModelRef.current) return;
    const configured = configuredDefaultModel;
    if (configured?.configured !== true || configured.model === undefined) return;
    if (modelsAgentId !== agentId) return;
    const ref: ModelRefValue = {
      providerId: configured.model.providerId,
      modelId: configured.model.modelId,
    };
    if (!models.some((item) => sameModelRef(item.model, ref))) return;
    if (model === null || !sameModelRef(model, ref)) {
      setModel(ref);
      setModelProviderId(ref.providerId);
    }
    if (
      configured.effort !== EffortLevel.UNSPECIFIED &&
      effort !== configured.effort
    ) {
      setEffort(configured.effort);
    }
  }, [
    agentId,
    configuredDefaultModel,
    effort,
    model,
    models,
    modelsAgentId,
    selected,
  ]);

  const nextModelRequestId = (prefix: string): string => {
    modelRequestSeq.current += 1;
    return `${prefix}-${modelRequestSeq.current}`;
  };

  const commitSessionModel = async (
    ref: ModelRefValue,
    effectiveEffort: EffortLevel,
    clientRequestId: string,
    options: { rememberModel?: boolean; rememberEffort?: boolean; autoFallback?: boolean } = {},
  ): Promise<boolean> => {
    if (client === null || selected === null) return true;
    setEffort(effectiveEffort);
    return client
      .setSessionModel({
        sessionId: selected,
        model: ref,
        effort: effectiveEffort,
        clientRequestId,
        ...(options.rememberModel === true ? { rememberModel: true } : {}),
        ...(options.rememberEffort === true ? { rememberEffort: true } : {}),
        ...(options.autoFallback === true ? { autoFallback: true } : {}),
      })
      .then(() => true)
      .catch((error: unknown) => {
        setChat((previous) =>
          setNotice(
            previous,
            error instanceof Error ? error.message : 'model switch failed',
          ),
        );
        return false;
      });
  };

  const applyModelToSession = async (
    ref: ModelRefValue,
    list: readonly ModelAvailability[],
    reason: 'user' | 'auto',
  ): Promise<boolean> => {
    if (client === null || selected === null) return true;
    const session = sessions.find((item) => item.id === selected);
    if (session === undefined) return true;
    const effectiveEffort = nextEffort(
      effort,
      list.find((item) => sameModelRef(item.model, ref))?.effectiveEffortLevels ??
        DEFAULT_EFFORT_LEVELS,
    );
    return commitSessionModel(
      ref,
      effectiveEffort,
      nextModelRequestId(`desktop-model-${reason}`),
      {
        ...(reason === 'user' ? { rememberModel: true } : {}),
        ...(reason === 'auto' ? { autoFallback: true } : {}),
      },
    );
  };

  const effectiveEffortFor = (
    ref: ModelRefValue,
    desired: EffortLevel,
  ): EffortLevel =>
    nextEffort(
      desired,
      models.find((item) => sameModelRef(item.model, ref))?.effectiveEffortLevels ??
        DEFAULT_EFFORT_LEVELS,
    );

  const recordExplicit = (
    providerId: string,
    modelId: string,
    explicitEffort: EffortLevel,
  ): void => {
    explicitForSession().set(providerId, { modelId, effort: explicitEffort });
  };

  const applyEffortToSession = async (value: EffortLevel): Promise<void> => {
    const item =
      model === null
        ? undefined
        : models.find((entry) => sameModelRef(entry.model, model));
    const effectiveEffort = nextEffort(
      value,
      item?.effectiveEffortLevels ?? DEFAULT_EFFORT_LEVELS,
    );
    // 当前模型被未登录规则隐藏时无法写回 Daemon，先只更新本地 effort；
    // 自动回退选中可用模型后会在下一次选择时同步。
    if (model === null || currentModelHidden) {
      setEffort(effectiveEffort);
      if (model !== null) recordExplicit(model.providerId, model.modelId, effectiveEffort);
      return;
    }
    const appliedModel = model;
    const ok = await commitSessionModel(
      appliedModel,
      effectiveEffort,
      nextModelRequestId('desktop-effort'),
      { rememberEffort: true },
    );
    if (!ok) {
      setEffort(effort);
      return;
    }
    recordExplicit(appliedModel.providerId, appliedModel.modelId, effectiveEffort);
  };

  const selectModel = async (value: string): Promise<void> => {
    const ref = parseModel(value);
    if (ref === null) return;
    userTouchedModelRef.current = true;
    if (sameModelRef(ref, model)) return;
    const previousModel = model;
    const previousProviderId = modelProviderId;
    const previousEffort = effort;
    const nextEffortValue = effectiveEffortFor(ref, effort);
    setModel(ref);
    setModelProviderId(ref.providerId);
    setEffort(nextEffortValue);
    const ok = await commitSessionModel(
      ref,
      nextEffortValue,
      nextModelRequestId('desktop-model-user'),
      { rememberModel: true },
    );
    if (!ok) {
      setModel(previousModel);
      setModelProviderId(previousProviderId);
      setEffort(previousEffort);
      return;
    }
    recordExplicit(ref.providerId, ref.modelId, nextEffortValue);
  };

  const selectModelProvider = (providerId: string): void => {
    const group = modelGroups.find((item) => item.providerId === providerId);
    if (group === undefined) return;
    userTouchedModelRef.current = true;
    if (model !== null && model.providerId === providerId) return;
    const explicit = explicitForSession().get(providerId);
    const defaults = providerDefaultsById.get(providerId);
    const selection = pickProviderSelection(group, {
      levels: EFFORT_LEVELS,
      currentEffort: effort,
      ...(explicit === undefined
        ? {}
        : { explicit: { modelId: explicit.modelId, effort: explicit.effort } }),
      ...(defaults === undefined ? {} : { defaults }),
    });
    if (selection === null) {
      setModelProviderId(providerId);
      setModel(null);
      return;
    }
    const previousModel = model;
    const previousProviderId = modelProviderId;
    const previousEffort = effort;
    setModel(selection.ref);
    setModelProviderId(providerId);
    setEffort(selection.effort);
    void commitSessionModel(
      selection.ref,
      selection.effort,
      nextModelRequestId('desktop-model-provider'),
      { rememberModel: true, rememberEffort: true },
    ).then((ok) => {
      if (ok) return;
      setModel(previousModel);
      setModelProviderId(previousProviderId);
      setEffort(previousEffort);
    });
  };

  useEffect(() => {
    // 切换 Agent/打开会话后模型列表可能仍是上一个 Agent 的，等列表加载完成
    // 再决定回退，避免用旧列表把会话模型覆盖掉。
    if (modelsAgentId !== agentId) return;
    if (modelGroups.length === 0) {
      if (modelProviderId !== '') setModelProviderId('');
      return;
    }
    const currentModelGroup =
      model === null
        ? undefined
        : modelGroups.find(
            (group) =>
              group.providerId === model.providerId &&
              group.models.some((item) => sameModelRef(item.model, model)),
          );
    if (currentModelGroup !== undefined) {
      if (currentModelGroup.providerId !== modelProviderId) {
        setModelProviderId(currentModelGroup.providerId);
      }
      autoAppliedSelection.current = '';
      return;
    }
    const fallback = pickFallbackModel(modelGroups, modelProviderId);
    if (fallback === null) {
      if (model !== null) setModel(null);
      return;
    }
    if (fallback.group.providerId !== modelProviderId) {
      setModelProviderId(fallback.group.providerId);
    }
    const next = fallback.ref;
    // 会话已经是目标模型时不需要再写回 Daemon（打开会话的初始同步会经过这里）。
    const sessionDesiredModel = sessions.find((item) => item.id === selected)?.desiredModel;
    if (
      selected !== null &&
      model !== null &&
      sessions.some((item) => item.id === selected) &&
      !sameModelRef(sessionDesiredModel, next)
    ) {
      const key = `${selected}|${modelKey(model)}|${modelKey(next)}`;
      if (autoAppliedSelection.current !== key) {
        autoAppliedSelection.current = key;
        void applyModelToSession(next, models, 'auto');
      }
    }
    if (!sameModelRef(next, model)) setModel(next);
  }, [
    agentId,
    applyModelToSession,
    model,
    modelGroups,
    modelProviderId,
    models,
    modelsAgentId,
    selected,
    sessions,
  ]);

  const updateDefaultModel = (value: string): void => {
    const ref = parseModel(value);
    if (client === null || ref === null) return;
    void client
      .setDefaultModel({ model: ref, effort })
      .then(() => {
        setDefaultModelRevision((revision) => revision + 1);
        if (selected === null) {
          setModel(ref);
          setModelProviderId(ref.providerId);
        }
      })
      .catch((error: unknown) =>
        reportError(
          error instanceof Error ? error : 'set default model failed',
        ),
      );
  };

  const clearDefaultModel = (): void => {
    if (client === null) return;
    void client
      .clearDefaultModel({})
      .then(() => {
        setDefaultModelRevision((revision) => revision + 1);
        if (selected === null) setModel(null);
      })
      .catch((error: unknown) =>
        reportError(
          error instanceof Error ? error : 'clear default model failed',
        ),
      );
  };

  return {
    models,
    modelsAgentId,
    model,
    modelProviderId,
    effort,
    setModel,
    setModelProviderId,
    setEffort,
    modelGroups,
    hiddenUnauthenticatedModels,
    sendBlockedReason,
    configuredDefaultKey,
    selectModel,
    selectModelProvider,
    applyEffortToSession,
    updateDefaultModel,
    clearDefaultModel,
  };
}
