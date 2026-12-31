import { describe, expect, it } from 'vitest';
import { darkTokens, radius, rnTokens, tokens } from './index.js';

describe('design tokens', () => {
  it('包含浅色与深色变量', () => {
    expect(darkTokens.bg).not.toBe(tokens.color.bg);
  });

  it('圆角刻度与桌面端一致', () => {
    expect(radius).toEqual({
      xs: '4px',
      sm: '6px',
      base: '8px',
      md: '10px',
      lg: '12px',
      xl: '16px',
    });
    expect(tokens.radius).toBe(radius);
  });

  it('RN 映射复用同一套颜色与刻度', () => {
    expect(rnTokens.color).toBe(tokens.color);
    expect(rnTokens.darkColor).toBe(darkTokens);
    for (const key of ['xs', 'sm', 'base', 'md', 'lg', 'xl'] as const) {
      expect(rnTokens.radius[key]).toBe(Number.parseInt(tokens.radius[key], 10));
    }
    expect(rnTokens.radius.pill).toBe(999);
    expect(rnTokens.spacing.md).toBe(Number.parseInt(tokens.spacing.md, 10));
  });

  it('RN 阴影深浅色强度不同', () => {
    expect(rnTokens.shadow.light.sm.elevation).toBe(1);
    expect(rnTokens.shadow.light.md.shadowOpacity).toBeCloseTo(0.08);
    expect(rnTokens.shadow.dark.md.shadowOpacity).toBeCloseTo(0.36);
    expect(rnTokens.shadow.dark.md.shadowRadius).toBe(8);
  });
});
