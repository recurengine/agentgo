import { darkTokens, gitStatusColors, rnTokens, tokens } from '@agentgo/design-tokens';
import { darkStyles, lightStyles } from '../styles';
import { darkColors, lightColors } from '../themes/default';
import { createTheme, resolveThemeScheme } from '../theme';

describe('mobile theme', () => {
  it('跟随系统并支持显式覆盖', () => {
    expect(resolveThemeScheme('system', 'dark')).toBe('dark');
    expect(resolveThemeScheme('system', 'light')).toBe('light');
    expect(resolveThemeScheme('system', null)).toBe('light');
    expect(resolveThemeScheme('light', 'dark')).toBe('light');
    expect(resolveThemeScheme('dark', 'light')).toBe('dark');
  });

  it('深色使用深色令牌与样式', () => {
    const theme = createTheme('dark', 'light');
    expect(theme.colors).toBe(darkColors);
    expect(theme.styles.screen.backgroundColor).toBe(darkColors.bg);
    const light = createTheme('system', 'light');
    expect(light.colors).toBe(lightColors);
  });

  it('色板来自共享设计令牌（与桌面端一致）', () => {
    expect(lightColors.bg).toBe(tokens.color.bg);
    expect(lightColors.rail).toBe(tokens.color.rail);
    expect(lightColors.surface3).toBe(tokens.color.surface3);
    expect(lightColors.composer).toBe(tokens.color.composer);
    expect(lightColors.selected).toBe(tokens.color.selected);
    expect(lightColors.accent).toBe(tokens.color.accent);
    expect(lightColors.userBubble).toBe(tokens.color.userBubble);
    expect(lightColors.userBubbleText).toBe(tokens.color.userBubbleText);

    expect(darkColors.bg).toBe(darkTokens.bg);
    expect(darkColors.rail).toBe(darkTokens.rail);
    expect(darkColors.surface).toBe(darkTokens.surface);
    expect(darkColors.composer).toBe(darkTokens.composer);
    expect(darkColors.userBubble).toBe(darkTokens.userBubble);
  });

  it('圆角与交互色使用设计令牌', () => {
    expect(lightStyles.card.borderRadius).toBe(rnTokens.radius.lg);
    expect(lightStyles.settingCard.borderRadius).toBe(rnTokens.radius.lg);
    expect(lightStyles.sendButton.backgroundColor).toBe(tokens.color.accent);
    expect(lightStyles.segmentTabActive.borderBottomColor).toBe(tokens.color.accent);
  });

  it('Git 分支状态标签颜色不随主题变化', () => {
    expect(lightStyles.sessionCardBranchUncommitted.backgroundColor).toBe(
      gitStatusColors.uncommitted,
    );
    expect(darkStyles.sessionCardBranchUncommitted.backgroundColor).toBe(
      gitStatusColors.uncommitted,
    );
    expect(lightStyles.sessionCardBranchUnmerged.backgroundColor).toBe(
      gitStatusColors.unmerged,
    );
    expect(darkStyles.sessionCardBranchUnmerged.backgroundColor).toBe(
      gitStatusColors.unmerged,
    );
    expect(lightStyles.sessionCardBranchChip.color).toBe(gitStatusColors.foreground);
    expect(darkStyles.sessionCardBranchChip.color).toBe(gitStatusColors.foreground);
  });
});

describe('[mobile-workspace/composer-input-grow-to-ten-lines] 输入框随内容增高至 10 行封顶', () => {
  it('最大高度为 10 行行高加上下内边距且最小高度保持单行', () => {
    expect(lightStyles.composerText.fontSize).toBe(15);
    expect(lightStyles.composerText.lineHeight).toBe(24);
    expect(lightStyles.composerText.paddingTop).toBe(6);
    expect(lightStyles.composerText.paddingBottom).toBe(6);
    expect(lightStyles.composerText.minHeight).toBe(44);
    expect(lightStyles.composerText.maxHeight).toBe(24 * 10 + 6 + 6);
    expect(darkStyles.composerText.maxHeight).toBe(lightStyles.composerText.maxHeight);
  });
});
