import { resolveMobileLanguage } from '../language';

describe('[mobile-workspace/language-follow-system] 跟随系统语言', () => {
  it('系统中文使用简体中文', () => {
    expect(resolveMobileLanguage('system', 'zh')).toBe('zh-CN');
    expect(resolveMobileLanguage('system', 'zh-Hans')).toBe('zh-CN');
  });

  it('其他系统语言使用英文', () => {
    expect(resolveMobileLanguage('system', 'en')).toBe('en');
    expect(resolveMobileLanguage('system', 'fr-FR')).toBe('en');
  });

  it('无法读取系统语言时回退简体中文', () => {
    expect(resolveMobileLanguage('system', null)).toBe('zh-CN');
    expect(resolveMobileLanguage('system', undefined)).toBe('zh-CN');
    expect(resolveMobileLanguage('system', '')).toBe('zh-CN');
  });

  it('手动选择覆盖系统语言', () => {
    expect(resolveMobileLanguage('en', 'zh')).toBe('en');
    expect(resolveMobileLanguage('zh-CN', 'en')).toBe('zh-CN');
  });
});
