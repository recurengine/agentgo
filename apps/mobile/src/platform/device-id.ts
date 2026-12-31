import * as SecureStore from 'expo-secure-store';

const DEVICE_ID_KEY = 'agentgo.mobile.device-id';

let cached: string | null = null;

function formatUuidV4(bytes: Uint8Array): string {
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  let hex = '';
  for (const byte of bytes) hex += byte.toString(16).padStart(2, '0');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function generateDeviceId(): string {
  const crypto = globalThis.crypto;
  if (typeof crypto?.randomUUID === 'function') return crypto.randomUUID();
  const bytes = new Uint8Array(16);
  if (typeof crypto?.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let index = 0; index < bytes.length; index += 1) {
      bytes[index] = Math.floor(Math.random() * 256);
    }
  }
  return formatUuidV4(bytes);
}

/** 读取安装级设备标识；首次运行时生成并持久化，之后不随登录状态变化。 */
export async function loadDeviceId(): Promise<string> {
  if (cached !== null) return cached;
  const stored = await SecureStore.getItemAsync(DEVICE_ID_KEY);
  if (stored !== null && stored.length > 0) {
    cached = stored;
    return stored;
  }
  const created = generateDeviceId();
  await SecureStore.setItemAsync(DEVICE_ID_KEY, created);
  cached = created;
  return created;
}

/** 仅供测试重置内存缓存；不会删除已持久化的标识。 */
export function resetDeviceIdCache(): void {
  cached = null;
}
