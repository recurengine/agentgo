import { darkTokens, tokens } from '@agentgo/design-tokens';

/** Semantic colors consumed by the mobile style sheets. */
export interface ThemeColors {
  bg: string;
  rail: string;
  surface: string;
  surface2: string;
  surface3: string;
  elevated: string;
  composer: string;
  selected: string;
  border: string;
  borderStrong: string;
  text: string;
  text2: string;
  muted: string;
  accent: string;
  accentSoft: string;
  accentSoftBorder: string;
  accentFg: string;
  userBubble: string;
  userBubbleText: string;
  ok: string;
  okSoft: string;
  warn: string;
  warnSoft: string;
  danger: string;
  dangerSoft: string;
  mediaStage: string;
  viz1: string;
  viz2: string;
  viz3: string;
}

/** Default light theme. Keep every value sourced from the shared design tokens. */
export const lightColors: ThemeColors = {
  bg: tokens.color.bg,
  rail: tokens.color.rail,
  surface: tokens.color.surface,
  surface2: tokens.color.surface2,
  surface3: tokens.color.surface3,
  elevated: tokens.color.elevated,
  composer: tokens.color.composer,
  selected: tokens.color.selected,
  border: tokens.color.border,
  borderStrong: tokens.color.borderStrong,
  text: tokens.color.text,
  text2: tokens.color.text2,
  muted: tokens.color.muted,
  accent: tokens.color.accent,
  accentSoft: tokens.color.accentSoft,
  accentSoftBorder: tokens.color.accentSoftBorder,
  accentFg: tokens.color.accentFg,
  userBubble: tokens.color.userBubble,
  userBubbleText: tokens.color.userBubbleText,
  ok: tokens.color.ok,
  okSoft: tokens.color.okSoft,
  warn: tokens.color.warn,
  warnSoft: tokens.color.warnSoft,
  danger: tokens.color.danger,
  dangerSoft: tokens.color.dangerSoft,
  mediaStage: tokens.color.mediaStage,
  viz1: tokens.color.viz1,
  viz2: tokens.color.viz2,
  viz3: tokens.color.viz3,
};

/** Default dark theme. */
export const darkColors: ThemeColors = {
  bg: darkTokens.bg,
  rail: darkTokens.rail,
  surface: darkTokens.surface,
  surface2: darkTokens.surface2,
  surface3: darkTokens.surface3,
  elevated: darkTokens.elevated,
  composer: darkTokens.composer,
  selected: darkTokens.selected,
  border: darkTokens.border,
  borderStrong: darkTokens.borderStrong,
  text: darkTokens.text,
  text2: darkTokens.text2,
  muted: darkTokens.muted,
  accent: darkTokens.accent,
  accentSoft: darkTokens.accentSoft,
  accentSoftBorder: darkTokens.accentSoftBorder,
  accentFg: darkTokens.accentFg,
  userBubble: darkTokens.userBubble,
  userBubbleText: darkTokens.userBubbleText,
  ok: darkTokens.ok,
  okSoft: darkTokens.okSoft,
  warn: darkTokens.warn,
  warnSoft: darkTokens.warnSoft,
  danger: darkTokens.danger,
  dangerSoft: darkTokens.dangerSoft,
  mediaStage: darkTokens.mediaStage,
  viz1: darkTokens.viz1,
  viz2: darkTokens.viz2,
  viz3: darkTokens.viz3,
};
