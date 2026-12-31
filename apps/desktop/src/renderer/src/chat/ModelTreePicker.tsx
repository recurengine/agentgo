import {
  useEffect,
  useId,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import {
  AvailabilityState,
  type EffortLevel,
  type ModelAvailability,
} from '@agentgo/proto/daemon';
import { fillTemplate } from '@agentgo/i18n';
import { useMessages } from '../lib/i18n.js';
import {
  activeGroup as findActiveGroup,
  modelKey,
  modelOptionLabel,
  providerOptionLabel,
  sameModelRef,
  type ModelProviderGroup,
  type ModelRefValue,
} from '../lib/model-picker.js';
import { effortOptions, effortSlug } from '../lib/toolbar.js';

export interface ModelTreePickerProps {
  groups: readonly ModelProviderGroup[];
  /** Number of official models hidden because the Agent CLI is not logged in. */
  hiddenUnauthenticatedCount?: number;
  /** model?.providerId ?? modelProviderId, supplied by App */
  providerId: string;
  model: ModelRefValue | null;
  effort: EffortLevel;
  /** toolbar.modelDisabled (ended only) */
  modelDisabled: boolean;
  /** toolbar.effortDisabled (ended only) */
  effortDisabled: boolean;
  onSelectProvider(providerId: string): void;
  onSelectModel(ref: ModelRefValue): void;
  onSelectEffort(level: EffortLevel): void;
}

type ColumnIndex = 0 | 1 | 2;

interface TreeOption {
  key: string;
  disabled: boolean;
}

function wrap(index: number, length: number): number {
  return ((index % length) + length) % length;
}

export function ModelTreePicker({
  groups,
  hiddenUnauthenticatedCount = 0,
  providerId,
  model,
  effort,
  modelDisabled,
  effortDisabled,
  onSelectProvider,
  onSelectModel,
  onSelectEffort,
}: ModelTreePickerProps): ReactElement {
  const m = useMessages();
  const copy = m.desktop.modelPicker;
  const COLUMN_LABELS = [copy.providers, copy.models, copy.efforts] as const;
  const [open, setOpen] = useState(false);
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const optionRefs = useRef(new Map<string, HTMLButtonElement>());
  const pendingFocusRef = useRef<string | null>(null);
  const popoverId = useId();

  const selectedGroup =
    groups.find((group) => group.providerId === providerId) ??
    findActiveGroup(groups, model);
  const activeModels = selectedGroup?.models ?? [];
  const activeModelItem =
    model === null
      ? undefined
      : activeModels.find((item) => sameModelRef(item.model, model));
  const levels = effortOptions(activeModelItem?.effectiveEffortLevels);

  const columns: readonly [TreeOption[], TreeOption[], TreeOption[]] = [
    groups.map((group) => ({ key: `p:${group.providerId}`, disabled: false })),
    activeModels.map((item) => ({
      key: `m:${modelKey(item.model)}`,
      disabled: item.state === AvailabilityState.UNAVAILABLE,
    })),
    levels.map((level) => ({ key: `e:${effortSlug(level)}`, disabled: false })),
  ];

  const selectedProviderKey =
    selectedGroup === null ? null : `p:${selectedGroup.providerId}`;
  const hiddenAll = groups.length === 0 && hiddenUnauthenticatedCount > 0;
  const providerText =
    selectedGroup?.name ??
    (hiddenAll ? copy.officialNotSignedIn : (model?.providerId ?? copy.noProviders));
  const modelText =
    activeModelItem !== undefined
      ? modelOptionLabel(activeModelItem, m)
      : hiddenAll
        ? copy.noModels
        : (model?.modelId ?? (groups.length === 0 ? copy.noModels : copy.chooseModel));
  const label = `${providerText} · ${modelText} · ${effortSlug(effort)}`;
  const title = `${
    selectedGroup === null
      ? hiddenAll
        ? copy.officialNotSignedIn
        : copy.noProviders
      : providerOptionLabel(selectedGroup, m)
  } · ${modelText}`;
  const disabled = modelDisabled && effortDisabled;

  const focusByKey = (key: string): void => {
    const element = optionRefs.current.get(key);
    if (element === undefined) return;
    setFocusKey(key);
    element.focus();
  };

  const closePicker = (restoreFocus: boolean): void => {
    setOpen(false);
    setFocusKey(null);
    if (restoreFocus) triggerRef.current?.focus();
  };

  const openPicker = (): void => {
    pendingFocusRef.current = selectedProviderKey ?? `e:${effortSlug(effort)}`;
    setOpen(true);
  };

  useEffect(() => {
    if (!open) return;
    const key = pendingFocusRef.current;
    pendingFocusRef.current = null;
    if (key === null) return;
    const element = optionRefs.current.get(key);
    if (element === undefined) return;
    setFocusKey(key);
    element.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: PointerEvent): void => {
      const target = event.target;
      if (target instanceof Node && rootRef.current?.contains(target)) return;
      setOpen(false);
      setFocusKey(null);
    };
    document.addEventListener('pointerdown', handlePointerDown, true);
    return () => document.removeEventListener('pointerdown', handlePointerDown, true);
  }, [open]);

  useEffect(() => {
    if (!disabled) return;
    setOpen(false);
    setFocusKey(null);
  }, [disabled]);

  const selectedIndex = (column: ColumnIndex): number => {
    if (column === 0) {
      return groups.findIndex((group) => group.providerId === selectedGroup?.providerId);
    }
    if (column === 1) {
      return activeModels.findIndex((item) => sameModelRef(item.model, model));
    }
    return levels.indexOf(effort);
  };

  const enabledIndexFrom = (options: readonly TreeOption[], start: number): number => {
    if (options.length === 0) return -1;
    for (let step = 0; step < options.length; step += 1) {
      const index = wrap(start + step, options.length);
      if (options[index]?.disabled !== true) return index;
    }
    return -1;
  };

  const enabledIndexFromEnd = (options: readonly TreeOption[]): number => {
    for (let index = options.length - 1; index >= 0; index -= 1) {
      if (options[index]?.disabled !== true) return index;
    }
    return -1;
  };

  const moveWithinColumn = (column: ColumnIndex, key: string, delta: number): void => {
    const options = columns[column];
    const index = options.findIndex((option) => option.key === key);
    if (index < 0) return;
    for (let step = 1; step <= options.length; step += 1) {
      const next = wrap(index + delta * step, options.length);
      const candidate = options[next];
      if (candidate !== undefined && !candidate.disabled) {
        focusByKey(candidate.key);
        return;
      }
    }
  };

  const moveToColumn = (from: ColumnIndex, delta: -1 | 1): void => {
    let target = from + delta;
    while (target >= 0 && target <= 2) {
      const column = target as ColumnIndex;
      const options = columns[column];
      if (options.length > 0) {
        const start = Math.max(0, selectedIndex(column));
        const index = enabledIndexFrom(options, start);
        const option = options[index];
        if (index >= 0 && option !== undefined) {
          focusByKey(option.key);
          return;
        }
      }
      target += delta;
    }
  };

  const handleOptionKeyDown = (
    event: KeyboardEvent<HTMLButtonElement>,
    column: ColumnIndex,
    key: string,
  ): void => {
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        moveWithinColumn(column, key, 1);
        break;
      case 'ArrowUp':
        event.preventDefault();
        moveWithinColumn(column, key, -1);
        break;
      case 'ArrowRight':
        event.preventDefault();
        moveToColumn(column, 1);
        break;
      case 'ArrowLeft':
        event.preventDefault();
        moveToColumn(column, -1);
        break;
      case 'Home': {
        event.preventDefault();
        const index = enabledIndexFrom(columns[column], 0);
        const option = columns[column][index];
        if (option !== undefined) focusByKey(option.key);
        break;
      }
      case 'End': {
        event.preventDefault();
        const index = enabledIndexFromEnd(columns[column]);
        const option = columns[column][index];
        if (option !== undefined) focusByKey(option.key);
        break;
      }
      default:
        break;
    }
  };

  const handleRootKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== 'Escape' || !open) return;
    event.preventDefault();
    closePicker(true);
  };

  const handleBlur = (event: FocusEvent<HTMLDivElement>): void => {
    const next = event.relatedTarget;
    // Clicking non-focusable content inside the popover can report a null
    // relatedTarget; keep the popover open and let outside pointerdown close it.
    if (next === null) return;
    if (rootRef.current?.contains(next)) return;
    closePicker(false);
  };

  const handleProviderClick = (group: ModelProviderGroup): void => {
    if (selectedGroup?.providerId === group.providerId) return;
    onSelectProvider(group.providerId);
  };

  const handleModelClick = (item: ModelAvailability): void => {
    if (item.model === undefined) return;
    if (sameModelRef(item.model, model)) return;
    onSelectModel(item.model);
  };

  const handleEffortClick = (level: EffortLevel): void => {
    if (level !== effort) onSelectEffort(level);
    closePicker(true);
  };

  const renderOption = (
    column: ColumnIndex,
    option: TreeOption,
    selected: boolean,
    testId: string,
    content: ReactNode,
    onActivate: () => void,
  ): ReactElement => (
    <button
      key={option.key}
      ref={(element) => {
        if (element === null) optionRefs.current.delete(option.key);
        else optionRefs.current.set(option.key, element);
      }}
      type="button"
      role="option"
      aria-selected={selected}
      className={`model-tree-option${selected ? ' is-selected' : ''}`}
      data-testid={testId}
      disabled={option.disabled}
      tabIndex={focusKey === option.key ? 0 : -1}
      onFocus={() => setFocusKey(option.key)}
      onKeyDown={(event) => handleOptionKeyDown(event, column, option.key)}
      onClick={onActivate}
    >
      <span className="model-tree-option-label">{content}</span>
      {selected && (
        <span className="model-tree-check" aria-hidden="true">
          ✓
        </span>
      )}
    </button>
  );

  return (
    <div
      className="model-tree"
      ref={rootRef}
      onKeyDown={handleRootKeyDown}
      onBlur={handleBlur}
    >
      <button
        ref={triggerRef}
        type="button"
        className={`pill pill-model-tree model-tree-trigger${open ? ' is-open' : ''}`}
        data-testid="model-tree-trigger"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? popoverId : undefined}
        aria-label={fillTemplate(copy.triggerAria, { label })}
        title={title}
        disabled={disabled}
        onClick={() => {
          if (open) closePicker(true);
          else openPicker();
        }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' && !open) {
            event.preventDefault();
            openPicker();
          }
        }}
      >
        <span className="model-tree-trigger-label" data-testid="model-tree-trigger-label">
          {label}
        </span>
        <span className="model-tree-caret" aria-hidden="true">
          ▾
        </span>
      </button>
      {open && (
        <div
          id={popoverId}
          className="model-tree-popover"
          role="dialog"
          aria-label={copy.dialogAria}
          data-testid="model-tree-popover"
        >
          <div
            className="model-tree-column"
            role="listbox"
            aria-label={COLUMN_LABELS[0]}
            data-testid="model-tree-providers"
          >
            {groups.length === 0 && (
              <div className="model-tree-empty" data-testid="model-tree-providers-empty">
                {hiddenUnauthenticatedCount > 0
                  ? copy.officialHidden
                  : copy.noProviders}
              </div>
            )}
            {groups.map((group) => {
              const selected = selectedGroup?.providerId === group.providerId;
              return renderOption(
                0,
                { key: `p:${group.providerId}`, disabled: false },
                selected,
                `model-tree-provider-${group.providerId}`,
                providerOptionLabel(group, m),
                () => handleProviderClick(group),
              );
            })}
          </div>
          <div
            className="model-tree-column"
            role="listbox"
            aria-label={COLUMN_LABELS[1]}
            data-testid="model-tree-models"
          >
            {activeModels.length === 0 && (
              <div className="model-tree-empty" data-testid="model-tree-models-empty">
                {hiddenAll ? copy.officialHidden : copy.noModels}
              </div>
            )}
            {activeModels.map((item) => {
              const selected = sameModelRef(item.model, model);
              return renderOption(
                1,
                {
                  key: `m:${modelKey(item.model)}`,
                  disabled: item.state === AvailabilityState.UNAVAILABLE,
                },
                selected,
                `model-tree-model-${modelKey(item.model)}`,
                modelOptionLabel(item, m),
                () => handleModelClick(item),
              );
            })}
          </div>
          <div
            className="model-tree-column"
            role="listbox"
            aria-label={COLUMN_LABELS[2]}
            data-testid="model-tree-efforts"
          >
            {levels.map((level) => {
              const selected = level === effort;
              return renderOption(
                2,
                { key: `e:${effortSlug(level)}`, disabled: false },
                selected,
                `model-tree-effort-${effortSlug(level)}`,
                effortSlug(level),
                () => handleEffortClick(level),
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
