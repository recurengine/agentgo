import type { Messages } from '@agentgo/i18n';
import type { MobileModelAvailability } from '@agentgo/core/mobile';
import {
  clampEffort,
  countHiddenUnauthenticatedModels,
  effortOptions,
  groupModelsByProvider,
  groupVisibleModelsByProvider,
  pickFallbackModel,
  pickProviderSelection,
  pickSelectableModel,
  type ProviderSelectionDefault,
  providerOptionLabel,
  type ModelGroup,
  type ModelSelectionAdapter,
} from '@agentgo/core/model-selection';

export type MobileEffort =
  | 'low'
  | 'medium'
  | 'high'
  | 'xhigh'
  | 'max'
  | 'ultra'
  | 'persistent';

export const MOBILE_EFFORTS: readonly MobileEffort[] = [
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
  'ultra',
  'persistent',
];

/** Unknown model capabilities fall back to the classic three levels. */
export const MOBILE_DEFAULT_EFFORTS: readonly MobileEffort[] = ['low', 'medium', 'high'];

export type MobileModelGroup = ModelGroup<MobileModelAvailability>;

export function mobileModelKey(model: { providerId: string; modelId: string } | null): string {
  return model === null ? '' : `${model.providerId}/${model.modelId}`;
}

const mobileModelAdapter: ModelSelectionAdapter<MobileModelAvailability> = {
  key: (item) => mobileModelKey(item.model),
  provider: (item) => ({
    id: item.model.providerId,
    name: item.providerName ?? '',
    ...(item.providerOfficial === undefined ? {} : { official: item.providerOfficial }),
  }),
  isSelectable: (item) => item.state !== 'unavailable',
  isUnauthenticatedOfficial: (item) =>
    item.providerOfficial === true &&
    item.state === 'unavailable' &&
    item.reasons.includes('agent_not_authenticated'),
};

export function groupMobileModelsByProvider(
  models: readonly MobileModelAvailability[],
): MobileModelGroup[] {
  return groupModelsByProvider(models, mobileModelAdapter);
}

export function pickMobileSelectableModel(
  models: readonly MobileModelAvailability[],
): MobileModelAvailability | null {
  return pickSelectableModel(models, mobileModelAdapter);
}

export function isUnauthenticatedOfficialModel(
  item: MobileModelAvailability,
): boolean {
  return mobileModelAdapter.isUnauthenticatedOfficial(item);
}

export function groupVisibleMobileModelsByProvider(
  models: readonly MobileModelAvailability[],
): MobileModelGroup[] {
  return groupVisibleModelsByProvider(models, mobileModelAdapter);
}

export function countHiddenMobileModels(
  models: readonly MobileModelAvailability[],
): number {
  return countHiddenUnauthenticatedModels(models, mobileModelAdapter);
}

/**
 * Picks the model to fall back to when the current selection is not in the
 * visible groups. Prefers the currently selected provider, then Daemon order,
 * and skips providers without a selectable model.
 */
export function pickMobileFallbackModel(
  groups: readonly MobileModelGroup[],
  preferredProviderId: string,
): { group: MobileModelGroup; model: MobileModelAvailability } | null {
  const result = pickFallbackModel(groups, preferredProviderId, mobileModelAdapter);
  return result === null ? null : { group: result.group, model: result.item };
}

export function mobileEffortOptions(
  supported?: readonly MobileEffort[],
): MobileEffort[] {
  return effortOptions(
    MOBILE_EFFORTS,
    supported !== undefined && supported.length > 0 ? supported : MOBILE_DEFAULT_EFFORTS,
  );
}

export function clampMobileEffort(
  current: MobileEffort,
  supported?: readonly MobileEffort[],
): MobileEffort {
  return clampEffort(
    MOBILE_EFFORTS,
    current,
    supported !== undefined && supported.length > 0 ? supported : MOBILE_DEFAULT_EFFORTS,
  );
}

export function mobileProviderLabel(group: MobileModelGroup, m: Messages): string {
  return providerOptionLabel(group, {
    official: m.common.providerOption.official,
    added: m.common.providerOption.added,
  });
}

export function pickMobileProviderSelection(
  group: MobileModelGroup,
  options: {
    currentEffort: MobileEffort;
    explicit?: ProviderSelectionDefault<MobileEffort>;
    defaults?: ProviderSelectionDefault<MobileEffort>;
  },
): { model: MobileModelAvailability; effort: MobileEffort } | null {
  const result = pickProviderSelection({
    group,
    adapter: mobileModelAdapter,
    levels: MOBILE_EFFORTS,
    currentEffort: options.currentEffort,
    modelId: (item) => item.model.modelId,
    effortLevels: (item) =>
      item.effectiveEffortLevels.length > 0
        ? item.effectiveEffortLevels
        : MOBILE_DEFAULT_EFFORTS,
    ...(options.explicit === undefined ? {} : { explicit: options.explicit }),
    ...(options.defaults === undefined ? {} : { defaults: options.defaults }),
  });
  if (result === null) return null;
  return { model: result.item, effort: result.effort };
}
