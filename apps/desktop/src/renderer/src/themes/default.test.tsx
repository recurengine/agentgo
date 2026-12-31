import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { darkTokens, gitStatusColors, tokens } from '@agentgo/design-tokens';

const themeCss = readFileSync(
  resolve(process.cwd(), 'apps/desktop/src/renderer/src/themes/default.css'),
  'utf8',
);

function blockValue(block: string, name: string): string | undefined {
  return new RegExp(`--${name}:\\s*([^;]+);`).exec(block)?.[1]?.trim();
}

describe('desktop default theme', () => {
  const darkStart = themeCss.indexOf('html[data-theme="dark"]');
  const lightBlock = themeCss.slice(0, darkStart);
  const darkBlock = themeCss.slice(darkStart);

  it('light values come from the shared design tokens', () => {
    expect(blockValue(lightBlock, 'bg')).toBe(tokens.color.bg);
    expect(blockValue(lightBlock, 'surface-2')).toBe(tokens.color.surface2);
    expect(blockValue(lightBlock, 'text-2')).toBe(tokens.color.text2);
    expect(blockValue(lightBlock, 'accent')).toBe(tokens.color.accent);
    expect(blockValue(lightBlock, 'accent-hover')).toBe(tokens.color.accentHover);
    expect(blockValue(lightBlock, 'user-bubble')).toBe(tokens.color.userBubble);
    expect(blockValue(lightBlock, 'media-stage')).toBe(tokens.color.mediaStage);
  });

  it('dark values come from the shared design tokens', () => {
    expect(blockValue(darkBlock, 'bg')).toBe(darkTokens.bg);
    expect(blockValue(darkBlock, 'surface-2')).toBe(darkTokens.surface2);
    expect(blockValue(darkBlock, 'accent')).toBe(darkTokens.accent);
    expect(blockValue(darkBlock, 'media-stage')).toBe(darkTokens.mediaStage);
  });

  it('does not reintroduce removed aliases', () => {
    expect(themeCss).not.toContain('--accent-send');
    expect(themeCss).not.toContain('--info');
  });

  it('git branch status chips stay theme-independent', () => {
    expect(blockValue(lightBlock, 'git-status-uncommitted')).toBe(gitStatusColors.uncommitted);
    expect(blockValue(lightBlock, 'git-status-unmerged')).toBe(gitStatusColors.unmerged);
    expect(blockValue(lightBlock, 'git-status-fg')).toBe(gitStatusColors.foreground);
    expect(blockValue(darkBlock, 'git-status-uncommitted')).toBeUndefined();
    expect(blockValue(darkBlock, 'git-status-unmerged')).toBeUndefined();
    expect(blockValue(darkBlock, 'git-status-fg')).toBeUndefined();
  });
});
