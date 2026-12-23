/**
 * Central Aildata Brand Theme — Two-Tone Deep Teal (#1c576d) & Ice Aqua (#b4edf4)
 * Option 1: Clean Light + Deep Teal Brand Chrome (World Heat Map remains red).
 */
export const THEME = {
  // Primary two-tone brand colors
  primary: '#1c576d',
  primaryDark: '#154456',
  primaryMid: '#236b85',
  accent: '#b4edf4',
  accentSoft: '#d0f3f8',
  accentTint: '#e6f8fa',
  accentBorder: '#8fdce6',

  // Clean cool-tinted surfaces (Option 1)
  canvas: '#f2fafb',
  surface: '#ffffff',
  surfaceSubtle: '#f6fcfd',
  border: '#d6ecef',
  borderMuted: '#cbd5e1',

  // Typography
  textPrimary: '#0f172a',
  textSecondary: '#334155',
  textMuted: '#64748b',
  textOnPrimary: '#ffffff',
  textAccentOnPrimary: '#b4edf4',

  // Multi-series chart palette (World Heat Map stays red in WorldHeatMap.tsx)
  chartPalette: ['#1c576d', '#2b7a96', '#10b981', '#f59e0b', '#8b5cf6', '#46a5bd', '#64748b'],
} as const;
