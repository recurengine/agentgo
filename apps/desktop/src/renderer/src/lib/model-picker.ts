import {
  countHiddenUnauthenticatedModels as countHidden,
  groupModelsByProvider as groupModels,
  groupVisibleModelsByProvider as groupVisibleModels,
  pickFallbackModel as pickFallback,
  pickProviderSelection as pickProviderSelectionFor,
  pickSelectableModel as pickSelectable,
  providerOptionLabel as optionLabel,
  type ProviderSelectionDefault,
  type ModelGroup,
  type ModelSelectionAdapter,
} from '@agentgo/core/model-selection';
import { sameModelRef } from '@agentgo/llm/model';
import { fillTemplate, type Messages } from '@agentgo/i18n';
import {
  AvailabilityState,
  EffortLevel,
  type ModelAvailability,
} from '@agentgo/proto/daemon';

export interface ModelRefValue {
  providerId: string;
  modelId: string;
}

export interface ModelProviderGroup {
  providerId: string;
  name: string;
  official: boolean;
  models: ModelAvailability[];
}

const desktopModelAdapter: ModelSelectionAdapter<ModelAvailability> = {
  key: (item) => modelKey(item.model),
  provider: (item) => ({
    id: item.model?.providerId ?? '',
    name: item.providerName ?? '',
    official: item.providerOfficial === true,
  }),
  isSelectable: (item) => item.state !== AvailabilityState.UNAVAILABLE,
  isUnauthenticatedOfficial: (item) =>
    item.providerOfficial === true &&
    item.state === AvailabilityState.UNAVAILABLE &&
    item.reasons.includes('agent_not_authenticated'),
};

function desktopGroup(group: ModelGroup<ModelAvailability>): ModelProviderGroup {
  return { ...group, official: group.official === true };
}

export function modelKey(ref: ModelRefValue | null | undefined): string {
  return ref === null || ref === undefined ? '' : `${ref.providerId}/${ref.modelId}`;
}

export function parseModel(value: string): ModelRefValue | null {
  const index = value.indexOf('/');
  if (index <= 0) return null;
  return { providerId: value.slice(0, index), modelId: value.slice(index + 1) };
}

export { sameModelRef };

export function groupModelsByProvider(
  models: readonly ModelAvailability[],
): ModelProviderGroup[] {
  return groupModels(models, desktopModelAdapter).map(desktopGroup);
}

export function pickSelectableModel(
  models: readonly ModelAvailability[],
): ModelAvailability | null {
  return pickSelectable(models, desktopModelAdapter);
}

export function isUnauthenticatedOfficialModel(item: ModelAvailability): boolean {
  return desktopModelAdapter.isUnauthenticatedOfficial(item);
}

export function groupVisibleModelsByProvider(
  models: readonly ModelAvailability[],
): ModelProviderGroup[] {
  return groupVisibleModels(models, desktopModelAdapter).map(desktopGroup);
}

export function countHiddenUnauthenticatedModels(
  models: readonly ModelAvailability[],
): number {
  return countHidden(models, desktopModelAdapter);
}

/**
 * Picks the model to fall back to when the current selection is not in the
 * visible groups. Prefers the currently selected provider, then Daemon order,
 * and skips providers without a selectable model.
 */
export function pickFallbackModel(
  groups: readonly ModelProviderGroup[],
  preferredProviderId: string,
): { group: ModelProviderGroup; item: ModelAvailability; ref: ModelRefValue } | null {
  const result = pickFallback(groups, preferredProviderId, desktopModelAdapter);
  if (result === null || result.item.model === undefined) return null;
  return {
    group: desktopGroup(result.group),
    item: result.item,
    ref: result.item.model,
  };
}


const FALLBACK_EFFORT_LEVELS: readonly EffortLevel[] = [
  EffortLevel.LOW,
  EffortLevel.MEDIUM,
  EffortLevel.HIGH,
];

export function pickProviderSelection(
  group: ModelProviderGroup,
  options: {
    levels: readonly EffortLevel[];
    currentEffort: EffortLevel;
    explicit?: ProviderSelectionDefault<EffortLevel>;
    defaults?: ProviderSelectionDefault<EffortLevel>;
  },
): { item: ModelAvailability; ref: ModelRefValue; effort: EffortLevel } | null {
  const result = pickProviderSelectionFor({
    group,
    adapter: desktopModelAdapter,
    levels: options.levels,
    currentEffort: options.currentEffort,
    modelId: (item) => item.model?.modelId ?? '',
    effortLevels: (item) =>
      item.effectiveEffortLevels.length > 0
        ? item.effectiveEffortLevels
        : FALLBACK_EFFORT_LEVELS,
    ...(options.explicit === undefined ? {} : { explicit: options.explicit }),
    ...(options.defaults === undefined ? {} : { defaults: options.defaults }),
  });
  if (result === null || result.item.model === undefined) return null;
  return { item: result.item, ref: result.item.model, effort: result.effort };
}

export function activeGroup(
  groups: readonly ModelProviderGroup[],
  model: ModelRefValue | null | undefined,
): ModelProviderGroup | null {
  if (model !== null && model !== undefined) {
    const matching = groups.find((group) =>
      group.models.some((item) => sameModelRef(item.model, model)),
    );
    if (matching !== undefined) return matching;
  }
  return groups[0] ?? null;
}

export function providerOptionLabel(group: ModelProviderGroup, m: Messages): string {
  return optionLabel(group, {
    official: m.common.providerOption.official,
    added: m.common.providerOption.added,
  });
}

export function availabilityReasonLabel(reason: string, m: Messages): string {
  const reasons: Record<string, string> = m.common.modelReasons;
  return reasons[reason] ?? reason;
}

export function modelOptionLabel(item: ModelAvailability, m: Messages): string {
  const modelId = item.model?.modelId ?? '';
  if (item.state !== AvailabilityState.UNAVAILABLE) return modelId;
  const reason = item.reasons[0];
  return reason === undefined
    ? `${modelId}${m.common.modelOption.unavailable}`
    : fillTemplate(m.common.modelOption.withReason, {
        model: modelId,
        reason: availabilityReasonLabel(reason, m),
      });
}
