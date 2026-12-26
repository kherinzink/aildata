/**
 * Central Aildata Brand Theme — Two-Tone Deep Teal (#1c576d) & Ice Aqua (#b4edf4)
 * Supports Light Mode (default) and Dark Mode preserving the blue-teal border & chrome identity.
 * Note: WorldHeatMap choropleth remains red in both modes; QrCodeSvg stays dark-on-white for camera scanning.
 */

export type ThemeMode = 'light' | 'dark';

export interface ThemeColors {
  mode: ThemeMode;
  isDark: boolean;

  // Primary two-tone brand colors
  primary: string;
  primaryDark: string;
  primaryMid: string;
  primaryText: string;
  accent: string;
  accentSoft: string;
  accentTint: string;
  accentBorder: string;

  // Header chrome (preserves signature blue/teal frame in both modes)
  headerBg: string;
  headerBorder: string;

  // Surfaces & borders
  canvas: string;
  surface: string;
  surfaceSubtle: string;
  surfaceElevated: string;
  inputBg: string;
  border: string;
  borderMuted: string;
  borderStrong: string;
  modalOverlay: string;

  // Typography
  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  textSubtle: string;
  textOnPrimary: string;
  textAccentOnPrimary: string;
  placeholder: string;

  // Semantic status tokens
  dangerBg: string;
  dangerBgStrong: string;
  dangerBorder: string;
  dangerText: string;
  dangerSolid: string;

  successBg: string;
  successBgStrong: string;
  successBorder: string;
  successText: string;
  successSolid: string;

  warningBg: string;
  warningBgStrong: string;
  warningBorder: string;
  warningText: string;
  warningSolid: string;

  purpleBg: string;
  purpleBorder: string;
  purpleText: string;
  purpleSolid: string;

  // Map & charts
  mapOcean: string;
  mapNoData: string;
  mapBorder: string;
  mapHoverBorder: string;
  chartGrid: string;
  chartAxis: string;
  chartLabel: string;
  chartValue: string;
  chartPalette: readonly string[];
}

export const LIGHT_THEME: ThemeColors = {
  mode: 'light',
  isDark: false,

  primary: '#1c576d',
  primaryDark: '#154456',
  primaryMid: '#236b85',
  primaryText: '#1c576d',
  accent: '#b4edf4',
  accentSoft: '#d0f3f8',
  accentTint: '#e6f8fa',
  accentBorder: '#8fdce6',

  headerBg: '#1c576d',
  headerBorder: '#b4edf4',

  canvas: '#f2fafb',
  surface: '#ffffff',
  surfaceSubtle: '#f6fcfd',
  surfaceElevated: '#f1f5f9',
  inputBg: '#ffffff',
  border: '#d6ecef',
  borderMuted: '#cbd5e1',
  borderStrong: '#8fdce6',
  modalOverlay: 'rgba(15, 23, 42, 0.55)',

  textPrimary: '#0f172a',
  textSecondary: '#334155',
  textMuted: '#64748b',
  textSubtle: '#94a3b8',
  textOnPrimary: '#ffffff',
  textAccentOnPrimary: '#b4edf4',
  placeholder: '#94a3b8',

  dangerBg: '#fef2f2',
  dangerBgStrong: '#fee2e2',
  dangerBorder: '#fca5a5',
  dangerText: '#991b1b',
  dangerSolid: '#dc2626',

  successBg: '#f0fdf4',
  successBgStrong: '#dcfce7',
  successBorder: '#bbf7d0',
  successText: '#166534',
  successSolid: '#16a34a',

  warningBg: '#fffbeb',
  warningBgStrong: '#fef3c7',
  warningBorder: '#fcd34d',
  warningText: '#92400e',
  warningSolid: '#b45309',

  purpleBg: '#f5f3ff',
  purpleBorder: '#c4b5fd',
  purpleText: '#6d28d9',
  purpleSolid: '#7c3aed',

  mapOcean: '#e0f2fe',
  mapNoData: '#f1f5f9',
  mapBorder: '#cbd5e1',
  mapHoverBorder: '#1e293b',
  chartGrid: '#f1f5f9',
  chartAxis: '#cbd5e1',
  chartLabel: '#64748b',
  chartValue: '#0f172a',
  chartPalette: ['#1c576d', '#2b7a96', '#10b981', '#f59e0b', '#8b5cf6', '#46a5bd', '#64748b'],
};

