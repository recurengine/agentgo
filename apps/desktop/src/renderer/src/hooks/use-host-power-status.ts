import { useEffect, useState } from 'react';
import type { DaemonClient } from '@agentgo/client/daemon';
import { HostSleepPolicy } from '@agentgo/proto/daemon';

const POLL_MS = 10_000;

export type HostSleepPolicyView = 'unknown' | 'never' | 'idle';

/** 主机电源状态的渲染层视图。 */
export interface HostPowerStatusView {
  platform: string;
  policy: HostSleepPolicyView;
  idleSleepSeconds: number;
  inhibited: boolean;
  onBattery: boolean;
  portable: boolean;
}

export interface UseHostPowerStatusOptions {
  client: DaemonClient | null;
  /** 仅在移动端访问分组可见时启用。 */
  enabled: boolean;
}

function policyFromWire(value: HostSleepPolicy): HostSleepPolicyView {
  switch (value) {
    case HostSleepPolicy.NEVER:
      return 'never';
    case HostSleepPolicy.IDLE:
      return 'idle';
    default:
      return 'unknown';
  }
}

/**
 * 读取 Daemon 的主机电源状态；分组可见时立即读取并周期性刷新，
 * 窗口重新聚焦时也刷新。失败保留上次结果，不弹错误。
 */
export function useHostPowerStatus({
  client,
  enabled,
}: UseHostPowerStatusOptions): HostPowerStatusView | null {
  const [status, setStatus] = useState<HostPowerStatusView | null>(null);

  useEffect(() => {
    if (client === null || !enabled) return undefined;
    let cancelled = false;
    const refresh = (): void => {
      void client
        .getPowerStatus({})
        .then((reply) => {
          if (cancelled) return;
          setStatus({
            platform: reply.platform,
            policy: policyFromWire(reply.policy),
            idleSleepSeconds: reply.idleSleepSeconds,
            inhibited: reply.inhibited,
            onBattery: reply.onBattery,
            portable: reply.portable,
          });
        })
        .catch(() => {
          if (cancelled) return;
          // 首次读取失败时如实显示无法检测；后续失败保留上次结果。
          setStatus((previous) =>
            previous ?? {
              platform: '',
              policy: 'unknown',
              idleSleepSeconds: 0,
              inhibited: false,
              onBattery: false,
              portable: false,
            },
          );
        });
    };
    refresh();
    const timer = setInterval(refresh, POLL_MS);
    const onFocus = (): void => refresh();
    window.addEventListener('focus', onFocus);
    return () => {
      cancelled = true;
      clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, [client, enabled]);

  return status;
}
