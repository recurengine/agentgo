import { useCallback, useEffect, useRef, useState } from 'react';

export interface AppBarSync {
  /** 当前是否有页面网络请求进行中。 */
  syncing: boolean;
  /** 开始一次网络同步；返回幂等的结束函数，支持并发请求计数。 */
  begin(): () => void;
}

/**
 * 页面网络刷新状态：用于向共享 AppBar 上报进行中指示，或供会话详情
 * 页面直接传给自身 AppBar。只有最后一个 end 才会清除。
 */
export function useAppBarSync(
  onSyncingChange?: (syncing: boolean) => void,
): AppBarSync {
  const [syncing, setSyncing] = useState(false);
  const pending = useRef(0);

  const begin = useCallback((): (() => void) => {
    pending.current += 1;
    if (pending.current === 1) setSyncing(true);
    let ended = false;
    return () => {
      if (ended) return;
      ended = true;
      pending.current = Math.max(0, pending.current - 1);
      if (pending.current === 0) setSyncing(false);
    };
  }, []);

  useEffect(() => {
    onSyncingChange?.(syncing);
  }, [onSyncingChange, syncing]);

  useEffect(
    () => () => {
      onSyncingChange?.(false);
    },
    [onSyncingChange],
  );

  return { syncing, begin };
}
