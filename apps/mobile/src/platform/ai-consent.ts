import * as SecureStore from 'expo-secure-store';

const CONSENT_KEY = 'agentgo.mobile.ai-consent';

/** 读取安装级 AI 数据共享确认标记；读取失败按未确认处理。 */
export async function loadAiConsent(): Promise<boolean> {
  try {
    return (await SecureStore.getItemAsync(CONSENT_KEY)) === '1';
  } catch {
    return false;
  }
}

export async function saveAiConsent(): Promise<void> {
  await SecureStore.setItemAsync(CONSENT_KEY, '1');
}

export async function clearAiConsent(): Promise<void> {
  await SecureStore.deleteItemAsync(CONSENT_KEY);
}
