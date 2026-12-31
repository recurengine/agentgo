import { useCallback, useEffect, useRef, useState } from 'react';
import { create } from '@bufbuild/protobuf';
import type { DaemonClient } from '@agentgo/client/daemon';
import {
  ProviderUsageKind,
  ProviderUsageRefSchema,
  type ProviderUsage,
} from '@agentgo/proto/daemon';

export interface UseProviderUsageOptions {
  client: DaemonClient | null;
  active: boolean;
  /** 供应商配置变更时递增，触发重新查询。 */
  revision: number;
}

export interface UseProviderUsageResult {
  providerUsages: Record<string, ProviderUsage>;
  officialUsages: Record<string, ProviderUsage>;
  loading: boolean;
  refreshAll: () => Promise<void>;
  refreshOne: (target: { kind: ProviderUsageKind; id: string }) => Promise<void>;
}

function byTarget(
  entries: readonly ProviderUsage[],
): Record<string, ProviderUsage> {
  const map: Record<string, ProviderUsage> = {};
  for (const entry of entries) {
    if (entry.ref !== undefined && entry.ref.id.length > 0) {
      map[entry.ref.id] = entry;
    }
  }
  return map;
}

export function useProviderUsage(
  options: UseProviderUsageOptions,
): UseProviderUsageResult {
  const { client, active, revision } = options;
  const [providerUsages, setProviderUsages] = useState<Record<string, ProviderUsage>>({});
  const [officialUsages, setOfficialUsages] = useState<Record<string, ProviderUsage>>({});
  const [loading, setLoading] = useState(false);
  const sequence = useRef(0);
  const loaded = useRef(false);

  const refreshAll = useCallback(async (): Promise<void> => {
    if (client === null) return;
    const seq = sequence.current + 1;
    sequence.current = seq;
    if (!loaded.current) setLoading(true);
    try {
      const [providers, official] = await Promise.all([
        client.listProviderUsages({ refresh: false }),
        client.listOfficialSubscriptionUsages({ refresh: false }),
      ]);
      if (sequence.current !== seq) return;
      setProviderUsages(byTarget(providers.entries));
      setOfficialUsages(byTarget(official.entries));
      loaded.current = true;
    } catch {
      // 保留上次结果；下一次轮询重试。
    } finally {
      if (sequence.current === seq) setLoading(false);
    }
  }, [client]);

  useEffect(() => {
    if (!active || client === null) return;
    void refreshAll();
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void refreshAll();
    }, 60_000);
    const onVisibility = (): void => {
      if (document.visibilityState === 'visible') void refreshAll();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [active, client, revision, refreshAll]);

  const refreshOne = useCallback(
    async (target: { kind: ProviderUsageKind; id: string }): Promise<void> => {
      if (client === null) return;
      try {
        const response = await client.getProviderUsage({
          target: create(ProviderUsageRefSchema, target),
          refresh: true,
        });
        const usage = response.usage;
        const ref = usage?.ref;
        if (usage === undefined || ref === undefined) return;
        if (ref.kind === ProviderUsageKind.OFFICIAL_SUBSCRIPTION) {
          setOfficialUsages((previous) => ({ ...previous, [ref.id]: usage }));
        } else {
          setProviderUsages((previous) => ({ ...previous, [ref.id]: usage }));
        }
      } catch {
        // 手动刷新失败时保留旧值；详情组件仍会显示 stale/错误。
      }
    },
    [client],
  );

  return {
    providerUsages,
    officialUsages,
    loading,
    refreshAll,
    refreshOne,
  };
}
