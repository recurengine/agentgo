import { requireOptionalNativeModule } from 'expo';

export interface RelayCompressionNativeModule {
  compress(data: Uint8Array): Promise<Uint8Array>;
  decompress(data: Uint8Array, maxBytes: number): Promise<Uint8Array>;
}

function loadRelayCompression(): RelayCompressionNativeModule | null {
  try {
    const module = requireOptionalNativeModule<RelayCompressionNativeModule>('RelayCompression');
    return module !== null &&
      typeof module.compress === 'function' &&
      typeof module.decompress === 'function'
      ? module
      : null;
  } catch {
    return null;
  }
}

export const relayCompression = loadRelayCompression();
