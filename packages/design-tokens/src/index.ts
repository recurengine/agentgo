/** Shared design tokens for agentgo clients (ChatGPT-inspired neutral palette). */
export const radius = {
  xs: '4px',
  sm: '6px',
  base: '8px',
  md: '10px',
  lg: '12px',
  xl: '16px',
} as const;

export const tokens = {
  color: {
    bg: '#ffffff',
    rail: '#f3f3f3',
    topbar: '#f3f3f3',
    surface: '#f9f9f9',
    surface2: '#f3f3f3',
    surface3: '#ededed',
    elevated: '#ffffff',
    composer: '#ffffff',
    selected: '#ededed',
    border: '#e5e5e5',
    borderStrong: '#d4d4d4',
    text: '#0d0d0d',
    text2: '#5d5d5d',
    muted: '#8f8f8f',
    accent: '#0169cc',
    accentHover: '#004f99',
    accentFg: '#ffffff',
    accentSoft: '#e5f3ff',
    accentSoftBorder: '#cce6ff',
    userBubble: '#e5f3ff',
    userBubbleText: '#00284d',
    ok: '#04b84c',
    okSoft: '#e6f7ec',
    warn: '#b45309',
    warnSoft: '#fdf3e2',
    danger: '#e02e2a',
    dangerSoft: '#fdecec',
    mediaStage: '#000000',
    viz1: '#257de0',
    viz2: '#f47230',
    viz3: '#00b894',
  },
  spacing: { xs: '4px', sm: '8px', md: '16px', lg: '24px' },
  radius,
} as const;

export const darkTokens = {
  bg: '#181818',
  rail: '#282828',
  topbar: '#343434',
  surface: '#1e1e1e',
  surface2: '#242424',
  surface3: '#303030',
  elevated: '#242424',
  composer: '#343434',
  selected: '#303030',
  border: '#2f2f2f',
  borderStrong: '#3d3d3d',
  text: '#ececec',
  text2: '#a8a8a8',
  muted: '#7f7f7f',
  accent: '#2c67c5',
  accentHover: '#3b7ad8',
  accentFg: '#ffffff',
  accentSoft: 'rgba(44, 103, 197, 0.18)',
  accentSoftBorder: 'rgba(44, 103, 197, 0.34)',
  userBubble: '#143c74',
  userBubbleText: '#f4f8fc',
  ok: '#3ddc84',
  okSoft: 'rgba(61, 220, 132, 0.12)',
  warn: '#e8b15c',
  warnSoft: 'rgba(232, 177, 92, 0.12)',
  danger: '#f0736d',
  dangerSoft: 'rgba(240, 115, 109, 0.12)',
  mediaStage: '#000000',
  viz1: '#338ced',
  viz2: '#e76624',
  viz3: '#00a888',
} as const;

/**
 * Git 分支状态标签的背景/前景色：桌面端与移动端共用，且不随浅色/深色主题变化。
 * 背景沿用浅色主题的 warn/accent 值，前景取白色；两种背景与白色文字的对比度均满足可读性要求。
 */
export const gitStatusColors = {
  uncommitted: '#b45309',
  unmerged: '#0169cc',
  foreground: '#ffffff',
} as const;

/** Numeric, unit-less tokens for React Native style sheets. */
export const rnTokens = {
  color: tokens.color,
  darkColor: darkTokens,
  spacing: { xs: 4, sm: 8, md: 16, lg: 24 },
  radius: { xs: 4, sm: 6, base: 8, md: 10, lg: 12, xl: 16, pill: 999 },
  shadow: {
    light: {
      sm: {
        shadowColor: '#000000',
        shadowOffset: { width: 0, height: 1 },
        shadowOpacity: 0.05,
        shadowRadius: 2,
        elevation: 1,
      },
      md: {
        shadowColor: '#000000',
        shadowOffset: { width: 0, height: 2 },
        shadowOpacity: 0.08,
        shadowRadius: 6,
        elevation: 3,
      },
    },
    dark: {
      sm: {
        shadowColor: '#000000',
        shadowOffset: { width: 0, height: 1 },
        shadowOpacity: 0.3,
        shadowRadius: 2,
        elevation: 2,
      },
      md: {
        shadowColor: '#000000',
        shadowOffset: { width: 0, height: 2 },
        shadowOpacity: 0.36,
        shadowRadius: 8,
        elevation: 4,
      },
    },
  },
} as const;

