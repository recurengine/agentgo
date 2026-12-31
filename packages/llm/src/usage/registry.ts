import { balanceAdapters } from './adapters/balance.js';
import { codingPlanAdapters } from './adapters/coding-plans.js';
import { volcengineAdapter } from './adapters/volcengine.js';
import { detectUsageAdapter } from './detect.js';
import type { UsageAdapter, UsageAdapterId } from './types.js';

export const usageAdapters: readonly UsageAdapter[] = [
  ...balanceAdapters,
  ...codingPlanAdapters,
  volcengineAdapter,
];

export function usageAdapterById(id: string): UsageAdapter | null {
  return usageAdapters.find((adapter) => adapter.id === id) ?? null;
}

export interface UsageAdapterOption {
  id: UsageAdapterId;
  label: string;
}

export function usageAdapterOptions(): UsageAdapterOption[] {
  return usageAdapters.map((adapter) => ({ id: adapter.id, label: adapter.label }));
}

export { detectUsageAdapter };
