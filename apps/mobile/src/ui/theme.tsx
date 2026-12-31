import { createContext, useContext, useMemo } from 'react';
import { useColorScheme } from 'react-native';
import {
  darkColors,
  lightColors,
  type ThemeColors,
} from './themes/default.js';
import type { ThemePreference } from '../platform/preferences.js';
import {
  darkStyles,
  lightStyles,
  type ThemeStyles,
} from './styles.js';

export type ThemeScheme = 'light' | 'dark';

export interface ThemeValue {
  preference: ThemePreference;
  scheme: ThemeScheme;
  colors: ThemeColors;
  styles: ThemeStyles;
}

/** Resolve the effective scheme; unknown/system values fall back to light. */
export function resolveThemeScheme(
  preference: ThemePreference,
  system: 'light' | 'dark' | null | undefined,
): ThemeScheme {
  if (preference === 'light' || preference === 'dark') return preference;
  return system === 'dark' ? 'dark' : 'light';
}

export function createTheme(
  preference: ThemePreference,
  system: 'light' | 'dark' | null | undefined,
): ThemeValue {
  const scheme = resolveThemeScheme(preference, system);
  return {
    preference,
    scheme,
    colors: scheme === 'dark' ? darkColors : lightColors,
    styles: scheme === 'dark' ? darkStyles : lightStyles,
  };
}

/** Light theme is the safe default for standalone renders and tests. */
export const ThemeContext = createContext<ThemeValue>(createTheme('system', 'light'));

export function ThemeProvider({
  preference,
  children,
}: {
  preference: ThemePreference;
  children: React.ReactNode;
}): React.ReactElement {
  const system = useColorScheme();
  const value = useMemo(() => createTheme(preference, system), [preference, system]);
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeValue {
  return useContext(ThemeContext);
}
