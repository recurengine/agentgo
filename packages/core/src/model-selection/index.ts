/** Provider/model grouping and fallback selection shared by desktop and mobile. */

export interface ModelGroup<T> {
  providerId: string;
  name: string;
  official?: boolean;
  models: T[];
}

export interface ModelSelectionAdapter<T> {
  /** Stable provider/model key used to deduplicate entries. */
  key(item: T): string;
  provider(item: T): { id: string; name: string; official?: boolean };
  /** Whether the model can currently be selected. */
  isSelectable(item: T): boolean;
  /** Official-provider model hidden until the CLI login completes. */
  isUnauthenticatedOfficial(item: T): boolean;
}

export function groupModelsByProvider<T>(
  models: readonly T[],
  adapter: ModelSelectionAdapter<T>,
): ModelGroup<T>[] {
  const groups = new Map<string, ModelGroup<T>>();
  for (const item of models) {
    const provider = adapter.provider(item);
    if (provider.id.length === 0) continue;
    let group = groups.get(provider.id);
    if (group === undefined) {
      group = {
        providerId: provider.id,
        name: provider.name.length > 0 ? provider.name : provider.id,
        ...(provider.official === undefined ? {} : { official: provider.official }),
        models: [],
      };
      groups.set(provider.id, group);
    }
    if (!group.models.some((candidate) => adapter.key(candidate) === adapter.key(item))) {
      group.models.push(item);
    }
  }
  return [...groups.values()];
}

export function groupVisibleModelsByProvider<T>(
  models: readonly T[],
  adapter: ModelSelectionAdapter<T>,
): ModelGroup<T>[] {
  return groupModelsByProvider(
    models.filter((item) => !adapter.isUnauthenticatedOfficial(item)),
    adapter,
  );
}

export function countHiddenUnauthenticatedModels<T>(
  models: readonly T[],
  adapter: ModelSelectionAdapter<T>,
): number {
  return models.filter((item) => adapter.isUnauthenticatedOfficial(item)).length;
}

export function pickSelectableModel<T>(
  models: readonly T[],
  adapter: ModelSelectionAdapter<T>,
): T | null {
  return models.find((item) => adapter.isSelectable(item)) ?? null;
}

/**
 * Picks the model to fall back to when the current selection is not in the
 * visible groups. Prefers the currently selected provider, then Daemon order,
 * and skips providers without a selectable model.
 */
export function pickFallbackModel<T>(
  groups: readonly ModelGroup<T>[],
  preferredProviderId: string,
  adapter: ModelSelectionAdapter<T>,
): { group: ModelGroup<T>; item: T } | null {
  const ordered = [
    ...groups.filter((group) => group.providerId === preferredProviderId),
    ...groups.filter((group) => group.providerId !== preferredProviderId),
  ];
  for (const group of ordered) {
    const item = pickSelectableModel(group.models, adapter);
    if (item !== null) return { group, item };
  }
  return null;
}

export interface ProviderOptionLabels {
  official: string;
  added: string;
}

export function providerOptionLabel(
  group: {
    name: string;
    official?: boolean;
  },
  labels: ProviderOptionLabels,
): string {
  if (group.official === undefined) return group.name;
  return `${group.name}${group.official ? labels.official : labels.added}`;
}

/** Keep the current effort when supported; otherwise fall back to a lower tier. */
export function clampEffort<T>(
  levels: readonly T[],
  current: T,
  supported?: readonly T[],
): T {
  const options = supported !== undefined && supported.length > 0 ? supported : levels;
  if (options.includes(current)) return current;
  const index = levels.indexOf(current);
  for (let i = index; i >= 0; i -= 1) {
    const candidate = levels[i];
    if (candidate !== undefined && options.includes(candidate)) return candidate;
  }
  return options[0] ?? current;
}

export function effortOptions<T>(
  levels: readonly T[],
  supported?: readonly T[],
): T[] {
  const options = supported !== undefined && supported.length > 0 ? supported : levels;
  return levels.filter((level) => options.includes(level));
}

/** 供应商预设默认或用户显式记住的模型与强度。 */
export interface ProviderSelectionDefault<E = string> {
  modelId: string;
  effort?: E;
}

export interface PickProviderSelectionInput<T, E> {
  group: ModelGroup<T>;
  adapter: ModelSelectionAdapter<T>;
  levels: readonly E[];
  currentEffort: E;
  modelId(item: T): string;
  effortLevels(item: T): readonly E[];
  /** 用户在该供应商下的显式选择，优先级最高。 */
  explicit?: ProviderSelectionDefault<E>;
  /** 供应商预设默认值，仅在缺少显式选择时使用。 */
  defaults?: ProviderSelectionDefault<E>;
}

export interface ProviderSelection<T, E> {
  item: T;
  effort: E;
}

/**
 * 显式选择切换供应商时应选中的模型与强度。
 * 用户显式选择优先于预设默认值；预设默认模型不可用时回退首个可用模型。
 */
export function pickProviderSelection<T, E>({
  group,
  adapter,
  levels,
  currentEffort,
  modelId,
  effortLevels,
  explicit,
  defaults,
}: PickProviderSelectionInput<T, E>): ProviderSelection<T, E> | null {
  const selectable = (item: T): boolean =>
    adapter.isSelectable(item) && !adapter.isUnauthenticatedOfficial(item);
  const preferred = explicit ?? defaults;
  const preferredItem =
    preferred === undefined
      ? undefined
      : group.models.find(
          (item) => selectable(item) && modelId(item) === preferred.modelId,
        );
  const item = preferredItem ?? group.models.find(selectable);
  if (item === undefined) return null;
  const effortSource =
    explicit !== undefined
      ? (explicit.effort ?? currentEffort)
      : (defaults?.effort ?? currentEffort);
  return {
    item,
    effort: clampEffort(levels, effortSource, effortLevels(item)),
  };
}
