import * as SecureStore from 'expo-secure-store';
import { clearAiConsent, loadAiConsent, saveAiConsent } from '../ai-consent';

afterEach(() => jest.restoreAllMocks());

describe('安装级 AI 数据共享确认标记', () => {
  it('saves, loads and clears the acknowledgement', async () => {
    expect(await loadAiConsent()).toBe(false);
    await saveAiConsent();
    expect(await loadAiConsent()).toBe(true);
    await clearAiConsent();
    expect(await loadAiConsent()).toBe(false);
  });

  it('treats storage read failures as not acknowledged', async () => {
    jest.spyOn(SecureStore, 'getItemAsync').mockRejectedValueOnce(new Error('keychain locked'));
    expect(await loadAiConsent()).toBe(false);
  });
});