export const DARK_THEME: ThemeColors = {
  mode: 'dark',
  isDark: true,

  primary: '#216680',
  primaryDark: '#154456',
  primaryMid: '#2b7d9c',
  primaryText: '#8fe2ee',
  accent: '#b4edf4',
  accentSoft: '#194356',
  accentTint: '#123140',
  accentBorder: '#3b8da6',

  headerBg: '#12394a',
  headerBorder: '#64cde0',

  canvas: '#08141a',
  surface: '#0f222c',
  surfaceSubtle: '#132a36',
  surfaceElevated: '#183544',
  inputBg: '#0b1b23',
  border: '#1f4d62',
  borderMuted: '#2a627a',
  borderStrong: '#46a5bd',
  modalOverlay: 'rgba(2, 8, 13, 0.76)',

  textPrimary: '#e6f4f7',
  textSecondary: '#bdd8e2',
  textMuted: '#89aebc',
  textSubtle: '#6c93a3',
  textOnPrimary: '#ffffff',
  textAccentOnPrimary: '#b4edf4',
  placeholder: '#6c93a3',

  dangerBg: '#2c1419',
  dangerBgStrong: '#3b1820',
  dangerBorder: '#991b1b',
  dangerText: '#fca5a5',
  dangerSolid: '#dc2626',

  successBg: '#0e291f',
  successBgStrong: '#133829',
  successBorder: '#166534',
  successText: '#86efac',
  successSolid: '#16a34a',

  warningBg: '#2a1f0e',
  warningBgStrong: '#382912',
  warningBorder: '#92400e',
  warningText: '#fcd34d',
  warningSolid: '#b45309',

  purpleBg: '#22193a',
  purpleBorder: '#6d28d9',
  purpleText: '#c4b5fd',
  purpleSolid: '#7c3aed',

  mapOcean: '#071a24',
  mapNoData: '#152d3a',
  mapBorder: '#285a70',
  mapHoverBorder: '#b4edf4',
  chartGrid: '#1a3b4b',
  chartAxis: '#2a627a',
  chartLabel: '#89aebc',
  chartValue: '#e6f4f7',
  chartPalette: ['#52c4d6', '#3898b5', '#34d399', '#fbbf24', '#a78bfa', '#7dd3fc', '#94a3b8'],
};

/** Backwards-compatible default light theme export */
export const THEME = LIGHT_THEME;

export function getThemeColors(mode: ThemeMode): ThemeColors {
  return mode === 'dark' ? DARK_THEME : LIGHT_THEME;
}

// ============================================================================
// Property-aware Light -> Dark style adapter for StyleSheet objects
// Preserves blue-teal borders, dark slate-teal surfaces, and readable contrast.
// ============================================================================

const DARK_BG_MAP: Record<string, string> = {
  // Primary & canvas/surfaces
  '#f2fafb': '#08141a',
  '#f6fcfd': '#132a36',
  '#f8fafc': '#132a36',
  '#fafbfc': '#132a36',
  '#f8fbff': '#102938',
  '#fafafa': '#132a36',
  '#ffffff': '#0f222c',
  '#fff': '#0f222c',
  '#f1f5f9': '#183544',
  '#e2e8f0': '#1e4254',
  '#cbd5e1': '#244d61',
  '#94a3b8': '#2b4c5c',
  '#334155': '#1e4b60',

  // Teal/aqua brand tints (keeps solid #1c576d / #236b85 buttons readable with white text)
  '#e6f8fa': '#123140',
  '#d0f3f8': '#194356',
  '#b4edf4': '#1a4a5e',
  '#8fdce6': '#1f566d',
  '#e0f2fe': '#103142',
  '#dbeafe': '#12324d',
  '#eff6ff': '#102940',
  '#ecfeff': '#10313d',
  '#cffafe': '#154150',
  '#1c576d': '#216680',
  '#154456': '#154456',
  '#236b85': '#277694',
  '#0f172a': '#1b4f66',
  '#1e293b': '#143c4f',

  // Danger / red tints
  '#fef2f2': '#2c1419',
  '#fee2e2': '#3b1820',
  '#fecaca': '#4a1c26',

  // Success / green tints
  '#f0fdf4': '#0e291f',
  '#dcfce7': '#133829',
  '#ecfdf5': '#0e2b22',
  '#d1fae5': '#133a2e',
  '#f0fdfa': '#0d2c2e',

  // Warning / amber tints
  '#fffbeb': '#2a1f0e',
  '#fef3c7': '#382912',
  '#fff7ed': '#342012',
  '#ffedd5': '#382311',
  '#fefce8': '#2b250e',

  // Purple & indigo tints
  '#f5f3ff': '#22193a',
  '#ede9fe': '#2c204a',
  '#faf5ff': '#241a3d',
  '#e0e7ff': '#1f254d',
};

