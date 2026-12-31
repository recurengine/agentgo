import { Linking } from 'react-native';
import { isHttpUrl, openInSystemBrowser, urlHost } from '../browser-url';

beforeEach(() => {
  jest.clearAllMocks();
  (Linking.openURL as jest.Mock).mockResolvedValue(undefined);
});

describe('in-app browser URL helpers', () => {
  it('只把 http/https 识别为内嵌可打开链接', () => {
    expect(isHttpUrl('https://example.com/a')).toBe(true);
    expect(isHttpUrl('  HTTP://example.com')).toBe(true);
    expect(isHttpUrl('mailto:hi@example.com')).toBe(false);
    expect(isHttpUrl('javascript:alert(1)')).toBe(false);
    expect(isHttpUrl('example.com')).toBe(false);
  });

  it('提取主机名并去掉凭据、保留端口', () => {
    expect(urlHost('https://example.com/a?b=1#c')).toBe('example.com');
    expect(urlHost('http://user:pass@example.com:8080/x')).toBe('example.com:8080');
    expect(urlHost('https://example.com')).toBe('example.com');
  });

  it('系统浏览器打开失败不抛出', async () => {
    (Linking.openURL as jest.Mock).mockRejectedValueOnce(new Error('unsupported'));
    openInSystemBrowser('mailto:hi@example.com');
    expect(Linking.openURL).toHaveBeenCalledWith('mailto:hi@example.com');
    await Promise.resolve();
  });
});
