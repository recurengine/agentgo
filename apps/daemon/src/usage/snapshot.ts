import type { UsageReason, UsageReport } from '@agentgo/llm/usage';

export interface UsageRef {
  kind: 'added_provider' | 'official_subscription';
  id: string;
}

export interface UsageSnapshot {
  ref: UsageRef;
  usage: UsageReport;
  fetchedAt: number;
  stale: boolean;
  staleReason?: UsageReason;
}