const DARK_BORDER_MAP: Record<string, string> = {
  // Signature blue-teal borders across cards, inputs, tables, and chrome
  '#f1f5f9': '#193d4e',
  '#f2fafb': '#193d4e',
  '#e2e8f0': '#1f4d62',
  '#d6ecef': '#1f4d62',
  '#cbd5e1': '#2a627a',
  '#94a3b8': '#36758f',
  '#334155': '#2a627a',
  '#8fdce6': '#3b8da6',
  '#b4edf4': '#5bc2d6',
  '#d0f3f8': '#2e6f87',
  '#1c576d': '#5bc2d6',
  '#236b85': '#4faec4',
  '#0f172a': '#46a5bd',
  '#1e293b': '#2a627a',
  '#bfdbfe': '#295f8a',
  '#93c5fd': '#3676a8',

  // Semantic borders
  '#fca5a5': '#991b1b',
  '#fecaca': '#7f1d1d',
  '#f87171': '#b91c1c',
  '#bbf7d0': '#166534',
  '#86efac': '#15803d',
  '#a7f3d0': '#065f46',
  '#6ee7b7': '#047857',
  '#99f6e4': '#0f766e',
  '#fcd34d': '#b45309',
  '#fde68a': '#92400e',
  '#fef08a': '#92400e',
  '#fbbf24': '#b45309',
  '#fdba74': '#9a3412',
  '#fed7aa': '#9a3412',
  '#c4b5fd': '#6d28d9',
  '#ddd6fe': '#5b21b6',
};

const DARK_TEXT_MAP: Record<string, string> = {
  // Neutrals -> crisp light slate-ice
  '#0f172a': '#e6f4f7',
  '#111827': '#e6f4f7',
  '#1e293b': '#dceef3',
  '#334155': '#c3dde6',
  '#374151': '#c3dde6',
  '#475569': '#a8c8d4',
  '#64748b': '#89aebc',
  '#94a3b8': '#7198a8',
  '#000': '#e6f4f7',
  '#000000': '#e6f4f7',

  // Brand teal/blue text -> luminous ice-aqua so text on dark cards pops cleanly
  '#1c576d': '#8fe2ee',
  '#154456': '#9ce7f2',
  '#236b85': '#7fd9e8',
  '#0e7490': '#7fd9e8',
  '#0369a1': '#7dd3fc',
  '#1d4ed8': '#93c5fd',
  '#1e40af': '#93c5fd',
  '#2563eb': '#93c5fd',

  // Semantic text -> accessible pastel tints on dark backgrounds
  '#991b1b': '#fca5a5',
  '#b91c1c': '#fca5a5',
  '#dc2626': '#f87171',
  '#ef4444': '#f87171',
  '#7f1d1d': '#fca5a5',

  '#166534': '#86efac',
  '#15803d': '#86efac',
  '#065f46': '#6ee7b7',
  '#047857': '#6ee7b7',
  '#059669': '#6ee7b7',
  '#0f766e': '#5eead4',
  '#16a34a': '#4ade80',

  '#92400e': '#fcd34d',
  '#78350f': '#fcd34d',
  '#b45309': '#fcd34d',
  '#a16207': '#fde047',
  '#d97706': '#fbbf24',
  '#9a3412': '#fdba74',
  '#7c2d12': '#fdba74',
  '#c2410c': '#fdba74',

  '#6d28d9': '#c4b5fd',
  '#5b21b6': '#c4b5fd',
  '#7c3aed': '#c4b5fd',
  '#4c1d95': '#ddd6fe',
  '#3730a3': '#a5b4fc',
};

const BORDER_COLOR_PROPS = new Set([
  'borderColor',
  'borderTopColor',
  'borderBottomColor',
  'borderLeftColor',
  'borderRightColor',
  'borderStartColor',
  'borderEndColor',
]);

export function adaptColorPropForDarkMode(prop: string, value: string): string {
  const lower = value.trim().toLowerCase();
  if (prop === 'backgroundColor') {
    return DARK_BG_MAP[lower] ?? value;
  }
  if (BORDER_COLOR_PROPS.has(prop)) {
    return DARK_BORDER_MAP[lower] ?? value;
  }
  if (prop === 'color') {
    return DARK_TEXT_MAP[lower] ?? value;
  }
  return value;
}

export function adaptStyleSheetForDarkMode<T extends Record<string, any>>(baseStyles: T): T {
  const out: Record<string, any> = {};
  for (const key of Object.keys(baseStyles)) {
    const entry = baseStyles[key];
    if (!entry || typeof entry !== 'object') {
      out[key] = entry;
      continue;
    }
    const nextEntry: Record<string, any> = {};
    for (const prop of Object.keys(entry)) {
      const val = entry[prop];
      if (typeof val === 'string' && val.startsWith('#')) {
        nextEntry[prop] = adaptColorPropForDarkMode(prop, val);
      } else {
        nextEntry[prop] = val;
      }
    }
    out[key] = nextEntry;
  }
  return out as T;
}
