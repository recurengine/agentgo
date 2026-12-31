declare global {
  var __AGENTGO_DISABLE_VIRTUALIZATION__: boolean | undefined;
}

/** FlashList needs native layout; component tests render ScrollView instead. */
export function virtualizationEnabled(): boolean {
  return globalThis.__AGENTGO_DISABLE_VIRTUALIZATION__ !== true;
}
