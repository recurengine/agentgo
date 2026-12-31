import {
  clampEffort as clampEffortLevel,
  effortOptions as effortOptionsFor,
} from '@agentgo/core/model-selection';
import { EffortLevel } from '@agentgo/proto/daemon';

export type UiSessionStatus = 'completed' | 'running' | 'pending' | 'ended';

export interface ToolbarState {
  agentDisabled: boolean;
  modeDisabled: boolean;
  modelDisabled: boolean;
  effortDisabled: boolean;
  canInterrupt: boolean;
}

export function toolbarState(status: UiSessionStatus): ToolbarState {
  const busy = status === 'running' || status === 'pending';
  return {
    agentDisabled: busy || status === 'ended',
    modeDisabled: status === 'ended',
    modelDisabled: status === 'ended',
    effortDisabled: status === 'ended',
    canInterrupt: busy,
  };
}

export const EFFORT_LEVELS: readonly EffortLevel[] = [
  EffortLevel.LOW,
  EffortLevel.MEDIUM,
  EffortLevel.HIGH,
  EffortLevel.XHIGH,
  EffortLevel.MAX,
  EffortLevel.ULTRA,
  EffortLevel.PERSISTENT,
];

/** Unknown model capabilities fall back to the classic three levels. */
export const DEFAULT_EFFORT_LEVELS: readonly EffortLevel[] = [
  EffortLevel.LOW,
  EffortLevel.MEDIUM,
  EffortLevel.HIGH,
];

export function nextEffort(current: EffortLevel, supported: readonly EffortLevel[]): EffortLevel {
  return clampEffortLevel(
    EFFORT_LEVELS,
    current,
    supported.length > 0 ? supported : DEFAULT_EFFORT_LEVELS,
  );
}

export function effortOptions(levels?: readonly EffortLevel[]): EffortLevel[] {
  return effortOptionsFor(
    EFFORT_LEVELS,
    levels !== undefined && levels.length > 0 ? levels : DEFAULT_EFFORT_LEVELS,
  );
}

export function effortSlug(
  level: EffortLevel,
): 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultra' | 'persistent' {
  switch (level) {
    case EffortLevel.LOW:
      return 'low';
    case EffortLevel.HIGH:
      return 'high';
    case EffortLevel.XHIGH:
      return 'xhigh';
    case EffortLevel.MAX:
      return 'max';
    case EffortLevel.ULTRA:
      return 'ultra';
    case EffortLevel.PERSISTENT:
      return 'persistent';
    default:
      return 'medium';
  }
}
