import { requireOptionalNativeModule } from 'expo';

/** 原生 AES-256-GCM 单帧解密；不可用时由调用方回退到纯 JS 实现。 */
export interface ContentCryptoNativeModule {
  decryptFrame(
    key: Uint8Array,
    nonce: Uint8Array,
    aad: Uint8Array,
    sealed: Uint8Array,
  ): Uint8Array;
}

function loadContentCrypto(): ContentCryptoNativeModule | null {
  try {
    const module = requireOptionalNativeModule<ContentCryptoNativeModule>('ContentCrypto');
    return module !== null && typeof module.decryptFrame === 'function' ? module : null;
  } catch {
    return null;
  }
}

export const contentCrypto = loadContentCrypto();
