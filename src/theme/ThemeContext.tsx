import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { Platform } from 'react-native';
import {
  adaptStyleSheetForDarkMode,
  getThemeColors,
  LIGHT_THEME,
  ThemeColors,
  ThemeMode,
} from './colors';

const GLOBAL_THEME_STORAGE_KEY = 'aildata_theme_mode';
const USER_THEME_STORAGE_PREFIX = 'aildata_theme_mode:user:';

function safeStorageGet(key: string): string | null {
  if (Platform.OS !== 'web' || typeof localStorage === 'undefined') return null;
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeStorageSet(key: string, value: string): void {
  if (Platform.OS !== 'web' || typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(key, value);
  } catch {
    // Ignore privacy-mode or storage-quota failures
  }
}

function parseThemeMode(raw: string | null): ThemeMode | null {
  if (raw === 'dark' || raw === 'light') return raw;
  return null;
}

function loadStoredThemeMode(userId?: string | null): ThemeMode {
  if (userId) {
    const userPref = parseThemeMode(safeStorageGet(`${USER_THEME_STORAGE_PREFIX}${userId}`));
    if (userPref) return userPref;
    // Default to Light mode for a user who hasn't explicitly toggled yet
    return 'light';
  }
  return parseThemeMode(safeStorageGet(GLOBAL_THEME_STORAGE_KEY)) || 'light';
}

export interface ThemeContextValue {
  mode: ThemeMode;
  isDark: boolean;
  theme: ThemeColors;
  setMode: (next: ThemeMode) => void;
  toggleTheme: () => void;
}

const ThemeContext = createContext<ThemeContextValue>({
  mode: 'light',
  isDark: false,
  theme: LIGHT_THEME,
  setMode: () => {},
  toggleTheme: () => {},
});

interface ThemeProviderProps {
  userId?: string | null;
  children: React.ReactNode;
}

export function ThemeProvider({ userId, children }: ThemeProviderProps) {
  const [mode, setModeState] = useState<ThemeMode>(() => loadStoredThemeMode(userId));

  // Sync mode when the signed-in user changes (per-user browser preference, global fallback on login screen)
  useEffect(() => {
    setModeState(loadStoredThemeMode(userId));
  }, [userId]);

  const setMode = useCallback(
    (next: ThemeMode) => {
      setModeState(next);
      if (userId) {
        safeStorageSet(`${USER_THEME_STORAGE_PREFIX}${userId}`, next);
      } else {
        safeStorageSet(GLOBAL_THEME_STORAGE_KEY, next);
      }
    },
    [userId]
  );

  const toggleTheme = useCallback(() => {
    setMode(mode === 'dark' ? 'light' : 'dark');
  }, [mode, setMode]);

  const theme = useMemo(() => getThemeColors(mode), [mode]);

  // Sync web document chrome (body canvas, native form/scrollbar color-scheme, Leaflet tooltip/controls)
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof document === 'undefined') return;
    try {
      document.documentElement.style.colorScheme = mode;
      document.documentElement.dataset.theme = mode;
      document.body.style.backgroundColor = theme.canvas;
      document.body.style.color = theme.textPrimary;

      const styleId = 'aildata-dark-mode-overrides';
      let styleEl = document.getElementById(styleId) as HTMLStyleElement | null;
      if (mode === 'dark') {
        if (!styleEl) {
          styleEl = document.createElement('style');
          styleEl.id = styleId;
          document.head.appendChild(styleEl);
        }
        styleEl.textContent = `
          html[data-theme="dark"] .leaflet-tooltip {
            background-color: #0f222c !important;
            color: #e6f4f7 !important;
            border: 1px solid #3b8da6 !important;
            box-shadow: 0 4px 12px rgba(0, 0, 0, 0.45) !important;
          }
          html[data-theme="dark"] .leaflet-tooltip-top::before {
            border-top-color: #3b8da6 !important;
          }
          html[data-theme="dark"] .leaflet-control-zoom a {
            background-color: #0f222c !important;
            color: #b4edf4 !important;
            border-color: #2a627a !important;
          }
          html[data-theme="dark"] .leaflet-control-zoom a:hover {
            background-color: #194356 !important;
            color: #ffffff !important;
          }
          html[data-theme="dark"] input,
          html[data-theme="dark"] textarea,
          html[data-theme="dark"] select {
            color-scheme: dark;
          }
        `;
      } else if (styleEl) {
        styleEl.textContent = '';
      }
    } catch {
      // Ignore DOM restrictions in non-standard webviews
    }
  }, [mode, theme]);

  const value = useMemo<ThemeContextValue>(
    () => ({
      mode,
      isDark: mode === 'dark',
      theme,
      setMode,
      toggleTheme,
    }),
    [mode, theme, setMode, toggleTheme]
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  return useContext(ThemeContext);
}

/**
 * Returns the given StyleSheet as-is in Light mode, or memoized with dark-mode
 * blue-bordered surfaces/text/semantic tints in Dark mode.
 */
export function useThemedStyles<T extends Record<string, any>>(baseStyles: T): T {
  const { isDark } = useTheme();
  return useMemo(() => (isDark ? adaptStyleSheetForDarkMode(baseStyles) : baseStyles), [isDark, baseStyles]);
}
