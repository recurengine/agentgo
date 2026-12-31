import { describe, expect, it, vi } from 'vitest';
import { buildAppMenuTemplate, type AppMenuItem } from './app-menu-template.js';

function labels(template: AppMenuItem[]): string[] {
  const out: string[] = [];
  for (const item of template) {
    if (item.label !== undefined) out.push(item.label);
    for (const child of item.submenu ?? []) {
      if (child.label !== undefined) out.push(child.label);
    }
  }
  return out;
}

describe('[desktop-shell/app-menu-language] 应用菜单随语言切换', () => {
  it('中文菜单包含设置、编辑与窗口项', () => {
    const openSettings = vi.fn();
    const template = buildAppMenuTemplate(
      'zh-CN',
      { showWindow: vi.fn(), openSettings },
      true,
    );
    const text = labels(template);
    expect(text).toContain('关于 agentgo');
    expect(text).toContain('设置…');
    expect(text).toContain('编辑');
    expect(text).toContain('窗口');
    const appMenu = template[0]?.submenu?.find((item) => item.label === '设置…');
    appMenu?.click?.();
    expect(openSettings).toHaveBeenCalledTimes(1);
  });

  it('英文菜单使用英文文案并保留角色', () => {
    const template = buildAppMenuTemplate(
      'en',
      { showWindow: vi.fn(), openSettings: vi.fn() },
      true,
    );
    const text = labels(template);
    expect(text).toContain('About agentgo');
    expect(text).toContain('Settings…');
    expect(text).toContain('Edit');
    expect(text).toContain('Window');
    const edit = template.find((item) => item.label === 'Edit');
    expect(edit?.submenu?.map((item) => item.role)).toContain('copy');
    expect(edit?.submenu?.map((item) => item.role)).toContain('selectAll');
  });

  it('非 macOS 菜单不含隐藏与前置角色', () => {
    const template = buildAppMenuTemplate(
      'en',
      { showWindow: vi.fn(), openSettings: vi.fn() },
      false,
    );
    const roles = template.flatMap((item) => item.submenu?.map((child) => child.role) ?? []);
    expect(roles).not.toContain('hide');
    expect(roles).not.toContain('front');
  });
});
