declare global {
  var __AGENTGO_DISABLE_VIRTUALIZATION__: boolean | undefined;
}

/** Virtualization needs layout measurement; tests render everything instead. */
export function virtualizationEnabled(): boolean {
  return (
    globalThis.__AGENTGO_DISABLE_VIRTUALIZATION__ !== true &&
    typeof ResizeObserver !== 'undefined'
  );
}
